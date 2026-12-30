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
	tm("-f", "/dev/null", "new-session", "-d", "-s", "solo", "-x", "120", "-y", "24", "/bin/bash --noprofile --norc")
	defer tm("kill-server")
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
	tm("new-window", "-d", "-n", "second", "/bin/bash --noprofile --norc")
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
