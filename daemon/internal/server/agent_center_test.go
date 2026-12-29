package server

import (
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/WuErPing/solo/daemon/internal/agent"
	"github.com/WuErPing/solo/daemon/internal/agent/providers/codex"
	"github.com/WuErPing/solo/daemon/internal/agentdiscovery"
	"github.com/WuErPing/solo/daemon/internal/config"
	"github.com/WuErPing/solo/protocol"
)

const native = "01912345-78ab-7def-aabc-112233445566"

func TestAgentCenterCorrelation(t *testing.T) {
	now := time.Now()
	c := &agentCenter{}
	procs := []agentdiscovery.Process{
		{PID: 101, Provider: "codex", NativeID: native, StartedAt: now, Ancestors: []int{100, os.Getpid()}},
		{PID: 202, Foreground: true, Provider: "pi", Cwd: "/a", Ancestors: []int{201, 200}, Model: "model", StartedAt: now},
		{PID: 203, Provider: "pi", Cwd: "/a", StartedAt: now},
		{PID: 204, Provider: "kimi", Cwd: "/a", StartedAt: now, Worker: true},
	}
	managed := []protocol.AgentInstance{{AgentID: "solo", ID: "m", PID: 100, Provider: "codex", Access: "managed", Source: "managed", Status: "busy"}}
	panes := map[int]centerPane{200: {id: "%7", pid: 200, session: "work", provider: "pi", signal: "waiting"}}
	rows, load := c.merge(now, managed, procs, panes)
	if len(rows) != 4 || len(load) != 1 || rows[0].NativeID != native || rows[0].PID != 101 || rows[0].AgentID != "solo" {
		t.Fatalf("merged %v load %v", rows, load)
	}
	if rows[1].PaneID != "%7" || rows[1].PanePID != 200 || rows[1].Status != "waiting" || rows[1].Access != "terminal" || rows[1].Model != "model" || rows[2].Access != "observe" {
		t.Fatal(rows)
	}
	procs[2].CPUTime = time.Second
	procs[3].CPUTime = time.Second
	rows, load = c.merge(now.Add(time.Second), managed, procs, panes)
	if len(load) != 2 || rows[2].Status != "busy" {
		t.Fatalf("%+v %+v", rows, load)
	}
	rows, _ = c.merge(now.Add(time.Hour), managed, procs, panes)
	if rows[2].Status != "stalled" {
		t.Fatal(rows)
	}
}

func TestAgentCenterHistory(t *testing.T) {
	now := time.Now()
	p := agentdiscovery.Process{PID: 47, Provider: "codex", Cwd: t.TempDir(), NativeID: native, StartedAt: now}
	c := &agentCenter{}
	one, _ := c.merge(now, nil, []agentdiscovery.Process{p}, nil)
	if one[0].Access != "observe" {
		t.Fatal(one)
	}
	first := one[0].ID
	p.StartedAt = now.Add(time.Second)
	p.NativeID = ""
	rows, _ := c.merge(now.Add(time.Minute), nil, []agentdiscovery.Process{p}, nil)
	if len(rows) != 2 || rows[0].ID == first || rows[1].Status != "exited" || rows[1].Access != "observe" {
		t.Fatal(rows)
	}
	rows, _ = c.merge(now.Add(2*time.Minute), nil, nil, nil)
	i := slices.IndexFunc(rows, func(a protocol.AgentInstance) bool { return a.ID == first })
	if i < 0 || rows[i].Access != "resume" {
		t.Fatal(rows)
	}
	p.NativeID = native
	rows, _ = c.merge(now.Add(3*time.Minute), nil, []agentdiscovery.Process{p}, nil)
	for _, a := range rows {
		if a.Access == "resume" {
			t.Fatal("duplicate writer", a)
		}
	}
	c.merge(now.Add(2*time.Hour), nil, nil, nil)
	rows, _ = c.merge(now.Add(4*time.Hour), nil, nil, nil)
	if len(rows) != 0 {
		t.Fatal("stale", rows)
	}
}

func TestAgentCenterWS(t *testing.T) {
	ws, ts := newTestWSServer(t)
	dir := t.TempDir()
	ws.center.scan = func(context.Context) ([]agentdiscovery.Process, error) {
		return []agentdiscovery.Process{{Provider: "codex", PID: 912, Cwd: dir, NativeID: native, StartedAt: time.Now()}}, nil
	}
	ws.center.panes = nil
	conn := dialAndHello(t, ts.URL, "agent-center")
	defer conn.Close()
	readInitialMessages(t, conn)
	send := centerClient(t, conn)
	out := send("list", "")
	if len(out.Entries) != 1 || out.RequestID != "req" || out.Entries[0].PID != 912 {
		t.Fatal(out)
	}
	for _, action := range []string{"resume", "other"} {
		if o := send(action, out.Entries[0].ID); o.Error == "" || o.AgentID != "" {
			t.Fatal(o)
		}
	}
}

