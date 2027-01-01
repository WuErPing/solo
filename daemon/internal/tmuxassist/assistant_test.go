package tmuxassist

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"testing/cryptotest"
	"time"

	"github.com/WuErPing/solo/protocol"
)

type memory struct{ data []byte }

func (m *memory) LoadAssistant() ([]byte, error) { return m.data, nil }
func (m *memory) SaveAssistant(b []byte) error   { m.data = b; return nil }

type fakeTerminal struct {
	sync.Mutex
	frame Frame
	sent  []string
}

func (f *fakeTerminal) Read(_ context.Context, t Target, _ int) (Frame, error) {
	f.Lock()
	defer f.Unlock()
	r := f.frame
	r.Target = t
	return r, nil
}
func (f *fakeTerminal) List(context.Context) []Candidate {
	return []Candidate{{Target: source, Pane: source.PaneID, Program: "bash"}}
}
func (f *fakeTerminal) Write(_ context.Context, _ Frame, _ Action, keys string) error {
	f.Lock()
	defer f.Unlock()
	f.sent = append(f.sent, keys)
	return nil
}

var source = Target{PaneID: "%1", PanePID: 12, SessionName: "dev"}

func waitState(t *testing.T, s *Service, status string) protocol.TmuxAssistJob {
	t.Helper()
	var j protocol.TmuxAssistJob
	for i := 0; i < 250; i++ {
		j = s.Handle(protocol.TmuxAssistRequest{Op: "status", Target: source}).Job
		if j.Status == status {
			return j
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("waiting for %s got %+v", status, j)
	return j
}
func TestFreeFormRequestNeedsModelWithoutWriting(t *testing.T) {
	f := &fakeTerminal{frame: Frame{Program: "bash", Screen: "$ ", Identity: "first"}}
	s, err := New(t.Context(), &memory{}, f, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	req := Request{Op: "start", Mode: "auto", Target: source, Message: "Explain what happened here"}
	if reply := s.Handle(req); reply.Error != "" {
		t.Fatal(reply.Error)
	}
	j := waitState(t, s, "needs_model")
	if active(j.Status) || len(f.sent) != 0 || len(j.Actions) != 0 {
		t.Fatal("model setup must not block the next request or send input")
	}
}

func TestReviewAndGuard(t *testing.T) {
	f := &fakeTerminal{frame: Frame{Program: "bash", Screen: "$ ", Identity: "first"}}
	db := &memory{}
	s, err := New(t.Context(), db, f, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(protocol.TmuxAssistRequest{Op: "start", Target: source, Message: "查看当前目录", Mode: "assist"})
	j := waitState(t, s, "review")
	if j.Actions[0].Value != "pwd" || len(f.sent) != 0 {
		t.Fatal(j)
	}
	f.Lock()
	f.frame.Screen = "sudo password:"
	f.Unlock()
	s.Handle(protocol.TmuxAssistRequest{Op: "confirm", Target: source, RunID: j.ID, Revision: j.Revision})
	waitState(t, s, "failed")
	if len(f.sent) != 0 {
		t.Fatal("sent after prompt changed")
	}
}

func TestCommandReceiptDoesNotTriggerSensitivePrompt(t *testing.T) {
	// Exercise a repeatable sequence of hex IDs, including ones containing "2fa".
	cryptotest.SetGlobalRandom(t, 1)
	for range 1024 {
		var r record
		keys := r.prepareInput(Frame{}, Action{Kind: "run_command", Value: "pwd"})
		for _, screen := range []string{keys, r.Marker + ":0\n$"} {
			if (Frame{Screen: screen}).protected() {
				t.Fatalf("generated a sensitive prompt: %q", screen)
			}
		}
	}
	if !(Frame{Screen: "Enter 2FA:"}).protected() {
		t.Fatal("missed a real authentication prompt")
	}
}

func TestNeverReplay(t *testing.T) {
	f := &fakeTerminal{frame: Frame{Program: "bash", Screen: "$ ", Identity: "first"}}
	db := &memory{}
	s, err := New(t.Context(), db, f, nil)
	if err != nil {
		t.Fatal(err)
	}
	s.Handle(protocol.TmuxAssistRequest{Op: "start", Target: source, Message: "pwd", Mode: "auto"})
	waitState(t, s, "waiting")
	s.Close()
	if len(f.sent) != 1 {
		t.Fatal(f.sent)
	}
	var saved any
	if json.Unmarshal(db.data, &saved) != nil || strings.Contains(string(db.data), "$ ") {
		t.Fatal("bad checkpoint")
	}
	s, err = New(t.Context(), db, f, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	j := waitState(t, s, "waiting")
	s.Handle(protocol.TmuxAssistRequest{Op: "cancel", Target: source, RunID: j.ID})
	waitState(t, s, "cancelled")
	if len(f.sent) != 1 {
		t.Fatal("replayed")
	}
}
