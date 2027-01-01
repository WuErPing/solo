package server

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/taskdb"
	"github.com/WuErPing/solo/daemon/internal/tmuxassist"
	"github.com/WuErPing/solo/protocol"
)

// Force every tmux subprocess, including the driver's, onto a private socket.
func TestTmuxAssistantPrivateServer(t *testing.T) {
	bin, err := exec.LookPath("tmux")
	if err != nil || runtime.GOOS == "windows" {
		t.Skip("needs a local tmux binary")
	}
	root, err := os.MkdirTemp("/tmp", "solo-ai-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("SOLO_TEST_TMUX", bin)
	t.Setenv("SOLO_TEST_SOCKET", filepath.Join(root, "sock"))
	if err = os.WriteFile(filepath.Join(root, "tmux"), []byte("#!/bin/sh\nexec \"$SOLO_TEST_TMUX\" -S \"$SOLO_TEST_SOCKET\" \"$@\"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", root+":"+os.Getenv("PATH"))
	t.Setenv("TMUX", "")
	tm := func(args ...string) string {
		t.Helper()
		b, err := exec.Command("tmux", args...).CombinedOutput()
		if err != nil {
			t.Fatalf("%v: %v %s", args, err, b)
		}
		return strings.TrimSpace(string(b))
	}
	// A detached pane can exist before Bash has drawn its first prompt.
	// Wait for an idle shell before asking the assistant to plan a command.
	startBash := func(args ...string) {
		t.Helper()
		pane := tm(append(args, "-P", "-F", "#{pane_id}", "-e", "PS1=solo$ ", "/bin/bash", "--noprofile", "--norc")...)
		for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
			if strings.HasSuffix(tm("capture-pane", "-p", "-t", pane), "solo$") {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("no Bash prompt in %s: %q", pane, tm("capture-pane", "-p", "-t", pane))
	}
	defer tm("kill-server")
	startBash("-f", "/dev/null", "new-session", "-d", "-s", "solo", "-x", "120", "-y", "24")
	ctx := t.Context()
	term := assistantTerminal{}
	list := term.List(ctx)
	if len(list) != 1 {
		t.Fatal(list)
	}
	target := list[0].Target
	db, err := taskdb.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	service, err := tmuxassist.New(ctx, db, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer service.Close()
	wait := func(state string) tmuxassist.Job {
		t.Helper()
		var reply tmuxassist.Payload
		for deadline := time.Now().Add(8 * time.Second); time.Now().Before(deadline); {
			reply = service.Handle(tmuxassist.Request{Op: "status", Target: target})
			if reply.Job.Status == state {
				return reply.Job
			}
			if reply.Job.Status == "failed" || reply.Job.Status == "unknown" {
				break
			}
			time.Sleep(30 * time.Millisecond)
		}
		t.Fatalf("wanted %s, got %+v, screen %q", state, reply, tm("capture-pane", "-p", "-t", target.PaneID))
		return reply.Job
	}
	start := func(mode string) {
		t.Helper()
		if reply := service.Handle(tmuxassist.Request{Op: "start", Target: target, Mode: mode, Message: "查看当前目录"}); reply.Error != "" {
			t.Fatal(reply.Error)
		}
	}
	start("auto")
	wait("succeeded")
	start("assist")
	wait("review")
	session := &Session{tmuxAssist: service}
	page := &protocol.TmuxSendInputRequest{PaneID: target.PaneID, PanePID: target.PanePID + 1,
		SessionName: target.SessionName, Mode: "key", Keys: "PageUp", ExpectedProgram: "codex"}
	if err := session.dispatchTmuxInput(page); err == nil || !strings.Contains(err.Error(), "busy") {
		t.Fatalf("paging must not take over an active pane: %v", err)
	}
	wait("review")
	service.TakeOver(target.PaneID)
	wait("cancelled")
	frame, err := term.Read(ctx, target, 50)
	if err != nil {
		t.Fatal(err)
	}
	tm("set-window-option", "synchronize-panes", "on")
	if err = term.Write(ctx, frame, tmuxassist.Action{Kind: "send_key"}, "Enter"); err == nil {
		t.Fatal("synchronized pane allowed a write")
	}
	if _, err = term.Read(ctx, target, 50); err == nil {
		t.Fatal("synchronized pane readable")
	}
	tm("set-window-option", "synchronize-panes", "off")
	startBash("new-window", "-d", "-n", "second")
	list = term.List(ctx)
	if len(list) != 2 {
		t.Fatal(list)
	}
	frame, err = term.Read(ctx, list[1].Target, 50)
	if err != nil {
		t.Fatal(err)
	}
	if err = term.Write(ctx, frame, tmuxassist.Action{Kind: "switch_window"}, ""); err != nil {
		t.Fatal(err)
	}
	if got := tm("display-message", "-p", "#{pane_id}"); got != list[1].PaneID {
		t.Fatal(got)
	}
}

func TestAgentPromptBracketsBodyAndSubmitsExactlyOnce(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil || runtime.GOOS == "windows" {
		t.Skip("requires tmux")
	}
	root, err := os.MkdirTemp("/tmp", "solo-submit-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	file := filepath.Join(root, "input")
	out, err := exec.Command("tmux", "-f", "/dev/null", "new-session", "-d", "-s", "submit",
		`stty raw -echo && printf '\033[?2004h' && exec cat >`+file).CombinedOutput()
	if err != nil {
		t.Fatalf("%v %s", err, out)
	}
	defer exec.Command("tmux", "kill-server").Run()
	for i := 0; i < 100; i++ {
		if _, err = os.Stat(file); err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	ctx := t.Context()
	term := assistantTerminal{}
	list := term.List(ctx)
	if len(list) != 1 || list[0].SessionName != "submit" {
		t.Fatal(list)
	}
	frame, err := term.Read(ctx, list[0].Target, 50)
	if err != nil {
		t.Fatal(err)
	}
	a := tmuxassist.Action{Kind: "send_text", Value: "test-message 请检查部署配置；保留 Enter #{}"}
	stale := frame
	stale.Identity = "0/@99999/1"
	if err := term.Write(ctx, stale, a, a.Value); err == nil {
		t.Fatal("stale target accepted")
	}
	if err := term.Write(ctx, frame, a, a.Value); err != nil {
		t.Fatal(err)
	}
	want := "\x1b[200~" + a.Value + "\x1b[201~\r"
	var got []byte
	for i := 0; i < 100; i++ {
		got, _ = os.ReadFile(file)
		if len(got) >= len(want) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if string(got) != want {
		t.Fatalf("want %q, got %q", want, got)
	}
	buffers, err := exec.Command("tmux", "list-buffers", "-F", "#{buffer_name}").Output()
	if err != nil || len(buffers) > 0 {
		t.Fatalf("leaked buffers %q %v", buffers, err)
	}
}
