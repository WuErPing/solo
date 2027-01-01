package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/claude"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/codex"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/kimi"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/opencode"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/pi"
	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/config"
	"github.com/WuErPing/solo/daemon/internal/loop"
	daemonmetrics "github.com/WuErPing/solo/daemon/internal/metrics"
	"github.com/WuErPing/solo/daemon/internal/plantuml"
	"github.com/WuErPing/solo/daemon/internal/push"
	"github.com/WuErPing/solo/daemon/internal/relayclient"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/daemon/internal/terminal"
	"github.com/WuErPing/solo/daemon/internal/tmuxassist"
	"github.com/WuErPing/solo/daemon/internal/workspace"
	"github.com/WuErPing/solo/protocol"
)

// wsReadLimit bounds a single incoming WebSocket frame. Local clients send
// base64 image attachments; 16 MB covers large photos while preventing
// unbounded-frame memory exhaustion.
const wsReadLimit = 16 << 20

// Daemon is the core server managing WebSocket connections and agent lifecycle.
type Daemon struct {
	cfg              *config.Config
	logger           *slog.Logger
	http             *http.Server
	ws               *WSServer
	agentMgr         *agent.AgentManager
	agentStorage     *agent.AgentStorage
	registry         *agent.ProviderRegistry
	workspaceStore   *WorkspaceStore
	terminalMgr      *terminal.TerminalManager
	projectReg       *workspace.ProjectRegistry
	workspaceReg     *workspace.WorkspaceRegistry
	gitSvc           workspace.WorkspaceGitService
	scriptMgr        *workspace.ScriptManager
	scriptProxy      *workspace.ScriptProxy
	relayClient      *relayclient.Client
	ln               net.Listener
	memoryRecorder   MemoryRecorder
	memoryBridge     MemoryBridge
	taskDB           *taskdb.DB
	scheduleStore    *schedule.Store
	scheduleExecutor *schedule.Executor
	taskPolicy       automation.Policy
	monitorDone      chan struct{}
	loopStore        *loop.Store
	loopEngine       *loop.Engine
	executorCancel   context.CancelFunc
	exitCh           chan ExitRequest
}

// MemoryRecorder is the minimal contract the daemon needs to flush/close
// the session-memory recorder on shutdown. The canonical implementation
// is memory.TurnRecorder; the narrow alias avoids pulling the full
// memory package into server consumers that only need the interface.
type MemoryRecorder interface {
	Flush(ctx context.Context) error
	Close() error
}

func configuredRegistry(cfg *config.Config, logger *slog.Logger) *agent.ProviderRegistry {
	registry := agent.NewProviderRegistry()
	registry.Register(claude.NewClient("", logger))
	registry.Register(opencode.NewClient("", logger))
	registry.Register(kimi.NewClient("", logger))
	registry.Register(pi.NewClient("", logger))
	registry.Register(codex.NewClient("", logger))
	if os.Getenv("SOLO_ENABLE_MOCK_PROVIDER") == "1" {
		registry.Register(agent.NewMockAgentClient())
	}

	// Apply provider settings and custom models from config.
	if len(cfg.CustomModels) > 0 {
		registry.SetCustomModels(configCustomModelsToAgent(cfg.CustomModels))
	}
	if len(cfg.ProviderSettings) > 0 {
		registry.SetProviderSettings(cfg.ProviderSettings)
	}
	return registry
}

// RunTaskWorker uses the same provider settings and turn lifecycle, with
// isolated temporary storage. It never binds a port or starts a scheduler.
func RunTaskWorker(cfg *config.Config, logger *slog.Logger) error {
	return automation.ServeWorker(cfg.SoloHome, func(ctx context.Context, dir string, req automation.WorkerRequest) schedule.RunResult {
		storage := agent.NewAgentStorage(filepath.Join(dir, "agents"), logger)
		if err := storage.Initialize(); err != nil {
			msg := "Cannot initialize worker storage: " + err.Error()
			return schedule.RunResult{Error: &msg}
		}
		registry := configuredRegistry(cfg, logger)
		mgr := agent.NewAgentManager(storage, registry, logger)
		mgr.WorkerProgress = func(waiting *bool) { automation.ProviderEvent(ctx, waiting) }
		if req.Loop != nil {
			return loop.RunWorker(ctx, cfg.SoloHome, dir, req.Loop, mgr, logger)
		}
		runner := newDaemonRunner(mgr, logger)
		runner.runTurn = mgr.RunScheduledTurn
		if req.Legacy {
			return runner.run(ctx, req.Job, false)
		}
		return schedule.RunWorkerTask(ctx, dir, req, runner, quotaSource(registry))
	})
}

