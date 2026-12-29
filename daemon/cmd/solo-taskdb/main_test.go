//go:build darwin || linux

package main

import (
	"bytes"
	"path/filepath"
	"strings"
	"testing"

	"github.com/WuErPing/solo/daemon/internal/taskdb"
)

func TestOfflineWorkflow(t *testing.T) {
	home := t.TempDir()
	db, err := taskdb.Open(home)
	if err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(t.TempDir(), "backup.db")
	for _, args := range [][]string{
		nil, {"unknown"}, {"check"}, {"check", "--home", home, "extra"},
		{"check", "--home", home, "--apply"}, {"backup", "--home", home},
		{"restore", "--home", home, "--file", file},
	} {
		if err = run(args, &bytes.Buffer{}); err == nil {
			t.Fatal("accepted unsafe invocation", args)
		}
	}
	for _, test := range []struct {
		args   []string
		expect string
	}{
		{[]string{"check", "--home", home}, "ok"},
		{[]string{"backup", "--home", home, "--file", file}, file},
		{[]string{"cleanup", "--home", home}, "preview"},
		{[]string{"cleanup", "--home", home, "--apply"}, "removed"},
		{[]string{"restore", "--home", home, "--file", file, "--apply"}, "before-restore-"},
		{[]string{"restore", "--home", t.TempDir(), "--file", file, "--apply"}, "paused"},
	} {
		var out bytes.Buffer
		if err = run(test.args, &out); err != nil || !strings.Contains(out.String(), test.expect) {
			t.Fatalf("%v: %q %v", test.args, out.String(), err)
		}
	}
}