func TestAgentCenterUnhealthyScan(t *testing.T) {
	c := &agentCenter{scan: func(context.Context) ([]agentdiscovery.Process, error) { return nil, errors.New("sensitive args") }}
	rows, warn := c.refresh(true)
	if len(rows) != 0 || warn == "" || strings.Contains(warn, "sensitive") {
		t.Fatal(rows, warn)
	}
}

func TestAgentCenterSignals(t *testing.T) {
	for in, want := range map[string]string{"Approve this action? [y/N]": "waiting", "Permission required": "waiting", "Quota exhausted, try later": "quota", "Process exited with code 1": "failed", "normal": "", "": "", "Tokens left 100": ""} {
		if got := paneSignal(in); got != want {
			t.Errorf("%s got %s", in, got)
		}
	}
	s := protocol.AgentSnapshotPayload{Status: protocol.AgentRunning, PendingPermissions: []any{1}}
	if v := managedInstance(s, false); v.Status != "waiting" {
		t.Fatal(v)
	}
	s.PendingPermissions = nil
	if v := managedInstance(s, false); v.Status != "stalled" {
		t.Fatal(v)
	}
	msg := "quota exceeded: PRIVATE"
	s.Status, s.LastError = protocol.AgentError, &msg
	if v := managedInstance(s, true); v.Status != "quota" || strings.Contains(v.Detail, "PRIVATE") {
		t.Fatal(v)
	}
}

func TestCenterForeground(t *testing.T) {
	ps := []agentdiscovery.Process{{PID: 42, Provider: "pi", Ancestors: []int{41}, Foreground: true}, {PID: 44, Provider: "pi", Ancestors: []int{41}}}
	names := map[string]bool{"pi": true}
	info := "%2\t41\tnode\tbuild"
	p := identifyPane(info, ps, names)
	if p.pid != 41 || p.id != "%2" {
		t.Fatalf("foreground not confirmed %+v", p)
	}
	panes := map[int]centerPane{41: p}
	if lookupPane(ps[1], panes).id != "" || lookupPane(ps[0], panes).id == "" {
		t.Fatal("background linked")
	}
	for _, in := range []string{"", "%3\t41\tzsh\tbuild", "%4\t41\tother\tbuild", "%4\t41\tpi\t"} {
		if identifyPane(in, ps, names).id != "" {
			t.Fatal(in)
		}
	}
	ps[1].Foreground = true
	if identifyPane(info, ps, names).id != "" {
		t.Fatal("ambiguous pane")
	}
}

func TestCenterWorkerNotResumable(t *testing.T) {
	now := time.Now()
	p := agentdiscovery.Process{Provider: "codex", PID: 335, NativeID: native, Worker: true, Cwd: "/a", StartedAt: now}
	c := &agentCenter{}
	c.merge(now, nil, []agentdiscovery.Process{p}, nil)
	rows, _ := c.merge(now.Add(time.Second), nil, nil, nil)
	if len(rows) != 1 || rows[0].Access != "observe" {
		t.Fatal(rows)
	}
}

func TestCenterValidateTerminal(t *testing.T) {
	ws, ts := newTestWSServer(t)
	now := time.Now()
	var active atomic.Bool
	active.Store(true)
	ws.center.scan = func(context.Context) ([]agentdiscovery.Process, error) {
		return []agentdiscovery.Process{{Provider: "codex", PID: 912, Foreground: active.Load(), Ancestors: []int{911}, StartedAt: now}}, nil
	}
	ws.center.panes = func(context.Context, []agentdiscovery.Process) map[int]centerPane {
		return map[int]centerPane{911: {id: "%2", pid: 911, session: "test", provider: "codex"}}
	}
	conn := dialAndHello(t, ts.URL, "terminal")
	defer conn.Close()
	readInitialMessages(t, conn)
	send := centerClient(t, conn)
	row := send("list", "").Entries[0]
	if o := send("terminal", row.ID); o.Error != "" || len(o.Entries) != 1 || o.Entries[0].ID != row.ID || o.Entries[0].Access != "terminal" {
		t.Fatalf("%+v", o)
	}
	active.Store(false)
	if o := send("terminal", row.ID); o.Error == "" || len(o.Entries) != 0 {
		t.Fatalf("stale access %+v", o)
	}
}