// NewDaemon creates and wires up all daemon services.
func NewDaemon(cfg *config.Config, logger *slog.Logger) (*Daemon, error) {
	policy, err := automation.ReadPolicy(cfg.SoloHome)
	if err != nil {
		return nil, fmt.Errorf("load scheduler policy: %w", err)
	}
	// Initialize agent storage
	agentsDir := filepath.Join(cfg.SoloHome, "agents")
	agentStorage := agent.NewAgentStorage(agentsDir, logger)
	if err := agentStorage.Initialize(); err != nil {
		return nil, fmt.Errorf("agent storage init: %w", err)
	}

	registry := configuredRegistry(cfg, logger)

	// Initialize agent manager
	agentMgr := agent.NewAgentManager(agentStorage, registry, logger)
	if err := agentMgr.Initialize(context.Background()); err != nil {
		return nil, fmt.Errorf("agent manager init: %w", err)
	}

	// Initialize timeline store
	timelineStore := agent.NewInMemoryTimelineStoreWithLimit(cfg.TimelineMaxRowsPerAgent)

	// Initialize workspace store
	workspaceStore := NewWorkspaceStore(cfg.SoloHome, logger)
	if err := workspaceStore.Initialize(); err != nil {
		return nil, fmt.Errorf("workspace store init: %w", err)
	}

	// Initialize terminal manager
	terminalMgr := terminal.NewTerminalManager(logger)

	// Initialize workspace registries
	projectReg := workspace.NewProjectRegistry(cfg.SoloHome)
	if err := projectReg.Initialize(); err != nil {
		return nil, fmt.Errorf("project registry init: %w", err)
	}
	workspaceReg := workspace.NewWorkspaceRegistry(cfg.SoloHome)
	if err := workspaceReg.Initialize(); err != nil {
		return nil, fmt.Errorf("workspace registry init: %w", err)
	}
	gitSvc := workspace.NewWorkspaceGitService()
	scriptMgr := workspace.NewScriptManager()
	scriptProxy := workspace.NewScriptProxy(logger, scriptMgr)

	// Initialize push infrastructure
	pushTokenStore := push.NewPersistedTokenStore(filepath.Join(cfg.SoloHome, "push-tokens.json"), logger)
	pusher := push.NewExpoPushService("", pushTokenStore, logger)
	activityTracker := NewClientActivityTracker()

	tasks, err := taskdb.Open(cfg.SoloHome)
	if err != nil {
		return nil, fmt.Errorf("open task database: %w", err)
	}
	initialized := false
	defer func() {
		if !initialized {
			_ = tasks.Close()
		}
	}()
	// Create shared schedule store (single instance for all sessions)
	scheduleStore := schedule.NewStore(
		schedule.WithTaskRecovery(),
		schedule.WithDatabase(tasks),
		schedule.WithDataPath(filepath.Join(cfg.SoloHome, "schedules.json")),
		schedule.WithLogger(logger),
	)

	// Create shared loop store (single instance for all sessions)
	loopStore := loop.NewStore(
		loop.WithDatabase(tasks),
		loop.WithDataPath(filepath.Join(cfg.SoloHome, "loops.json")),
		loop.WithLogPath(filepath.Join(cfg.SoloHome, "logs")),
		loop.WithLogger(logger),
	)

	if err := scheduleStore.LoadError(); err != nil {
		return nil, fmt.Errorf("load scheduled tasks: %w", err)
	}
	if err := loopStore.LoadError(); err != nil {
		return nil, fmt.Errorf("load loops: %w", err)
	}
	scheduleStore.Projects().SetProbe(func(provider string, interactive bool) error {
		if !registry.Enabled(provider) {
			return errors.New("provider disabled on this host")
		}
		resolve := registry.GetScheduled
		if interactive {
			resolve = registry.Get
		}
		cli, err := resolve(provider)
		if err != nil {
			return err
		}
		return cli.IsAvailable(context.Background())
	})
	if err := configureTasks(scheduleStore, loopStore, policy, cfg.SoloHome, cfg.ServerID); err != nil {
		return nil, err
	}

	// Build session-memory feature (recorder + redactor + bridge).
	// Enabled by default: a zero-value MemoryConfig runs the feature.
	// Explicit false opts out. Build errors in auto-enable mode are
	// logged and the feature is skipped so a fresh daemon always starts.
	cfg.Memory.SoloHome = cfg.SoloHome
	var memoryBridge MemoryBridge
	var memoryRecorder MemoryRecorder
	if cfg.Memory.IsEnabled() {
		memoryFeature, err := buildMemoryFeature(cfg.Memory)
		if err != nil {
			if cfg.Memory.Enabled == nil {
				logger.Warn("memory: feature disabled due to build error", "error", err)
			} else {
				return nil, err
			}
		} else if memoryFeature != nil {
			memoryBridge = memoryFeature.Bridge
			memoryRecorder = memoryFeature.Recorder
		}
	}

	// Create shared loop engine (single instance for all sessions)
	loopEngine := loop.NewEngine(loopStore, agentMgr, logger)
	loopEngine.Projects = scheduleStore.Projects()
	if automation.WorkerSupported {
		loopEngine.WorkerHome = cfg.SoloHome
	}

	flows, err := automation.OpenWorkflows(cfg.SoloHome, policy, func(key, revision, id string) error {
		return launchManual(scheduleStore, loopEngine, key, revision, id, false)
	}, func(key, id string) string {
		if template, ok := strings.CutPrefix(key, "loop:"); ok {
			return loopStore.RunStatus(template, id)
		}
		return scheduleStore.RunStatus(key, id)
	})
	if err != nil {
		return nil, err
	}
	if len(policy.Workflows) > 0 {
		scheduleStore.Projects().Flows = flows
	}

	// PlantUML renders on the daemon host; construction never fails and an
	// unavailable renderer surfaces as an inline error in the preview.
	plantUMLRenderer := plantuml.NewRenderer(cfg.PlantUML, logger)

	// Create WS server with dependencies
	ws := NewWSServerWithConfig(DaemonConfig{
		Config:          cfg,
		Logger:          logger,
		AgentMgr:        agentMgr,
		TimelineStore:   timelineStore,
		Registry:        registry,
		WorkspaceStore:  workspaceStore,
		TerminalMgr:     terminalMgr,
		ProjectReg:      projectReg,
		WorkspaceReg:    workspaceReg,
		GitSvc:          gitSvc,
		ScriptMgr:       scriptMgr,
		ScriptProxy:     scriptProxy,
		PushTokenStore:  pushTokenStore,
		Pusher:          pusher,
		ActivityTracker: activityTracker,
		MemoryBridge:    memoryBridge,
		ScheduleStore:   scheduleStore,
		LoopStore:       loopStore,
		LoopEngine:      loopEngine,
		PlantUML:        plantUMLRenderer,
	})

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", ws.HandleWebSocket)
	mux.HandleFunc("/api/health", handleHealth)
	mux.HandleFunc("/api/status", handleStatus(cfg))
	mux.Handle("/metrics", promhttp.Handler())
	// Script proxy routes (matched by hostname)
	mux.Handle("/", scriptProxy)

	d := &Daemon{
		cfg:            cfg,
		logger:         logger,
		ws:             ws,
		agentMgr:       agentMgr,
		agentStorage:   agentStorage,
		registry:       registry,
		workspaceStore: workspaceStore,
		terminalMgr:    terminalMgr,
		projectReg:     projectReg,
		workspaceReg:   workspaceReg,
		gitSvc:         gitSvc,
		scriptMgr:      scriptMgr,
		scriptProxy:    scriptProxy,
		memoryRecorder: memoryRecorder,
		memoryBridge:   memoryBridge,
		taskDB:         tasks,
		scheduleStore:  scheduleStore,
		taskPolicy:     policy,
		loopStore:      loopStore,
		loopEngine:     loopEngine,
		exitCh:         make(chan ExitRequest, 1),
		http: &http.Server{
			Handler: mux,
			// ReadHeaderTimeout bounds the upgrade-request header phase.
			// Read/WriteTimeout are intentionally unset: WebSocket sessions
			// are long-lived and enforce liveness via ping/pong deadlines
			// (see session.go readPump).
			ReadHeaderTimeout: 10 * time.Second,
			IdleTimeout:       2 * time.Minute,
		},
	}

	if cfg.RelayEnabled && cfg.RelayEndpoint != "" {
		keyPair, err := relayclient.LoadDaemonKeyPair(cfg.SoloHome)
		if err != nil {
			logger.Warn("daemon keypair not found, E2EE disabled", "error", err)
		}
		d.relayClient = relayclient.NewClient(cfg.ServerID, cfg.RelayEndpoint, ws, logger, keyPair, cfg.RelayDisableControlKeepalive)
		d.relayClient.SetFallbackIP(cfg.RelayFallbackIP)
		ws.SetRelayRTTProvider(d.relayClient.RelayLegRTT)
	}

	// Let sessions request a process exit (restart/shutdown) on behalf of
	// clients; main() acts on the request after a graceful Stop.
	ws.SetExitRequester(d.RequestExit)

	initialized = true
	return d, nil
}

