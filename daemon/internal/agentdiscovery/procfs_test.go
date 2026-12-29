//go:build darwin || linux

package agentdiscovery

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestProcFSSeparatesOwnersAndWorkers(t *testing.T) {
	root := t.TempDir()
	write := func(file, data string) {
		if err := os.WriteFile(file, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(filepath.Join(root, "stat"), "btime 1000\n")
	add := func(pid, ppid, uid int, exe, cmd string) {
		dir := filepath.Join(root, fmt.Sprint(pid))
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		write(filepath.Join(dir, "status"), fmt.Sprintf("Uid:\t501\t%d\t501\t501\n", uid))
		write(filepath.Join(dir, "stat"), fmt.Sprintf("%d (untrusted name ) x) S %d 1 2 3 4 5 6 7 8 9 125 25 0 0 0 0 0 0 300\n", pid, ppid))
		write(filepath.Join(dir, "cmdline"), cmd)
		if err := os.Symlink(exe, filepath.Join(dir, "exe")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink("/a project", filepath.Join(dir, "cwd")); err != nil {
			t.Fatal(err)
		}
	}
	add(1, 0, 0, "/sbin/init", "init\x00")
	add(2, 1, 501, "/bin/solo", "solo\x00--idea-worker\x00")
	add(3, 2, 501, "/bin/sh", "sh\x00")
	add(4, 3, 501, "/bin/node", "node\x00/bin/pi\x00--model\x00sonnet\x00")
	add(5, 1, 123, "/bin/kimi", "kimi\x00")
	add(6, 1, 501, "/bin/grep", "grep\x00kimi\x00")
	items, err := scanProcFS(t.Context(), root, 501)
	if err != nil || len(items) != 1 {
		t.Fatal(err, len(items))
	}
	p := items[0]
	if !p.Worker || p.PID != 4 || p.ParentPID != 3 || p.Provider != "pi" || p.Model != "sonnet" || p.Cwd != "/a project" || p.StartedAt.Unix() != 1003 || p.CPUTime != 1500*time.Millisecond || len(p.Ancestors) != 2 {
		t.Fatalf("%+v", p)
	}
}

func TestProcFSFileFlags(t *testing.T) {
	root := t.TempDir()
	for _, part := range []string{"fd", "fdinfo"} {
		if err := os.Mkdir(filepath.Join(root, part), 0700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("/home/me/.kimi/sessions/0123456789abcdef0123456789abcdef/"+session+"/context.jsonl", filepath.Join(root, "fd", "17")); err != nil {
		t.Fatal(err)
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		t.Fatal(err)
	}
	defer dir.Close()
	for _, flags := range []string{"0100000", "0100002"} {
		if err := os.WriteFile(filepath.Join(root, "fdinfo", "17"), []byte("pos:\t0\nflags:\t"+flags+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
		c := candidate{Process: Process{Provider: "kimi"}}
		c.sessionFiles(dir)
		if (c.NativeID == session) != (flags == "0100002") {
			t.Fatal(flags)
		}
	}
}

func TestLinuxForeground(t *testing.T) {
	for _, tc := range []struct {
		tty, front int
		ok         bool
	}{{11, 88, true}, {11, 99, false}, {0, 88, false}} {
		data := fmt.Sprintf("11 (name) S 42 88 11 %d %d 5 6 7 8 9 10 11 12 13 14 15 16 17 18", tc.tty, tc.front)
		p, ok := processStat([]byte(data), time.Time{})
		if !ok || p.Foreground != tc.ok {
			t.Fatal(tc)
		}
	}
}
