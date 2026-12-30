package preview

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Monitor retains only one page's dependency metadata per session. A Live
// check that finds no edits shouldn't parse the DOM or bundle modules again.
type Monitor struct {
	mu      sync.Mutex
	last    Request
	files   map[string]os.FileInfo
	expires time.Time
}

func (m *Monitor) unchanged(req Request, root *os.Root) bool {
	if m == nil || req.Revision == "" || req.SourceOnly {
		return false
	}
	m.mu.Lock()
	last, files, expires := m.last, m.files, m.expires
	m.mu.Unlock()
	if last != req || time.Now().After(expires) {
		return false
	}
	return sameFiles(root, files)
}

func sameFiles(root *os.Root, files map[string]os.FileInfo) bool {
	for rel, old := range files {
		info, err := regularFile(root, rel)
		if err != nil || !os.SameFile(info, old) || info.Size() != old.Size() || !info.ModTime().Equal(old.ModTime()) {
			return false
		}
	}
	return len(files) > 0
}

func (m *Monitor) remember(req Request, revision string, files map[string]os.FileInfo) {
	m.mu.Lock()
	defer m.mu.Unlock()
	req.Revision = revision
	m.last, m.files, m.expires = req, files, time.Now().Add(time.Minute)
}

// Reject aliases for private files as well as links escaping the root.
func regularFile(root *os.Root, rel string) (os.FileInfo, error) {
	var info os.FileInfo
	var err error
	dir := ""
	for _, seg := range strings.Split(rel, string(filepath.Separator)) {
		dir = filepath.Join(dir, seg)
		info, err = root.Lstat(dir)
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return nil, errors.New("file unavailable")
		}
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	return info, nil
}