// Start begins listening for connections.
func (d *Daemon) Start() error {
	target, err := d.cfg.ResolveListenTarget()
	if err != nil {
		return fmt.Errorf("cannot resolve listen target: %w", err)
	}

	switch target.Type {
	case "tcp":
		d.ln, err = net.Listen("tcp", fmt.Sprintf("%s:%d", target.Host, target.Port))
	case "socket":
		d.ln, err = net.Listen("unix", target.Path)
	case "pipe":
		d.ln, err = net.Listen("unix", target.Path)
	default:
		return fmt.Errorf("unknown listen type: %s", target.Type)
	}
	if err != nil {
		return fmt.Errorf("cannot listen: %w", err)
	}

	// Reserve surviving workers before exposing admission over HTTP or relay.
	// Cancel all queues together so a detaching worker cannot unblock new work.
	execCtx, execCancel := context.WithCancel(context.Background())
	d.executorCancel = execCancel
	if d.taskDB != nil {
		service, assistErr := tmuxassist.New(execCtx, d.taskDB, assistantTerminal{}, func(t tmuxassist.Target, status string) {
			d.ws.broadcast(protocol.NewSessionMessage(&protocol.TmuxPaneChangedNotification{Type: "tmux/pane_changed", Payload: protocol.TmuxPaneChangedPayload{PaneIDs: []string{t.PaneID}, AssistantStatus: status}}))
		})
		if assistErr != nil {
			d.logger.Warn("terminal assistant unavailable", "error", assistErr)
		} else {
			service.SetProviders(d.cfg.LLMProviders, d.cfg.TmuxAssistant)
			d.ws.tmuxAssist = service
		}
	}
	runner := newDaemonRunner(d.agentMgr, d.logger)
	runner.ctx = execCtx
	runner.runTurn = d.agentMgr.RunScheduledTurn
	d.scheduleExecutor = schedule.NewExecutor(d.scheduleStore, runner, 30*time.Second, d.logger)
	d.scheduleStore.Projects().OnUsageRelease(usageQuotas.invalidate, func(providers []string) {
		if execCtx.Err() != nil {
			return
		}
		d.ws.broadcast(protocol.NewSessionMessage(&protocol.UsageQuotaChanged{
			Type: "usage/quota/changed", Payload: protocol.UsageQuotaChangedPayload{Providers: providers},
		}))
	})
	d.ws.center.start(execCtx, d.scheduleStore.Projects())
	d.loopEngine.Start(execCtx)
	d.scheduleExecutor.StartStandby(execCtx, d.ideaQuotas)
	d.startTaskMonitor(execCtx)
	d.scheduleExecutor.Start(execCtx)
	d.scheduleExecutor.StartIdeas(execCtx, runner, d.ideaQuotas)

	go func() {
		if err := d.http.Serve(d.ln); err != nil && err != http.ErrServerClosed {
			d.logger.Error("HTTP server error", "error", err)
		}
	}()

	d.logger.Info("daemon started",
		"serverId", d.cfg.ServerID,
		"listen", d.ln.Addr().String(),
	)

	if d.relayClient != nil {
		if err := d.relayClient.Start(); err != nil {
			d.logger.Warn("failed to start relay client", "error", err)
		}
	}

	// Start background git metadata refresh so handlers always read from cache.
	d.gitSvc.StartBackgroundRefresh(context.Background(), 15*time.Second)

	// Pre-warm git cache for all persisted workspaces so that the first client
	// connection sees valid GetMetadataCached results rather than nil.
	// This runs in the background; by the time a human opens the iOS App the
	// cache will usually be populated.
	go d.prewarmGitCache()

	// Pre-warm OpenCode server in the background so first list_commands doesn't
	// block the session handler waiting for the server to cold-start.
	go d.prewarmOpenCodeServer()

	return nil
}

