package automation

import (
	"strings"
	"testing"
	"time"
)

func TestAgentLoadSharesCapacityAndReleases(t *testing.T) {
	p := new(Projects)
	p.Configure(Policy{MaxWorkers: 2, Providers: map[string]int{"pi": 1}}, nil)
	dir := t.TempDir()
	other := t.TempDir()
	p.SetAgentLoad([]AgentLoad{{"pi", dir}})
	score, _ := p.Score(Route{Provider: "pi"}, 1)
	if _, ok := p.Admit("idea:a", other, []string{"pi"}, 0); ok || !strings.Contains(p.Reason("idea:a", nil), "pi") {
		t.Fatal("provider contention not reported")
	}
	if _, ok := p.Admit("idea:b", dir, []string{"kimi"}, 0); ok || !strings.Contains(p.Reason("idea:b", nil), "project") {
		t.Fatal("project not reserved")
	}
	release, ok := p.Admit("idea:c", other, []string{"kimi"}, 0)
	if !ok {
		t.Fatal("unrelated work blocked")
	}
	if _, ok := p.Admit("idea:d", t.TempDir(), []string{"codex"}, 0); ok {
		t.Fatal("host overcommitted")
	}
	release()
	p.SetAgentLoad(nil)
	higher, _ := p.Score(Route{Provider: "pi"}, 1)
	if higher <= score {
		t.Fatal("score not restored")
	}
	release, ok = p.Admit("idea:a", other, []string{"pi"}, 0)
	if !ok {
		t.Fatal("agent release did not unblock")
	}
	release()
	p.SetAgentLoad([]AgentLoad{{"pi", dir}})
	p.load.until = time.Now().Add(-time.Minute)
	if release, ok := p.Admit("idea:b", dir, []string{"pi"}, 0); !ok {
		t.Fatal("expired sample blocked admission")
	} else {
		release()
	}
}
