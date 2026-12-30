package server

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

func TestTmuxCursorGrid(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux not installed")
	}
	root, err := os.MkdirTemp("/tmp", "solo-grid-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	tm := func(args ...string) string {
		t.Helper()
		out, err := exec.Command("tmux", args...).CombinedOutput()
		if err != nil {
			t.Fatal(err, string(out))
		}
		return strings.TrimSpace(string(out))
	}
	id := tm("-f", "/dev/null", "new-session", "-d", "-s", "grid", "-x", "20", "-y", "8", "-P", "-F", "#{pane_id}", `printf '12345678901234567890xyz'; stty raw -echo; cat`)
	defer tm("kill-server")
	for i := 0; i < 100 && !strings.Contains(tm("capture-pane", "-p", "-t", id), "xyz"); i++ {
		time.Sleep(10 * time.Millisecond)
	}
	before, meta, err := captureTmuxPane(id, -200, 0)
	if err != nil || meta.cursor == nil || !meta.cursor.Visible || meta.cursor.X != 3 || meta.cursor.Y != 1 || meta.cursor.Rows != 8 || !strings.Contains(before, "90\nxyz") {
		t.Fatalf("grid %q, cursor %+v, %v", before, meta.cursor, err)
	}
	tm("send-keys", "-H", "-t", id, "1b", "5b", "32", "44", "1b", "5b", "3f", "32", "35", "6c")
	for i := 0; i < 100; i++ {
		content, m, err := captureTmuxPane(id, -200, 0)
		if err == nil && m.cursor != nil && m.cursor.X == 1 && !m.cursor.Visible && content == before {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("cursor-only updates lost")
}

func TestTmuxGridPaste(t *testing.T) {
	if _, err := exec.LookPath("tmux"); err != nil {
		t.Skip("tmux required")
	}
	root, err := os.MkdirTemp("/tmp", "solo-paste-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	t.Setenv("TMUX_TMPDIR", root)
	t.Setenv("TMUX", "")
	out, err := exec.Command("tmux", "-f", "/dev/null", "new-session", "-s", "paste", "-d", "-P", "-F", "#{pane_id} #{pane_pid}", `stty raw -echo; printf '\033[?2004h'; cat >`+root+"/keys").CombinedOutput()
	if err != nil {
		t.Fatal(err, string(out))
	}
	defer exec.Command("tmux", "kill-server").Run()
	req := protocol.TmuxSendInputRequest{Mode: "paste", SessionName: "paste", Keys: "第一行\nsecond", SendEnter: true, ExpectedProgram: "wrong"}
	if _, err = fmt.Sscan(string(out), &req.PaneID, &req.PanePID); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		if _, err = os.Stat(root + "/keys"); err == nil {
			break
		}
		time.Sleep(time.Millisecond * 10)
	}
	if sendPaneInput(&req) == nil {
		t.Fatal("stale program accepted")
	}
	req.ExpectedProgram = getTmuxPaneMetadata(req.PaneID).cursor.Program
	if err = sendPaneInput(&req); err != nil {
		t.Fatal(err)
	}
	want := "\x1b[200~" + req.Keys + "\x1b[201~\r"
	var got []byte
	for i := 0; i < 100; i++ {
		got, _ = os.ReadFile(root + "/keys")
		if string(got) == want {
			return
		}
		time.Sleep(time.Millisecond * 10)
	}
	t.Fatalf("got %q, want %q", got, want)
}