// Stop gracefully shuts down the daemon.
func (d *Daemon) Stop(ctx context.Context) error {
	if d.executorCancel != nil {
		d.executorCancel()
	}
	if d.ws.tmuxAssist != nil {
		d.ws.tmuxAssist.Close()
	}
	if d.monitorDone != nil {
		<-d.monitorDone
	}
	if d.scheduleExecutor != nil {
		d.scheduleExecutor.Wait()
	}
	if d.loopEngine != nil {
		d.loopEngine.Stop()
	}
	if d.relayClient != nil {
		d.relayClient.Stop()
	}
	// Stop background git refresh before shutting down other services.
	d.gitSvc.StopBackgroundRefresh()
	d.terminalMgr.KillAll()
	d.ws.Close()
	if d.taskDB != nil {
		if err := d.taskDB.Close(); err != nil {
			d.logger.Warn("close task database", "error", err)
		}
	}
	// Shutdown OpenCode server manager (terminates background server processes)
	opencode.ShutdownOpenCodeServerManager()
	// Drain session-memory: flush any in-flight streaming chunks first,
	// then drain the recorder's queue. Both are best-effort.
	if d.memoryBridge != nil {
		if err := d.memoryBridge.Close(); err != nil {
			d.logger.Warn("memory: bridge close on shutdown failed", "error", err)
		}
	}
	if d.memoryRecorder != nil {
		if err := d.memoryRecorder.Flush(ctx); err != nil {
			d.logger.Warn("memory: flush on shutdown failed", "error", err)
		}
		if err := d.memoryRecorder.Close(); err != nil {
			d.logger.Warn("memory: close on shutdown failed", "error", err)
		}
	}
	if err := d.http.Shutdown(ctx); err != nil {
		return fmt.Errorf("HTTP shutdown error: %w", err)
	}
	return nil
}

