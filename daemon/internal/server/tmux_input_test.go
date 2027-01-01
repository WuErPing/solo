package server

import (
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

func getTmuxPaneMetadata(paneID string) tmuxPaneMetadata {
	_, meta, _ := captureTmuxPane(paneID, 0, 0)
	return meta
}

func waitForFullscreenProgram(t *testing.T, paneID, program string) {
	t.Helper()
	for deadline := time.Now().Add(8 * time.Second); time.Now().Before(deadline); {
		if c := getTmuxPaneMetadata(paneID).cursor; c != nil && c.Program == program && c.Alternate {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("expected fullscreen %s, got %+v", program, getTmuxPaneMetadata(paneID).cursor)
}

func TestGuardedPaneInput(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("requires tmux")
	}
	root, err := os.MkdirTemp("/tmp", "solo-input-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	output := filepath.Join(root, "bytes")
	cmd := exec.Command("tmux", "-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id} #{pane_pid}", "-s", "qa", "stty raw -echo && cat >"+output)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v %s", err, out)
	}
	defer exec.Command("tmux", "kill-session", "-t", "qa").Run()
	input := protocol.TmuxSendInputRequest{SessionName: "qa", Mode: "text", SendEnter: true}
	if _, err := fmt.Sscan(string(out), &input.PaneID, &input.PanePID); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		if _, err := os.Stat(output); err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	input.Keys = "must never arrive"
	input.PanePID++
	if err := sendPaneInput(&input); err == nil {
		t.Fatal("accepted recycled pane")
	}
	input.PanePID--
	input.SessionName = "stale"
	if err := sendPaneInput(&input); err == nil {
		t.Fatal("accepted stale session")
	}
	input.SessionName = "qa"
	var want strings.Builder
	for _, text := range []string{"Enter", "C-c", "Tab", "Up", "-review", "中文", "a; #{}", " \nend;"} {
		input.Keys = text
		if err := sendPaneInput(&input); err != nil {
			t.Fatal(err)
		}
		want.WriteString(text + "\r")
	}
	input.Mode = "raw"
	input.Keys = "\x00\x1b[A"
	input.SendEnter = false
	if err := sendPaneInput(&input); err != nil {
		t.Fatal(err)
	}
	want.WriteString(input.Keys)
	input.Mode = "key"
	input.Keys = "Tab"
	if err := sendPaneInput(&input); err != nil {
		t.Fatal(err)
	}
	want.WriteString("\t")
	if getTmuxPaneMetadata(input.PaneID).piPaging {
		t.Fatal("regular screen marked pageable")
	}
	for _, key := range []string{"PageUp", "PageDown", "C-End"} {
		input.Keys = key
		if err := sendPaneInput(&input); err == nil {
			t.Fatalf("sent %s to a regular shell", key)
		}
	}
	input.Keys = "Tab ; display-message"
	if err := sendPaneInput(&input); err == nil {
		t.Fatal("accepted invalid shortcut")
	}
	var got []byte
	for i := 0; i < 100; i++ {
		got, _ = os.ReadFile(output)
		if len(got) >= want.Len() {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if string(got) != want.String() {
		t.Fatalf("want %q got %q", want.String(), got)
	}
}

func TestFullScreenPaging(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("requires tmux")
	}
	root, err := os.MkdirTemp("/tmp", "solo-page-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	file := filepath.Join(root, "keys")
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("requires node to simulate the Pi terminal")
	}
	// Let Node signal readiness by entering the alternate screen only after
	// its raw input reader is attached. Stdout records keys, stderr is the pane.
	const reader = `process.stdin.setRawMode(true); process.stdin.pipe(process.stdout); process.stderr.write("\x1b[?1049h")`
	cmd := exec.Command("tmux", "-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id} #{pane_pid}", "-s", "qa",
		"exec node -e '"+reader+"' >"+file)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v %s", err, out)
	}
	defer exec.Command("tmux", "kill-session", "-t", "qa").Run()
	input := protocol.TmuxSendInputRequest{SessionName: "qa", Mode: "key"}
	if _, err := fmt.Sscan(string(out), &input.PaneID, &input.PanePID); err != nil {
		t.Fatal(err)
	}
	waitForFullscreenProgram(t, input.PaneID, "node")
	input.Keys = "PageUp"
	if err := sendPaneInput(&input); err == nil {
		t.Fatal("accepted a fullscreen app other than Pi")
	}
	if err := exec.Command("tmux", "select-pane", "-t", input.PaneID, "-T", "π - test").Run(); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"PageUp", "PageDown", "C-End"} {
		input.Keys = key
		if err := sendPaneInput(&input); err != nil {
			t.Fatal(key, err)
		}
	}
	if meta := getTmuxPaneMetadata(input.PaneID); !meta.piPaging || meta.cols <= 0 {
		t.Fatalf("fullscreen metadata missing: %+v", meta)
	}
	var got []byte
	for i := 0; i < 100; i++ {
		got, _ = os.ReadFile(file)
		if len(got) >= len("\x1b[5~\x1b[6~\x1b[1;5F") {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if string(got) != "\x1b[5~\x1b[6~\x1b[1;5F" {
		t.Fatalf("unexpected keys %q", got)
	}
}

func TestCodexPagingRequiresLiveFullscreenAndExplicitTarget(t *testing.T) {
	if os.Getenv("SOLO_TEST_CODEX_STDIN") == "1" {
		// Only the reader can signal readiness. The shell may finish exec
		// long before the instrumented test binary completes initialization.
		if _, err := os.Stderr.WriteString("\x1b[?1049h"); err != nil {
			t.Fatal(err)
		}
		_, _ = io.Copy(os.Stdout, os.Stdin)
		return
	}
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("requires tmux")
	}
	root, err := os.MkdirTemp("/tmp", "solo-codex-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	// An isolated, byte-recording foreground process, without launching a real agent.
	t.Setenv("SOLO_TEST_CODEX_STDIN", "1")
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	bin, err := os.ReadFile(self)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(root+"/codex", bin, 0700); err != nil {
		t.Fatal(err)
	}
	out, err := exec.Command("tmux", "-f", "/dev/null", "new-session", "-d", "-P", "-F", "#{pane_id} #{pane_pid}", "-s", "qa",
		`stty raw -echo && exec `+root+"/codex -test.run=^TestCodexPagingRequiresLiveFullscreenAndExplicitTarget$ >"+root+"/got").CombinedOutput()
	if err != nil {
		t.Fatalf("%v %s", err, out)
	}
	defer exec.Command("tmux", "kill-session", "-t", "qa").Run()
	m := protocol.TmuxSendInputRequest{SessionName: "qa", Mode: "key", Keys: "PageUp"}
	if _, err := fmt.Sscan(string(out), &m.PaneID, &m.PanePID); err != nil {
		t.Fatal(err)
	}
	waitForFullscreenProgram(t, m.PaneID, "codex")
	if err := sendPaneInput(&m); err == nil {
		t.Fatal("Pi paging must not leak into Codex")
	}
	c := getTmuxPaneMetadata(m.PaneID).cursor
	if c == nil || !c.CodexPaging || c.HistoryLines == nil || *c.HistoryLines != 0 {
		t.Fatalf("missing fullscreen paging or history depth: %+v", c)
	}
	m.ExpectedProgram = "codex"
	for _, key := range []string{"PageUp", "PageDown", "C-End"} {
		m.Keys = key
		if err := sendPaneInput(&m); err != nil {
			t.Fatalf("%s: %v, cursor: %+v", key, err, getTmuxPaneMetadata(m.PaneID).cursor)
		}
	}
	for _, args := range [][]string{{"copy-mode", "-t", m.PaneID}, {"send-keys", "-t", m.PaneID, "-X", "cancel", ";", "set-window-option", "-t", m.PaneID, "synchronize-panes", "on"}} {
		if out, err := exec.Command("tmux", args...).CombinedOutput(); err != nil {
			t.Fatalf("%v %s", err, out)
		}
		if err := sendPaneInput(&m); err == nil {
			t.Fatalf("sent a page key after %v", args)
		}
	}
	const want = "\x1b[5~\x1b[6~\x1b[1;5F"
	var got []byte
	for i := 0; i < 100; i++ {
		got, err = os.ReadFile(root + "/got")
		if len(got) >= len(want) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err != nil || string(got) != want {
		t.Fatalf("unexpected keys %q (%v)", got, err)
	}
}