func TestAgentCenterNativeHistory(t *testing.T) {
	ws, ts := newTestWSServer(t)
	// Resume is a local metadata operation. Register an inert executable and
	// check that processing an observation never starts a prompt or the CLI.
	path := t.TempDir() + "/codex"
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	ws.registry.Register(codex.NewClient(path, newTestLogger()))
	ws.center.panes = nil
	ws.center.scan = func(context.Context) ([]agentdiscovery.Process, error) { return nil, nil }
	p := agentdiscovery.Process{Provider: "codex", PID: 1 << 29, Cwd: t.TempDir(), NativeID: native, Model: "test", StartedAt: time.Now()}
	seen, _ := ws.center.merge(time.Now(), nil, []agentdiscovery.Process{p}, nil)
	undo := false
	ws.registry.SetProviderSettings(map[string]config.ProviderSettingsConfig{"codex": {Enabled: &undo}})
	conn := dialAndHello(t, ts.URL, "recover")
	defer conn.Close()
	readInitialMessages(t, conn)
	send := centerClient(t, conn)
	row := send("list", "").Entries[0]
	if row.ID != seen[0].ID || row.Access != "observe" {
		t.Fatal("disabled provider", row)
	}
	if r := send("resume", row.ID); r.Error == "" {
		t.Fatal("disabled provider resumed", r)
	}
	ws.registry.SetProviderSettings(nil)
	r := send("resume", row.ID)
	if r.Error != "" || r.AgentID == "" {
		t.Fatalf("resume failed: %+v", r)
	}
	if retry := send("resume", row.ID); retry.AgentID != "" || retry.Error == "" {
		t.Fatal("duplicate restore", retry)
	}
	items := send("list", "").Entries
	if len(items) != 1 || items[0].Access != "managed" || items[0].AgentID != r.AgentID || items[0].Cwd != p.Cwd || items[0].NativeID != native || items[0].Status != "idle" || items[0].Model != "test" {
		t.Fatalf("%+v", items)
	}
	if originalGone(os.Getpid()) || originalGone(0) {
		t.Fatal("unsafe PID check")
	}
}

func TestCenterResumeProviders(t *testing.T) {
	for _, p := range []string{"pi", "codex", "claude", "kimi", "opencode", "qodercli"} {
		row := protocol.AgentInstance{Provider: p, Cwd: "/a", NativeID: native}
		if p == "opencode" {
			row.NativeID = "ses_01testFixture"
		}
		if canResume(row, nil) != (p != "qodercli") {
			t.Error(p)
		}
		if canResume(row, []protocol.AgentInstance{row}) {
			t.Error("same native session", p)
		}
		row.NativeID = "--sk-bad"
		if canResume(row, nil) {
			t.Error("bad id", p)
		}
	}
}

func centerClient(t *testing.T, conn *websocket.Conn) func(string, string) protocol.AgentCenterResponsePayload {
	t.Helper()
	return func(action, id string) protocol.AgentCenterResponsePayload {
		t.Helper()
		r := protocol.AgentCenterRequest{Type: "agent_center_request", Action: action, ID: id, RequestID: "req"}
		if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(r)}); err != nil {
			t.Fatal(err)
		}
		return decodeSessionPayload[protocol.AgentCenterResponsePayload](t, readUntilType(t, conn, "agent_center_response"))
	}
}

func TestCenterAvoidDoubleBookingExisting(t *testing.T) {
	ws, _ := newTestWSServer(t)
	a, err := ws.agentMgr.CreateAgent(t.Context(), &protocol.AgentSessionConfig{Provider: "mock", Cwd: t.TempDir()}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ws.agentMgr.DeleteAgent(a.ID) })
	var reserved atomic.Bool
	defer ws.agentMgr.Subscribe(func(e agent.AgentEvent) {
		if e.Type == agent.EventAgentState && e.AgentID == a.ID && a.HasTaskReservation() {
			reserved.Store(true)
		}
	})()
	r := newDaemonRunner(ws.agentMgr, newTestLogger())
	var job protocol.StoredSchedule
	job.Target.Type = "agent"
	job.Target.AgentID = a.ID
	job.Prompt = "test"
	out := r.Run(job)
	if out.Error != nil || !reserved.Load() {
		t.Fatal("a scheduled turn must not compete with its own claim", out.Error)
	}
}
func TestCenterNestedAgents(t *testing.T) {
	p := agentdiscovery.Process{PID: 5, Ancestors: []int{os.Getpid()}, Provider: "pi"}
	child := agentdiscovery.Process{PID: 6, Ancestors: []int{5, os.Getpid()}, Provider: "pi"}
	for _, input := range [][]agentdiscovery.Process{{p, child}, {child, p}} {
		c := &agentCenter{}
		rows, _ := c.merge(time.Now(), []protocol.AgentInstance{{Provider: "pi", AgentID: "m", PID: 5}}, input, nil)
		if len(rows) != 2 || rows[0].PID != 5 || rows[1].PID != 6 {
			t.Fatal(rows)
		}
	}
}
func TestCenterWorkerStillProtected(t *testing.T) {
	now := time.Now()
	p := agentdiscovery.Process{Provider: "pi", PID: 335, NativeID: native, Worker: true, Cwd: "/a", StartedAt: now, Foreground: true}
	c := &agentCenter{}
	c.merge(now, nil, []agentdiscovery.Process{p}, nil)
	c.merge(now.Add(time.Second), nil, nil, nil)
	p.Worker = false
	c.merge(now.Add(2*time.Second), nil, []agentdiscovery.Process{p}, nil)
	c.merge(now.Add(3*time.Second), nil, []agentdiscovery.Process{p}, nil)
	rows, _ := c.merge(now.Add(4*time.Second), nil, nil, nil)
	if len(rows) != 1 || rows[0].Access != "observe" {
		t.Fatal(rows)
	}
}