func (d *Daemon) prewarmGitCache() {
	if d.workspaceStore == nil {
		return
	}
	workspaces := d.workspaceStore.GetAll()
	if len(workspaces) == 0 {
		return
	}
	var wg sync.WaitGroup
	for _, ws := range workspaces {
		if ws == nil || ws.WorkspaceDirectory == "" {
			continue
		}
		wg.Add(1)
		dir := ws.WorkspaceDirectory
		go func() {
			defer wg.Done()
			_, _ = d.gitSvc.GetMetadata(dir)
		}()
	}
	wg.Wait()
	d.logger.Info("git cache prewarmed", "count", len(workspaces))
}

func (d *Daemon) prewarmOpenCodeServer() {
	client, err := d.registry.Get("opencode")
	if err != nil {
		return
	}
	opencodeClient, ok := client.(*opencode.Client)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := opencodeClient.EnsureRunning(ctx); err != nil {
		d.logger.Warn("opencode server prewarm failed", "error", err)
	} else {
		d.logger.Info("opencode server prewarmed")
	}
}

func handleHealth(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(map[string]interface{}{
		"status":    "ok",
		"timestamp": time.Now().UTC().Format(time.RFC3339),
	}); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

func handleStatus(cfg *config.Config) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if err := json.NewEncoder(w).Encode(map[string]interface{}{
			"serverId": cfg.ServerID,
			"version":  cfg.Version,
			"listen":   cfg.Listen,
		}); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
		}
	}
}

// --- WebSocket Server ---

// WSServer manages WebSocket connections.
type WSServer struct {
	tmuxAssist      *tmuxassist.Service
	center          *agentCenter
	cfg             *config.Config
	logger          *slog.Logger
	sessions        map[string]*Session
	agentMgr        *agent.AgentManager
	timelineStore   *agent.InMemoryTimelineStore
	registry        *agent.ProviderRegistry
	workspaceStore  *WorkspaceStore
	terminalMgr     *terminal.TerminalManager
	projectReg      *workspace.ProjectRegistry
	workspaceReg    *workspace.WorkspaceRegistry
	gitSvc          workspace.WorkspaceGitService
	scriptMgr       *workspace.ScriptManager
	scriptProxy     *workspace.ScriptProxy
	pushTokenStore  push.TokenStore
	pusher          push.Pusher
	unsubscribePush func()
	activityTracker ActivityTracker
	memoryBridge    MemoryBridge
	scheduleStore   *schedule.Store
	loopStore       *loop.Store
	plantUML        PlantUMLRenderer
	loopEngine      *loop.Engine
	homeCache       homeCache
	tmuxWatcher     *TmuxPaneWatcher
	tmuxScans       tmuxScans
	done            chan struct{}
	mu              sync.RWMutex
	gracePeriod     time.Duration // override for SessionDisconnectGraceMs; 0 = use default

	onHelloMu       sync.Mutex
	onHelloCallback func()

	// relayRTTProvider reports the daemon↔relay control-socket RTT; set by
	// the Daemon once the relay client exists. Nil when relay is disabled.
	relayRTTProvider func() (rttMs int64, measuredAt time.Time, ok bool)

	// requestExit lets sessions trigger a daemon-initiated process exit
	// (restart/shutdown requests). Set by the Daemon; nil in tests.
	requestExit func(code int, reason string)
}

// SetExitRequester wires the callback sessions use to request a process exit.
func (s *WSServer) SetExitRequester(fn func(code int, reason string)) {
	s.requestExit = fn
}

