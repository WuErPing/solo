//go:build darwin || linux

package agentdiscovery

import (
	"context"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
)

func TestCollapseOnlyLaunchWrappers(t *testing.T) {
	tree := map[int]int{1: 0, 10: 1, 20: 10, 30: 20, 40: 30, 42: 30, 60: 61, 61: 60}
	items := map[int]*candidate{
		20: {Process: Process{PID: 20, Provider: "codex", Model: "gpt-5"}, wrapper: true},
		30: {Process: Process{PID: 30, Provider: "codex"}},
		40: {Process: Process{PID: 40, Provider: "claude"}},
		42: {Process: Process{PID: 42, Provider: "codex", NativeID: session}},
		60: {Process: Process{PID: 60, Provider: "kimi"}},
	}
	ps := assemble(tree, items)
	if len(ps) != 4 || ps[0].PID != 30 || ps[0].Model != "gpt-5" || ps[0].ParentPID != 20 || !slices.Equal(ps[0].Ancestors, []int{20, 10, 1}) || ps[1].PID != 40 || ps[2].PID != 42 || !slices.Equal(ps[3].Ancestors, []int{61}) {
		t.Fatalf("process list %+v", ps)
	}
}

func TestCanceled(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := Scan(ctx); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestMain(m *testing.M) {
	if os.Getenv("SOLO_DISCOVERY_FIXTURE") == "1" {
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

func TestScanOwnedCLI(t *testing.T) {
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "codex")
	data, err := os.ReadFile(exe)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0700); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(path, "--model", "gpt-5", "resume", session)
	cmd.Dir = dir
	cmd.Env = []string{"SOLO_DISCOVERY_FIXTURE=1"}
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = input.Close(); _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	found, err := Scan(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range found {
		if p.PID != cmd.Process.Pid {
			continue
		}
		cwd, _ := filepath.EvalSymlinks(dir)
		if p.Cwd != cwd || p.Provider != "codex" || p.Model != "gpt-5" || p.NativeID != session || p.StartedAt.IsZero() || p.ParentPID != os.Getpid() || len(p.Ancestors) == 0 || p.Ancestors[0] != os.Getpid() {
			t.Fatalf("wrong fixture metadata %+v", p)
		}
		return
	}
	t.Fatal("missing test process")
}

func TestPartialScanIsNotProofOfExit(t *testing.T) {
	s := newSnapshot()
	for i := 1; i <= maxMatches+1; i++ {
		s.add(Process{PID: i}, "/bin/kimi", []string{"kimi"})
	}
	if _, err := s.results(); err == nil {
		t.Fatal("silent truncation")
	}
}

func TestOnlyForegroundProcessGroupCanUseTerminal(t *testing.T) {
	for _, tc := range []struct {
		group, terminal int
		want            bool
	}{{17, 17, true}, {17, 18, false}, {-1, -1, false}, {0, 0, false}} {
		s := newSnapshot()
		s.add(Process{PID: 17, Foreground: foreground(tc.group, tc.terminal)}, "/bin/codex", []string{"codex"})
		if s.items[17].Foreground != tc.want {
			t.Fatal("unsafe terminal association", tc)
		}
	}
}
