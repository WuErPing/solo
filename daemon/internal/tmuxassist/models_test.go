package tmuxassist

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/WuErPing/solo/daemon/internal/config"
)

func TestLocalModelAndExplicitPiBackup(t *testing.T) {
	type request struct {
		Model  string
		Effort string `json:"reasoning_effort"`
	}
	calls := make(chan request, 3)
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body request
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || r.Header.Get("Authorization") != "" {
			t.Error("bad local request")
		}
		calls <- body
		http.Error(w, "unavailable", http.StatusServiceUnavailable)
	}))
	defer api.Close()
	dir := t.TempDir()
	t.Setenv("PI_PATH", filepath.Join(dir, "pi"))
	t.Setenv("PI_TEST_LOG", filepath.Join(dir, "called"))
	script := `#!/bin/sh
set -eu
case "$*" in
  *--no-tools*--no-extensions*--no-mcp*--provider*kimi-coding*--model*k3.2-flash*) ;;
  *) exit 5;;
esac
case "$*" in *sample-goal*) exit 4;; esac
cat >"$PI_TEST_LOG"
echo '{"actions":[{"kind":"answer","value":"ok"}]}'
`
	if err := os.WriteFile(os.Getenv("PI_PATH"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	term := &fakeTerminal{frame: Frame{Program: "bash", Screen: "$ ", Identity: "test"}}
	s, err := New(t.Context(), &memory{}, term, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	cfg := &config.TmuxAssistantConfig{LocalURL: api.URL + "/v1", LocalModel: "qwen", ReasoningEffort: "high", PiBackupProvider: "kimi-coding", PiBackupModel: "k3.2-flash"}
	s.SetProviders(nil, cfg)
	models := s.Handle(Request{Op: "models"}).Models
	if len(models) != 2 || models[0].Role != "local" || models[1].Role != "backup" {
		t.Fatalf("models %+v", models)
	}
	req := Request{Op: "start", Mode: "auto", Target: source, Model: models[0].ID, Message: "sample-goal"}
	s.Handle(req)
	waitState(t, s, "model_unavailable")
	if got := <-calls; got.Model != "qwen" || got.Effort != "high" {
		t.Fatal(got)
	}
	if _, err := os.Stat(os.Getenv("PI_TEST_LOG")); !os.IsNotExist(err) {
		t.Fatal("sent to backup without consent")
	}
	req.Model = models[1].ID
	s.Handle(req)
	if j := waitState(t, s, "answer"); j.Detail != "ok" || j.Model != models[1].Label {
		t.Fatal(j)
	}
	data, err := os.ReadFile(os.Getenv("PI_TEST_LOG"))
	var payload map[string]any
	if err != nil || json.Unmarshal(data, &payload) != nil || payload["goal"] != "sample-goal" || len(term.sent) != 0 {
		t.Fatal("invalid pi execution")
	}
	for _, host := range []string{"remote.example", "127.0.0.1@remote.example", "localhost.evil", "0.0.0.0"} {
		cfg.LocalURL = fmt.Sprintf("http://%s/v1", host)
		s.SetProviders(nil, cfg)
		for _, m := range s.Handle(Request{Op: "models"}).Models {
			if m.Role == "local" {
				t.Fatal("remote host admitted", host)
			}
		}
	}
}