// NewWSServer creates a new WebSocket server with agent dependencies.
// Deprecated: use NewWSServerWithConfig
func NewWSServer(cfg *config.Config, logger *slog.Logger, agentMgr *agent.AgentManager, timelineStore *agent.InMemoryTimelineStore, registry *agent.ProviderRegistry, workspaceStore *WorkspaceStore, terminalMgr *terminal.TerminalManager, projectReg *workspace.ProjectRegistry, workspaceReg *workspace.WorkspaceRegistry, gitSvc workspace.WorkspaceGitService, scriptMgr *workspace.ScriptManager, scriptProxy *workspace.ScriptProxy, pushTokenStore push.TokenStore, pusher push.Pusher, activityTracker ActivityTracker, memoryBridge MemoryBridge, scheduleStore *schedule.Store, loopStore *loop.Store) *WSServer {
	ws := &WSServer{
		center:          newAgentCenter(agentMgr, registry, cfg),
		cfg:             cfg,
		logger:          logger,
		sessions:        make(map[string]*Session),
		agentMgr:        agentMgr,
		timelineStore:   timelineStore,
		registry:        registry,
		workspaceStore:  workspaceStore,
		terminalMgr:     terminalMgr,
		projectReg:      projectReg,
		workspaceReg:    workspaceReg,
		gitSvc:          gitSvc,
		scriptMgr:       scriptMgr,
		scriptProxy:     scriptProxy,
		pushTokenStore:  pushTokenStore,
		pusher:          pusher,
		activityTracker: activityTracker,
		memoryBridge:    memoryBridge,
		scheduleStore:   scheduleStore,
		loopStore:       loopStore,
		done:            make(chan struct{}),
	}
	ws.tmuxWatcher = NewTmuxPaneWatcher(logger, ws.broadcast)
	if agentMgr != nil && pusher != nil {
		ws.unsubscribePush = agentMgr.Subscribe(ws.handlePushEvent)
	}
	return ws
}

// DaemonConfig aggregates all dependencies needed by NewWSServer.
// This reduces the parameter count from 15 to 1.
type DaemonConfig struct {
	Config          *config.Config
	Logger          *slog.Logger
	AgentMgr        *agent.AgentManager
	TimelineStore   *agent.InMemoryTimelineStore
	Registry        *agent.ProviderRegistry
	WorkspaceStore  *WorkspaceStore
	TerminalMgr     *terminal.TerminalManager
	ProjectReg      *workspace.ProjectRegistry
	WorkspaceReg    *workspace.WorkspaceRegistry
	GitSvc          workspace.WorkspaceGitService
	ScriptMgr       *workspace.ScriptManager
	ScriptProxy     *workspace.ScriptProxy
	PushTokenStore  push.TokenStore
	Pusher          push.Pusher
	ActivityTracker ActivityTracker
	MemoryBridge    MemoryBridge
	ScheduleStore   *schedule.Store
	LoopStore       *loop.Store
	LoopEngine      *loop.Engine
	PlantUML        PlantUMLRenderer
}

// NewWSServerWithConfig creates a new WebSocket server using a DaemonConfig.
func NewWSServerWithConfig(cfg DaemonConfig) *WSServer {
	ws := NewWSServer(
		cfg.Config,
		cfg.Logger,
		cfg.AgentMgr,
		cfg.TimelineStore,
		cfg.Registry,
		cfg.WorkspaceStore,
		cfg.TerminalMgr,
		cfg.ProjectReg,
		cfg.WorkspaceReg,
		cfg.GitSvc,
		cfg.ScriptMgr,
		cfg.ScriptProxy,
		cfg.PushTokenStore,
		cfg.Pusher,
		cfg.ActivityTracker,
		cfg.MemoryBridge,
		cfg.ScheduleStore,
		cfg.LoopStore,
	)
	ws.loopEngine = cfg.LoopEngine
	ws.plantUML = cfg.PlantUML
	return ws
}

// SetPlantUMLRenderer wires the diagram renderer used by markdown previews.
// Sessions created after this call pick it up; nil renders return an
// actionable "unavailable" error.
func (s *WSServer) SetPlantUMLRenderer(r PlantUMLRenderer) {
	s.plantUML = r
}

func (s *WSServer) broadcast(msg protocol.WSOutboundMessage) {
	s.mu.RLock()
	sessions := make([]*Session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.mu.RUnlock()

	for _, sess := range sessions {
		sess.sendMessage(msg)
	}
}

// HandleWebSocket handles the /ws endpoint.
func (s *WSServer) HandleWebSocket(w http.ResponseWriter, r *http.Request) {
	upgrader := websocket.Upgrader{
		CheckOrigin: s.checkOrigin,
	}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		s.logger.Error("WebSocket upgrade failed", "error", err)
		return
	}
	// Bound per-connection read memory; 16 MB leaves headroom for base64
	// image attachments while preventing unbounded-frame exhaustion.
	conn.SetReadLimit(wsReadLimit)

	s.handleNewConnection(conn)
}

func (s *WSServer) checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	if len(s.cfg.CORSOrigins) == 0 {
		return false
	}
	for _, allowed := range s.cfg.CORSOrigins {
		if origin == allowed {
			return true
		}
	}
	s.logger.Warn("rejected WebSocket connection: origin not allowed", "origin", origin)
	return false
}

// AttachExternalConnection feeds an externally-created WebSocket connection
// (e.g. from a relay data socket) into the same session lifecycle as local
// inbound connections.
func (s *WSServer) AttachExternalConnection(conn WSConn) {
	s.handleNewConnection(conn)
}

