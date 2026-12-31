package tmuxassist

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/daemon/internal/config"
)

var codex = Target{PaneID: "%2", PanePID: 23, SessionName: "private-project"}

type panes struct{ *fakeTerminal }

func (p panes) List(context.Context) []Candidate {
	return []Candidate{{Target: source, Pane: source.PaneID, Program: "bash"}, {Target: codex, Pane: codex.PaneID, Window: 1, Program: "codex"}}
}
func (p panes) Read(ctx context.Context, t Target, n int) (Frame, error) {
	if t == codex {
		return Frame{Target: t, Program: "node", Agent: "codex", Identity: "agent-1", Screen: "›"}, nil
	}
	return p.fakeTerminal.Read(ctx, t, n)
}

func review(t *testing.T, s *Service, j Job, op, msg string) Job {
	t.Helper()
	r := s.Handle(Request{Op: op, RunID: j.ID, Revision: j.Revision, Message: msg, Target: source})
	if r.Error != "" {
		t.Fatal(r.Error)
	}
	return r.Job
}

func TestModelHandoffAfterRestart(t *testing.T) {
	requests := make(chan string, 3)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		requests <- string(body)
		plan := `{"actions":[{"kind":"run_command","value":"go test ./..."},{"kind":"send_text","value":"请修复失败的用例","pane":"%2","onFailure":true,"includeOutput":true}]}`
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, plan)
	}))
	defer api.Close()
	db := &memory{}
	term := panes{&fakeTerminal{frame: Frame{Identity: "shell-1", Program: "bash", Screen: "API_KEY=never-upload\nreadme\n$"}}}
	s, err := New(t.Context(), db, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.SetProviders([]config.LLMProviderConfig{{ID: "local", APIKey: "key", BaseURL: api.URL, Models: []config.LLMModelConfig{{ID: "test-model"}}}}, nil)
	models := s.Handle(Request{Op: "models"}).Models
	if len(models) != 1 {
		t.Fatal(models)
	}
	req := Request{Op: "start", Mode: "auto", Target: source, Model: models[0].ID, Message: "测试失败时把报错发给 Codex"}
	if reply := s.Handle(req); reply.Error != "" {
		t.Fatal(reply)
	}
	j := waitState(t, s, "review")
	if len(term.sent) > 0 {
		t.Fatal("model auto-executed")
	}
	body := <-requests
	if strings.Contains(body, "never-upload") || strings.Contains(body, codex.SessionName) || !strings.Contains(body, "codex") || !strings.Contains(body, "readme") {
		t.Fatal("unexpected provider context", body)
	}
	j = review(t, s, j, "confirm", "")
	if j.Status != "confirm" {
		t.Fatal(j)
	}
	j = review(t, s, j, "edit", "go test ./pkg/...")
	if j.Status != "review" {
		t.Fatal(j)
	}
	stale := s.Handle(Request{Op: "confirm", Target: source, RunID: j.ID, Revision: j.Revision - 1})
	if stale.Error == "" {
		t.Fatal("accepted stale approval")
	}
	j = review(t, s, j, "confirm", "")
	review(t, s, j, "confirm", "")
	waitState(t, s, "waiting")
	s.Close()
	var saved map[string]record
	if err = json.Unmarshal(db.data, &saved); err != nil {
		t.Fatal(err)
	}
	marker := saved[source.PaneID].Marker
	if len(term.sent) != 1 || !strings.Contains(term.sent[0], "go test ./pkg/...") || strings.Contains(term.sent[0], marker) {
		t.Fatal(term.sent)
	}
	term.frame.Screen = "older private lines\nBEGIN_" + strings.TrimPrefix(marker, "SOLO_") + "\nTestFailed\nTOKEN=never-forward\n" + marker + ":1\n$"
	resumed, err := New(t.Context(), db, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer resumed.Close()
	j = waitState(t, resumed, "review")
	if j.Index != 1 || *j.Destination != codex || len(term.sent) != 1 || strings.Contains(string(db.data), "never-forward") || strings.Contains(string(db.data), "older private") || !strings.Contains(j.Actions[1].Value, "TestFailed") {
		t.Fatal(j)
	}
	j = review(t, resumed, j, "confirm", "")
	if j.Status != "confirm" {
		t.Fatal(j)
	}
	review(t, resumed, j, "confirm", "")
	waitState(t, resumed, "delivered")
	if len(term.sent) != 2 || !strings.Contains(term.sent[1], "TestFailed") || len(requests) > 0 {
		t.Fatal(term.sent)
	}
}

func TestFailClosed(t *testing.T) {
	for _, screen := range []string{"$ echo hello; #", "$ echo #", "$ echo $", "$ still typing", "$ sudo\nPassword:", "bash-5.2$ make >"} {
		if len(localPlan("pwd", Frame{Screen: screen, Program: "bash"})) > 0 {
			t.Fatal(screen)
		}
	}
	for _, v := range []string{"go\nnext", "rm\x1b[2K", "API_KEY=unsafe", "验证码 123456", "sk-test1234567890", "a\u202eb"} {
		if safeLine(v) {
			t.Fatal(v)
		}
	}
	for _, a := range [][]Action{
		{{Kind: "send_key", Value: "C-r"}}, {{Kind: "run_command", Value: "ls\nexit"}},
		{{Kind: "switch_window", Pane: "%404"}}, {{Kind: "wait", Value: "ok", IncludeOutput: true}},
		{{Kind: "send_text", Value: "go"}, {Kind: "wait", Pane: "%2", Value: "ok"}},
		{{Kind: "answer", Value: "foo"}, {Kind: "run_command", Value: "pwd"}},
		{{Kind: "arbitrary", Value: "foo"}},
	} {
		if validate(a, 8, map[string]Target{codex.PaneID: codex}) == nil {
			t.Fatal(a)
		}
	}
	if _, output, ok := receipt("unrelated\nSOLO_abc:1\n$", "SOLO_abc"); !ok || output != "" {
		t.Fatal(output)
	}
	if _, _, ok := receipt("SOLO_abc:256", "SOLO_abc"); ok {
		t.Fatal("invalid code")
	}
	if _, err := New(t.Context(), &memory{data: []byte(`{"%1":{"Job":{"Status":"waiting"}}}`)}, &fakeTerminal{}, nil); err == nil {
		t.Fatal("corrupt checkpoint")
	}
}
func TestLocalContextAndPermissions(t *testing.T) {
	cases := []struct {
		msg, kind, value string
		f                Frame
	}{
		{"继续", "answer", "", Frame{Agent: "codex", Screen: "Working…"}},
		{"继续", "clarify", "", Frame{Agent: "codex", Screen: "Allow this?\n1. Yes\n2. No"}},
		{"允许一次", "select_option", "1", Frame{Agent: "codex", Screen: "1. Allow once\n2. Always allow"}},
		{"拒绝", "select_option", "2", Frame{Agent: "codex", Screen: "1. Allow once\n2. No"}},
		{"停止", "send_key", "Escape", Frame{Agent: "codex"}},
		{"继续", "send_key", "PageDown", Frame{Agent: "pi", Paging: true}},
	}
	for _, c := range cases {
		a := localPlan(c.msg, c.f)
		if len(a) != 1 || a[0].Kind != c.kind || c.value != "" && a[0].Value != c.value {
			t.Fatal(c, a)
		}
		if c.kind == "select_option" && (!risky(a[0]) || autoAllowed(a[0], c.f)) {
			t.Fatal(a)
		}
	}
}

func TestLocalSwitchRequiresUniqueDestinationAndConfirmation(t *testing.T) {
	term := panes{&fakeTerminal{frame: Frame{Identity: "shell-1", Program: "bash", Screen: "$"}}}
	s, err := New(t.Context(), &memory{}, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(Request{Op: "start", Mode: "auto", Target: source, Message: "切到 Codex"})
	j := waitState(t, s, "review")
	if *j.Destination != codex || j.Actions[0].Kind != "switch_pane" {
		t.Fatal(j)
	}
	term.Lock()
	term.frame.Screen = "$ edited"
	term.Unlock()
	review(t, s, j, "confirm", "")
	waitState(t, s, "failed")
	if len(term.sent) != 0 {
		t.Fatal("acted on stale source")
	}
	candidates := append(term.List(t.Context()), Candidate{Pane: "%3", Program: "codex"})
	if selectPane("codex", candidates).Kind != "clarify" || selectPane("%3", candidates).Pane != "%3" {
		t.Fatal("ambiguous destination")
	}
}

type slowRead struct {
	*fakeTerminal
	entered chan struct{}
	reads   int
}

func (f *slowRead) Read(ctx context.Context, t Target, lines int) (Frame, error) {
	f.reads++
	if f.reads == 3 {
		close(f.entered)
		select {
		case <-ctx.Done():
			return Frame{}, ctx.Err()
		case <-time.After(1200 * time.Millisecond):
		}
	}
	return f.fakeTerminal.Read(ctx, t, lines)
}

func TestTakeoverStopsSlowFinalRead(t *testing.T) {
	term := &slowRead{fakeTerminal: &fakeTerminal{frame: Frame{Identity: "shell", Program: "bash", Screen: "$"}}, entered: make(chan struct{})}
	s, err := New(t.Context(), &memory{}, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(Request{Op: "start", Mode: "auto", Target: source, Message: "pwd"})
	select {
	case <-term.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("final check did not start")
	}
	s.TakeOver(source.PaneID)
	waitState(t, s, "cancelled")
	s.Close()
	if len(term.sent) > 0 {
		t.Fatal("write occurred after manual takeover")
	}
}

func TestRejectAmbiguousWaitPlans(t *testing.T) {
	for _, previous := range []Action{{Kind: "send_text", Value: "summarize", IncludeOutput: true}, {Kind: "send_text", Value: "Report DONE"}, {Kind: "run_command", Value: "ls"}} {
		a := []Action{previous, {Kind: "wait", Value: "DONE"}}
		if previous.IncludeOutput {
			a = append([]Action{{Kind: "run_command", Value: "ls"}}, a...)
		}
		if validate(a, 8, nil) == nil {
			t.Fatal("unsafe wait", a)
		}
	}
}

func TestOnlyOneWriterPerDestination(t *testing.T) {
	term := panes{&fakeTerminal{frame: Frame{Identity: "shell", Program: "bash", Screen: "$"}}}
	s, err := New(t.Context(), &memory{}, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(Request{Op: "start", Mode: "auto", Target: source, Message: "切到 Codex"})
	j := waitState(t, s, "review")
	s.mu.Lock()
	s.jobs[codex.PaneID] = record{Source: codex, Job: Job{ID: "another", Status: "waiting", Destination: &codex}}
	s.mu.Unlock()
	review(t, s, j, "confirm", "")
	waitState(t, s, "failed")
	if len(term.sent) > 0 {
		t.Fatal("interrupted a different job on the destination")
	}
}

func TestPromptApprovalSubmitsOnce(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		plan := `{"actions":[{"kind":"send_text","value":"检查部署配置","pane":"%1"},{"kind":"send_key","value":"Enter"}]}`
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, plan)
	}))
	defer api.Close()
	term := &fakeTerminal{frame: Frame{Program: "node", Agent: "codex", Identity: "one", Screen: "Idle"}}
	s, err := New(t.Context(), &memory{}, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.SetProviders([]config.LLMProviderConfig{{ID: "test", BaseURL: api.URL, APIKey: "test", Models: []config.LLMModelConfig{{ID: "test"}}}}, nil)
	model := s.Handle(Request{Op: "models"}).Models[0]
	req := Request{Op: "start", Mode: "auto", Message: "检查环境", Model: model.ID, Target: source, MaxSteps: 1}
	if r := s.Handle(req); r.Error != "" {
		t.Fatal(r.Error)
	}
	j := waitState(t, s, "confirm")
	if len(term.sent) != 0 || len(j.Actions) != 1 || j.Actions[0].Kind != "send_text" || !strings.Contains(j.Detail, "may") {
		t.Fatal("expected one explicit warned review", j)
	}
	review(t, s, j, "confirm", "")
	waitState(t, s, "delivered")
	if r := s.Handle(Request{Op: "confirm", Target: source, RunID: j.ID, Revision: j.Revision}); r.Error == "" {
		t.Fatal("replayed an old approval")
	}
	if len(term.sent) != 1 || term.sent[0] != "检查部署配置" {
		t.Fatal(term.sent)
	}
}

func TestEditAgentMessageReassessesWarning(t *testing.T) {
	term := &fakeTerminal{frame: Frame{Program: "codex", Agent: "codex", Identity: "one", Screen: "Idle"}}
	s, err := New(t.Context(), &memory{}, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Handle(Request{Op: "start", Mode: "assist", Target: source, Message: "continue"})
	j := waitState(t, s, "review")
	edited := review(t, s, j, "edit", "请确认部署范围")
	if edited.Status != "confirm" || len(term.sent) > 0 {
		t.Fatal("warn before sending the edited prompt", edited)
	}
	revised := review(t, s, edited, "edit", "summarize the platform changes")
	if revised.Status != "review" || len(term.sent) > 0 {
		t.Fatal("unexpected warning", revised)
	}
	review(t, s, revised, "confirm", "")
	waitState(t, s, "delivered")
	if len(term.sent) != 1 || term.sent[0] != "summarize the platform changes" {
		t.Fatal(term.sent)
	}
}

func TestFoldSubmitKeysOnlyForTheSameMessage(t *testing.T) {
	for _, tc := range []struct {
		name  string
		first Action
		next  Action
		want  int
	}{
		{"current", Action{Kind: "send_text", Pane: "%1"}, Action{Kind: "send_key", Value: "Enter"}, 1},
		{"explicit", Action{Kind: "send_text"}, Action{Kind: "send_key", Pane: "%1", Value: "Enter"}, 1},
		{"other", Action{Kind: "send_text", Pane: "%2"}, Action{Kind: "send_key", Pane: "%2", Value: "Enter"}, 1},
		{"different pane", Action{Kind: "send_text", Pane: "%2"}, Action{Kind: "send_key", Value: "Enter"}, 2},
		{"permission", Action{Kind: "select_option"}, Action{Kind: "send_key", Value: "Enter"}, 2},
		{"other key", Action{Kind: "send_text"}, Action{Kind: "send_key", Value: "Tab"}, 2},
		{"invalid field", Action{Kind: "send_text"}, Action{Kind: "send_key", Value: "Enter", OnFailure: true}, 2},
	} {
		got := foldSubmitKeys([]Action{tc.first, tc.next}, source.PaneID)
		if len(got) != tc.want || got[0] != tc.first || tc.want == 2 && got[1] != tc.next {
			t.Errorf("%s: %v", tc.name, got)
		}
	}
}

func TestPromptStampAcrossContextSizes(t *testing.T) {
	// A short capture can start on blank lines or an indented terminal banner.
	short := Frame{Identity: "server/window/1", Program: "codex", Agent: "codex",
		Screen: "\n\n  Codex\n" + strings.Repeat("line\n", 8) + "› ready"}
	long := short
	long.Screen = "earlier output\n" + short.Screen
	if stamp(short) != stamp(long) {
		t.Fatal("identical prompt should survive a longer verification capture")
	}
	long.Screen = strings.Replace(long.Screen, "Codex", "Changed", 1)
	if stamp(short) == stamp(long) {
		t.Fatal("changed prompt must invalidate approval")
	}
}

func TestPageIfIdleProtectsHandoffsUntilReviewExpires(t *testing.T) {
	r := record{Source: source, Job: Job{Status: "review", Destination: &codex}, Updated: time.Now().Unix()}
	s := &Service{jobs: map[string]record{source.PaneID: r}}
	calls := 0
	page := func() error { calls++; return nil }
	if err := s.PageIfIdle(codex.PaneID, page); err == nil || calls != 0 {
		t.Fatal("paged the destination of an active review")
	}
	if err := s.PageIfIdle("%999", page); err != nil || calls != 1 {
		t.Fatal("blocked an unrelated pane")
	}
	r.Updated -= 301
	s.jobs[source.PaneID] = r
	if err := s.PageIfIdle(codex.PaneID, page); err != nil || calls != 2 {
		t.Fatal("expired review still blocks paging")
	}
}
