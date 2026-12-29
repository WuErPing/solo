package loop

import (
	"context"
	"log/slog"
	"path/filepath"
	"testing"
	"testing/synctest"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/protocol"
)

func TestWaitingLoopRechecksDirectoryAndRetriesAdmission(t *testing.T) {
	root, oldDir, newDir := t.TempDir(), t.TempDir(), t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		path := filepath.Join(root, "loops.json")
		st := NewStore(WithDataPath(path))
		item, err := st.Create(protocol.LoopRunRequest{Cwd: oldDir, Prompt: "wait", Provider: new("pi")}, nil)
		if err != nil {
			t.Fatal(err)
		}
		engine := NewEngine(st, nil, slog.Default())
		engine.Projects = &automation.Projects{}
		unlock, _ := engine.Projects.Try(oldDir)
		defer unlock()
		got := make(chan *protocol.LoopRecord, 1)
		go func() {
			job, release := engine.acquireWorker(t.Context(), item.ID)
			if release != nil {
				defer release()
			}
			got <- job
		}()
		synctest.Wait()
		if _, err := st.Update(item.ID, UpdateInput{Cwd: &newDir}); err != nil {
			t.Fatal(err)
		}
		st.mu.Lock()
		st.dataPath = filepath.Join(path, "broken")
		st.mu.Unlock()
		time.Sleep(3 * time.Second)
		synctest.Wait()
		if r, _ := st.Get(item.ID); r.WorkerID != "" {
			t.Fatal("claim published without durable write")
		}
		st.mu.Lock()
		st.dataPath = path
		st.mu.Unlock()
		time.Sleep(3 * time.Second)
		synctest.Wait()
		select {
		case job := <-got:
			if job == nil || job.Cwd != newDir || job.WorkerID == "" {
				t.Fatal("incorrect claim", job)
			}
		default:
			t.Fatal("loop stuck on old directory or unavailable storage")
		}
	})
}

func TestCancelledAdmissionLeavesQueuedLoopUnclaimed(t *testing.T) {
	st := NewStore()
	item, err := st.Create(protocol.LoopRunRequest{Cwd: t.TempDir(), Prompt: "wait", Provider: new("pi")}, nil)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	engine := NewEngine(st, nil, slog.Default())
	if job, _ := engine.acquireWorker(ctx, item.ID); job != nil {
		t.Fatal("claimed after shutdown")
	}
}