// SetRelayRTTProvider sets the function used to read the current
// daemon↔relay leg RTT; it is passed to relay sessions for pong replies.
func (s *WSServer) SetRelayRTTProvider(fn func() (rttMs int64, measuredAt time.Time, ok bool)) {
	s.relayRTTProvider = fn
}

// OnHelloProcessed registers a callback that fires when a hello handshake
// completes successfully (right after server_info is sent). This is used by
// the relay client to cancel the openTimer guard, mirroring Solo's
// clearTimeout(openTimeout) on socket "open".
func (s *WSServer) OnHelloProcessed(fn func()) {
	s.onHelloMu.Lock()
	s.onHelloCallback = fn
	s.onHelloMu.Unlock()
}

// fireHelloProcessed invokes the registered hello-processed callback.
func (s *WSServer) fireHelloProcessed() {
	s.onHelloMu.Lock()
	fn := s.onHelloCallback
	s.onHelloCallback = nil
	s.onHelloMu.Unlock()
	if fn != nil {
		fn()
	}
}

// Close shuts down all sessions, including any in the grace period.
func (s *WSServer) Close() {
	close(s.done)
	if s.unsubscribePush != nil {
		s.unsubscribePush()
	}
	s.tmuxWatcher.Stop()
	// Stop timers and active sockets outside the registry lock. A running
	// grace callback can also be trying to remove its own session.
	s.mu.Lock()
	sessions := s.sessions
	s.sessions = make(map[string]*Session)
	s.mu.Unlock()
	for _, sess := range sessions {
		daemonmetrics.SessionsActive.Dec()
		sess.shutdownForReplacement()
	}
}

