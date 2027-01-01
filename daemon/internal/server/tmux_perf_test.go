package server

import (
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

func TestPaneDeltaReconstructsFrames(t *testing.T) {
	old := strings.Repeat("fixed\n", 40) + "\x1b[32m你好\n\n"
	for _, next := range []string{old + "more\n", "earlier\n" + old, strings.Replace(old, "你好", "yes", 1), strings.TrimPrefix(old, "fixed\n") + "end\n", old[:len(old)-2]} {
		patch := paneDelta(old, next, "hash")
		if patch == nil {
			t.Fatalf("missing patch for %q", next)
		}
		base := strings.Split(old, "\n")[patch.Drop:]
		rows := append([]string{}, base[:patch.Keep]...)
		rows = append(rows, patch.Rows...)
		rows = append(rows, base[len(base)-patch.Tail:]...)
		if strings.Join(rows, "\n") != next {
			t.Fatalf("invalid patch %+v", patch)
		}
	}
	if paneDelta("a", "b", "hash") != nil {
		t.Fatal("short frame should be sent intact")
	}
}

func TestTmuxHistoryRefresh(t *testing.T) {
	store := NewAgentCommandStore(t.TempDir())
	entry := AgentCommandEntry{AgentName: "codex", LaunchCmd: "codex", LastSeen: "2020-01-01T00:00:00Z"}
	store.entries = []AgentCommandEntry{entry}
	store.refresh([]AgentCommandEntry{entry})
	fresh := store.Entries()[0]
	if fresh.LastSeen == entry.LastSeen {
		t.Fatal("stale launch retained")
	}
	saved, err := os.Stat(store.dataPath)
	if err != nil {
		t.Fatal(err)
	}
	store.refresh([]AgentCommandEntry{entry})
	again, err := os.Stat(store.dataPath)
	if err != nil || !os.SameFile(saved, again) {
		t.Fatal("unchanged command rewritten")
	}
}

func TestPaneFrameBudget(t *testing.T) {
	var frames paneFrames
	pane := &protocol.TmuxPaneInfo{PaneID: "%1", PanePID: 3}
	previous := strings.Repeat(strings.Repeat("a", 90)+"\n", 200) + "old\n"
	next := strings.TrimSuffix(previous, "old\n") + "new\n"
	hash := computeContentHash(previous)
	if frames.update(pane, tmuxPaneMetadata{cols: 90}, nil, hash, previous) != nil {
		t.Fatal("unexpected initial patch")
	}
	delta := frames.update(pane, tmuxPaneMetadata{cols: 90}, &hash, computeContentHash(next), next)
	wire, err := json.Marshal(delta)
	if err != nil || delta == nil || len(wire) > len(next)/20 {
		t.Fatalf("patch exceeds 5%% budget: %s", wire)
	}
	t.Logf("changed row, full=%d B delta=%d B", len(next), len(wire))
	for _, miss := range []struct {
		pid, cols int
		base      string
	}{
		{3, 90, "stale"}, {4, 90, hash}, {3, 80, hash},
	} {
		frames.update(pane, tmuxPaneMetadata{cols: 90}, nil, hash, previous)
		other := &protocol.TmuxPaneInfo{PaneID: "%1", PanePID: miss.pid}
		if frames.update(other, tmuxPaneMetadata{cols: miss.cols}, &miss.base, "new", next) != nil {
			t.Fatal("need a full snapshot")
		}
	}
	frames.update(pane, tmuxPaneMetadata{cols: 90}, nil, hash, strings.Repeat("x", 2<<20+1))
	if frames.body != "" {
		t.Fatal("oversized frame retained")
	}
}

func TestWatcherLease(t *testing.T) {
	w := NewTmuxPaneWatcher(nil, nil)
	defer w.Stop()
	now := time.Now()
	w.renew(now, false)
	if w.delay(now) != 2*time.Second {
		t.Fatal("dashboard must poll slowly")
	}
	w.renew(now, true)
	w.renew(now, false)
	if w.delay(now) != defaultTmuxWatchInterval || w.delay(now.Add(20*time.Second)) != 0 {
		t.Fatal("active pane lease not respected")
	}
}

func TestTmuxBatchedRead(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("requires tmux")
	}
	root, err := os.MkdirTemp("/tmp", "solo-batch-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	tm := func(a ...string) string {
		t.Helper()
		b, e := exec.Command("tmux", a...).CombinedOutput()
		if e != nil {
			t.Fatalf("%v %v %s", a, e, b)
		}
		return strings.TrimSpace(string(b))
	}
	tm("-f", "/dev/null", "new-session", "-d", "-s", "one", "printf first; sleep 20")
	defer tm("kill-server")
	tm("new-session", "-d", "-s", "two", "printf second; sleep 20")
	tm("set-option", "-g", "status-right", "hello-#S")
	var agents []protocol.TmuxAgentInfo
	for _, name := range []string{"one", "two"} {
		id := tm("display-message", "-p", "-t", name, "#{pane_id}")
		agents = append(agents, protocol.TmuxAgentInfo{PaneID: id})
	}
	var content map[string]string
	for range 60 {
		content = captureAgentPanes(agents)
		if strings.Contains(content[agents[1].PaneID], "second") {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if !strings.HasPrefix(content[agents[0].PaneID], "first") || !strings.HasPrefix(content[agents[1].PaneID], "second") {
		t.Fatal(content)
	}
	right, err := batchStatusRight([]string{"one", "two"})
	if err != nil || right["one"] != "hello-one" || right["two"] != "hello-two" {
		t.Fatal(right, err)
	}
	right, err = batchStatusRight([]string{"one", "missing", "bad:", "two"})
	if err != nil || right["one"] != "hello-one" || right["two"] != "hello-two" || right["missing"] != "" {
		t.Fatal(right, err)
	}
	_, m, err := captureTmuxPane(agents[0].PaneID, -20, 0)
	if err != nil || m.pane == nil || m.pane.SessionName != "one" || m.pane.PanePID <= 0 || m.pane.PaneID != agents[0].PaneID {
		t.Fatalf("missing identity: %+v %v", m, err)
	}
}

func BenchmarkPaneDelta(b *testing.B) {
	for _, size := range []int{200, 1000, 5000} {
		var lines []string
		for i := 0; i < size; i++ {
			lines = append(lines, fmt.Sprintf("%d %s", i, strings.Repeat("a", 90)))
		}
		prev := strings.Join(lines, "\n")
		next := strings.Join(lines[1:], "\n") + "\nlatest"
		b.Run(fmt.Sprint(size), func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				if p := paneDelta(prev, next, "base"); p == nil || len(p.Rows) > 2 {
					b.Fatal("expected a compact tail")
				}
			}
		})
	}
}

