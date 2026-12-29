//go:build darwin || linux

package automation

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStandbySpoolIsAuthenticatedAndFailClosed(t *testing.T) {
	root := t.TempDir()
	s := StandbySpool{Dir: root, Cluster: "pair", ID: "idea:job", Secret: strings.Repeat("ab", 32)}
	seen := false
	poll := func(_ []byte) ([]byte, error) { seen = true; return []byte("one"), nil }
	if s.Update(poll) == nil || seen {
		t.Fatal("missing volume accepted")
	}
	if err := os.WriteFile(filepath.Join(root, ".solo-standby"), []byte("pair\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.Update(poll); err != nil || !seen {
		t.Fatal(err)
	}
	seen = false
	bad := s
	bad.Secret = strings.Repeat("cd", 32)
	if bad.Update(poll) == nil || seen {
		t.Fatal("unsigned or forged request accepted")
	}
	denied := errors.New("denied")
	err := s.Update(func(b []byte) ([]byte, error) {
		if string(b) != "one" {
			t.Fatal("unexpected contents")
		}
		if s.Update(poll) == nil {
			t.Fatal("concurrent edit acquired transaction")
		}
		return []byte("two"), denied
	})
	if !errors.Is(err, denied) {
		t.Fatal(err)
	}
	if err := s.Update(func(b []byte) ([]byte, error) {
		if string(b) != "one" {
			t.Fatal("failed edit committed")
		}
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestStandbyLockScopesOneBinding(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, ".solo-standby"), []byte("pair"), 0600); err != nil {
		t.Fatal(err)
	}
	a := StandbySpool{Dir: dir, Cluster: "pair", ID: "idea:a", Secret: strings.Repeat("ab", 32)}
	b := a
	b.ID = "idea:b"
	if err := a.Update(func(_ []byte) ([]byte, error) {
		if err := b.Update(func(_ []byte) ([]byte, error) { return []byte("two"), nil }); err != nil {
			t.Fatal("one task locked the entire volume", err)
		}
		return []byte("one"), nil
	}); err != nil {
		t.Fatal(err)
	}
}