// handleNewConnection manages a single WebSocket connection lifecycle.
func (s *WSServer) handleNewConnection(conn WSConn) { //nolint:gocyclo // grandfathered CC=23
	helloTimer := time.NewTimer(protocol.HelloTimeoutMs * time.Millisecond)
	defer helloTimer.Stop()

	helloCh := make(chan *protocol.WSInboundMessage, 1)
	errCh := make(chan error, 1)

	go func() {
		_, msg, err := conn.ReadMessage()
		if err != nil {
			errCh <- err
			return
		}
		var wsMsg protocol.WSInboundMessage
		if err := json.Unmarshal(msg, &wsMsg); err != nil {
			errCh <- fmt.Errorf("invalid JSON: %w", err)
			return
		}
		helloCh <- &wsMsg
	}()

	var hello *protocol.WSInboundMessage
	select {
	case hello = <-helloCh:
		s.logger.Info("hello received", "clientId", hello.ClientID, "clientType", hello.ClientType, "protocolVersion", hello.ProtocolVersion)
	case err := <-errCh:
		s.logger.Info("connection closed before hello", "error", err)
		_ = conn.Close()
		return
	case <-helloTimer.C:
		s.logger.Info("hello timeout, closing connection")
		_ = conn.WriteMessage(websocket.CloseMessage,
			websocket.FormatCloseMessage(protocol.WSCloseHelloTimeout, "hello timeout"))
		_ = conn.Close()
		return
	case <-s.done:
		s.logger.Info("server shutting down, closing connection")
		_ = conn.Close()
		return
	}

	if hello.Type != "hello" {
		s.logger.Info("invalid hello type", "type", hello.Type)
		_ = conn.WriteMessage(websocket.CloseMessage,
			websocket.FormatCloseMessage(protocol.WSCloseInvalidHello, "expected hello message"))
		_ = conn.Close()
		return
	}
	if hello.ProtocolVersion != protocol.WSProtocolVersion {
		s.logger.Info("incompatible protocol version", "version", hello.ProtocolVersion, "expected", protocol.WSProtocolVersion)
		_ = conn.WriteMessage(websocket.CloseMessage,
			websocket.FormatCloseMessage(protocol.WSCloseIncompatibleProtocol, "incompatible protocol version"))
		_ = conn.Close()
		return
	}

	clientID := hello.ClientID
	clientType := hello.ClientType

	var hostname *string
	if name, err := os.Hostname(); err == nil && name != "" {
		hostname = &name
	}
	serverInfo := protocol.NewSessionMessage(&protocol.StatusMessage{
		Type: "status",
		Payload: protocol.ServerInfoPayload{
			Status:   "server_info",
			ServerID: s.cfg.ServerID,
			Hostname: hostname,
			Version:  strPtr(s.cfg.Version),
			Capabilities: &protocol.ServerCapabilities{
				TmuxGrid: true, TmuxDelta: true, TmuxStream: os.Getenv("SOLO_TMUX_CONTROL") == "1", HomeSummary: true, HomeEvents: true, UsageProviderRefresh: true, TmuxAssistant: s.tmuxAssist != nil, GuardedTmuxInput: true, AgentMessageReceipts: true, Ideas: s.scheduleStore != nil, Tasks: s.scheduleStore != nil,
				IdeaAgentSessions: s.scheduleStore != nil,
				IdeaRecovery:      s.scheduleStore != nil && schedule.WorkerSupported,
				TaskScheduler:     s.scheduleStore != nil,
				AgentCenter:       s.center != nil,
				TaskControl:       s.scheduleStore != nil,
				TaskRecovery:      s.scheduleStore != nil && schedule.WorkerSupported,
				Voice: &protocol.VoiceCapabilities{
					Dictation: protocol.VoiceFeatureStatus{Enabled: false, Reason: "not_implemented"},
					Voice:     protocol.VoiceFeatureStatus{Enabled: false, Reason: "not_implemented"},
				},
			},
			Features: &protocol.ServerFeatures{
				ProvidersSnapshot: ptrBool(true),
			},
		},
	})

	data, err := json.Marshal(serverInfo)
	if err != nil {
		s.logger.Error("cannot marshal server_info", "error", err)
		_ = conn.Close()
		return
	}
	if err := conn.WriteMessage(websocket.TextMessage, data); err != nil {
		s.logger.Error("cannot send server_info", "error", err)
		_ = conn.Close()
		return
	}
	s.logger.Info("server_info sent", "clientId", clientID, "bytes", len(data))

	// Signal that the hello handshake completed successfully.
	// This allows the relay client to cancel the openTimer guard,
	// preventing it from killing healthy, long-running sessions.
	s.fireHelloProcessed()

	// ReplaceConn checks grace and registers the socket atomically. If
	// expiry won, the caller still owns conn and can start a clean session.
	s.mu.RLock()
	existing := s.sessions[clientID]
	s.mu.RUnlock()
	if existing != nil && existing.ReplaceConn(conn) == nil {
		// Expiry removes the session. Another socket may already be active.
		s.logger.Info("client disconnected after session resume", "clientId", clientID)
		return
	}

	sess := NewSessionWithConfig(clientID, string(clientType), conn, SessionConfig{
		Config:         s.cfg,
		Logger:         s.logger,
		AgentMgr:       s.agentMgr,
		TimelineStore:  s.timelineStore,
		Registry:       s.registry,
		WorkspaceStore: s.workspaceStore,
		TerminalMgr:    s.terminalMgr,
		ProjectReg:     s.projectReg,
		WorkspaceReg:   s.workspaceReg,
		GitSvc:         s.gitSvc,
		ScriptMgr:      s.scriptMgr,
		ScriptProxy:    s.scriptProxy,
		Broadcast:      s.broadcast,
		ScheduleStore:  s.scheduleStore,
		LoopStore:      s.loopStore,
		LoopEngine:     s.loopEngine,
		PlantUML:       s.plantUML,
	})
	sess.tmuxAssist = s.tmuxAssist
	if _, isRelay := conn.(*relayclient.E2EEConn); isRelay {
		sess.SetIsRelay(true)
		sess.SetRelayRTTProvider(s.relayRTTProvider)
	}
	if s.gracePeriod > 0 {
		sess.gracePeriod = s.gracePeriod
	}
	sess.SetPushTokenStore(s.pushTokenStore)

	sess.SetActivityTracker(s.activityTracker)
	sess.SetMemoryBridge(s.memoryBridge)
	sess.SetExitRequester(s.requestExit)
	sess.center = s.center
	sess.tmuxWatcher = s.tmuxWatcher
	sess.homeCache = &s.homeCache
	sess.tmuxScans = &s.tmuxScans

	// Set callback so the session can remove itself from the map when grace expires.
	sess.onGraceExpire = func() {
		s.mu.Lock()
		if s.sessions[clientID] == sess {
			delete(s.sessions, clientID)
			daemonmetrics.SessionsActive.Dec()
		}
		s.mu.Unlock()
	}

	s.logger.Info("client connected", "clientId", clientID, "clientType", clientType)
	daemonmetrics.ConnectionsTotal.Inc()

	s.mu.Lock()
	select {
	case <-s.done:
		s.mu.Unlock()
		sess.shutdownForReplacement()
		return
	default:
	}
	previous := s.sessions[clientID]
	s.sessions[clientID] = sess
	if previous == nil {
		daemonmetrics.SessionsActive.Inc()
	}
	s.mu.Unlock()
	if previous != nil {
		previous.shutdownForReplacement()
	}

	sess.Run()
	// The expiry callback only removes this specific session. A new socket
	// may have resumed it by the time Run returns.
	s.logger.Info("client disconnected", "clientId", clientID)
}

func ptrBool(b bool) *bool { return &b }