func TestTmuxControlAndHistory(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("requires tmux")
	}
	root, err := os.MkdirTemp("/tmp", "solo-live-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	t.Setenv("SOLO_TMUX_CONTROL", "1")
	tm := func(a ...string) string {
		t.Helper()
		b, e := exec.Command("tmux", a...).CombinedOutput()
		if e != nil {
			t.Fatalf("%v %v %s", a, e, b)
		}
		return strings.TrimSpace(string(b))
	}
	id := tm("-f", "/dev/null", "new-session", "-d", "-s", "pages", "-x", "85", "-y", "22", "-P", "-F", "#{pane_id}", "seq 1 650; cat")
	defer tm("kill-server")
	updates := make(chan struct{}, 1)
	w := NewTmuxPaneWatcher(nil, func(protocol.WSOutboundMessage) {
		select {
		case updates <- struct{}{}:
		default:
		}
	})
	defer w.Stop()
	deadline := time.Now().Add(4 * time.Second)
	for !w.control("pages", id) || !strings.Contains(tm("capture-pane", "-p", "-t", id), "650") {
		if time.Now().After(deadline) {
			t.Fatal("stream not ready")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if size := tm("display-message", "-p", "-t", id, "#{pane_width}x#{pane_height}"); size != "85x22" {
		t.Fatal(size)
	}
	original, meta, err := captureTmuxPane(id, -200, 0)
	if err != nil || meta.pane == nil {
		t.Fatal(err)
	}
	req := &protocol.TmuxCapturePaneRequest{PaneID: id, SessionName: "pages", PanePID: meta.pane.PanePID}
	var frames paneFrames
	frames.update(meta.pane, meta, nil, "base", original)
	page, ok := frames.refresh(req, 400)
	full, _, err := captureTmuxPane(id, -400, 0)
	if !ok || err != nil || page.content != full {
		t.Fatal("page mismatch", ok, err)
	}
	frames.update(meta.pane, page.meta, nil, "page", page.content)
	// Repeated requests cannot indefinitely reuse an unverified prefix.
	frames.captured = time.Now().Add(-10 * time.Second)
	baseHash := "page"
	req.LastContentHash = &baseHash
	rebased, err := frames.read(req, -400, 0)
	if err != nil || rebased.content != full || !rebased.meta.historyRead.After(frames.captured) {
		t.Fatal("missing full history recheck", err)
	}
	select {
	case <-updates:
	default:
	}
	tm("send-keys", "-t", id, "after-page", "Enter")
	select {
	case <-updates:
	case <-time.After(3 * time.Second):
		t.Fatal("missing activity")
	}
	next, ok := frames.refresh(req, 400)
	full, _, err = captureTmuxPane(id, -400, 0)
	if !ok || err != nil || next.content != full || !strings.Contains(full, "after-page") {
		t.Fatal("real-time mismatch", ok, err)
	}
}

func TestRollingFrameBudget(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 5000; i++ {
		fmt.Fprintf(&b, "%04d %s\n", i, strings.Repeat("x", 90))
	}
	before := b.String()
	_, tail, _ := strings.Cut(before, "\n")
	delta := paneDelta(before, tail+"new\n", "0123456789abcdef")
	data, err := json.Marshal(delta)
	if err != nil || delta == nil || delta.Drop != 1 || len(data) >= 1024 {
		t.Fatal("rolling frame exceeds budget", len(data), err)
	}
	t.Logf("rolling row, full=%d B delta=%d B", len(before), len(data))
}
