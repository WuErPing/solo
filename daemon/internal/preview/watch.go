package preview

import (
	"context"
	"os"
	"path/filepath"
	"time"

	"github.com/fsnotify/fsnotify"
)

// Watch only the dependencies actually read by this snapshot. Watching their
// directories also catches editors that replace a file using an atomic rename.
// One invalidation ends the subscription. The next render discovers a fresh
// set of dependencies. Unwatchable filesystems use the client's slow fallback.
func (r Result) Watch(ctx context.Context) <-chan struct{} {
	if len(r.files) == 0 || len(r.Warnings) > 0 {
		return nil
	}
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return nil
	}
	dirs := make(map[string]bool)
	files := make(map[string]bool)
	for rel := range r.files {
		name := filepath.Join(r.root, rel)
		files[name] = true
		dir := filepath.Dir(name)
		if !dirs[dir] {
			if err = w.Add(dir); err != nil {
				w.Close()
				return nil
			}
			dirs[dir] = true
		}
	}
	changed := make(chan struct{})
	go func() {
		defer close(changed)
		defer w.Close()
		// Close the gap between reading a dependency and installing its watch.
		if !r.current() {
			return
		}
		lease := time.NewTimer(15 * time.Minute)
		defer lease.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-lease.C:
				return
			case <-w.Errors:
				return
			case ev, ok := <-w.Events:
				if !ok || files[ev.Name] || dirs[ev.Name] {
					return
				}
			}
		}
	}()
	return changed
}

func (r Result) current() bool {
	root, err := os.OpenRoot(r.root)
	if err != nil {
		return false
	}
	defer root.Close()
	return sameFiles(root, r.files)
}
