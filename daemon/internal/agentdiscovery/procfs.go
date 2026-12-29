//go:build darwin || linux

package agentdiscovery

import (
	"bytes"
	"context"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Keep procfs parsing independent of host state so UID checks and process
// churn can also be tested on a Darwin development host.
func scanProcFS(ctx context.Context, root string, uid int) ([]Process, error) {
	dir, err := os.Open(root)
	if err != nil {
		return nil, err
	}
	defer func() { _ = dir.Close() }()
	names, err := dir.Readdirnames(maxTable + 1)
	if err != nil && err != io.EOF {
		return nil, err
	}
	boot := bootTime(root)
	s := newSnapshot()
	s.partial = len(names) > maxTable
	for _, name := range names {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		pid, err := strconv.Atoi(name)
		if err != nil || pid <= 0 {
			continue
		}
		s.linuxProcess(filepath.Join(root, name), pid, uid, boot)
	}
	return s.results()
}

func bootTime(root string) time.Time {
	f, err := os.Open(filepath.Join(root, "stat"))
	if err != nil {
		return time.Time{}
	}
	defer func() { _ = f.Close() }()
	b, _ := io.ReadAll(io.LimitReader(f, 1<<20))
	for _, line := range strings.Split(string(b), "\n") {
		if raw, ok := strings.CutPrefix(line, "btime "); ok {
			if seconds, err := strconv.ParseInt(raw, 10, 64); err == nil {
				return time.Unix(seconds, 0).UTC()
			}
		}
	}
	return time.Time{}
}

// Hold one proc directory descriptor throughout. A PID reused between reads
// must never let an observation combine data from two different processes.
func (s *snapshot) linuxProcess(path string, pid, uid int, boot time.Time) {
	dir, err := os.OpenRoot(path)
	if err != nil {
		return
	}
	defer func() { _ = dir.Close() }()
	if !owned(dir, uid) {
		return
	}
	p, ok := processStat(procFile(dir, "stat", 8192), boot)
	if !ok || p.PID != pid || p.State == "Z" || p.State == "X" {
		return
	}
	s.tree[pid] = p.ParentPID
	exe, err := dir.Readlink("exe")
	exe = strings.TrimSuffix(exe, " (deleted)")
	if err != nil || !s.possible(filepath.Base(exe)) {
		return
	}
	cmd := procFile(dir, "cmdline", maxArgBytes)
	var args []string
	for len(args) < maxArgs {
		arg, rest, ok := bytes.Cut(cmd, []byte{0})
		if !ok {
			break
		}
		args = append(args, string(arg))
		cmd = rest
	}
	s.add(p, exe, args)
	if c := s.items[pid]; c != nil {
		cwd, _ := dir.Readlink("cwd")
		c.Cwd = validDir(cwd)
		if c.NativeID == "" {
			c.sessionFiles(dir)
		}
	}
	if !owned(dir, uid) {
		delete(s.items, pid)
		delete(s.workers, pid)
		delete(s.tree, pid)
	}
}

func procFile(dir *os.Root, name string, limit int64) []byte {
	f, err := dir.Open(name)
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	b, _ := io.ReadAll(io.LimitReader(f, limit))
	return b
}

func owned(dir *os.Root, uid int) bool {
	for _, line := range strings.Split(string(procFile(dir, "status", 4096)), "\n") {
		if strings.HasPrefix(line, "Uid:") {
			fields := strings.Fields(line)
			return len(fields) >= 3 && fields[2] == strconv.Itoa(uid)
		}
	}
	return false
}

func processStat(data []byte, boot time.Time) (Process, bool) {
	// comm is parenthesized but may itself contain whitespace or ')'.
	pidText, _, _ := strings.Cut(string(data), " ")
	pid, err := strconv.Atoi(pidText)
	end := bytes.LastIndexByte(data, ')')
	if err != nil || end < 0 {
		return Process{}, false
	}
	fields := strings.Fields(string(data[end+1:]))
	if len(fields) < 20 || len(fields[0]) != 1 {
		return Process{}, false
	}
	parent, e1 := strconv.Atoi(fields[1])
	group, _ := strconv.Atoi(fields[2])
	terminal, _ := strconv.Atoi(fields[5])
	user, e2 := strconv.ParseUint(fields[11], 10, 64)
	system, e3 := strconv.ParseUint(fields[12], 10, 64)
	start, e4 := strconv.ParseUint(fields[19], 10, 64)
	if e1 != nil || e2 != nil || e3 != nil || e4 != nil {
		return Process{}, false
	}
	// Linux reports user-space clock ticks (USER_HZ=100 on amd64/arm64).
	const tick = time.Second / 100
	p := Process{PID: pid, Foreground: fields[4] != "0" && foreground(group, terminal), ParentPID: parent, State: fields[0], CPUTime: time.Duration(user+system) * tick}
	if !boot.IsZero() {
		p.StartedAt = boot.Add(time.Duration(start) * tick)
	}
	return p, true
}

func (c *candidate) sessionFiles(dir *os.Root) {
	f, err := dir.Open("fd")
	if err != nil {
		return
	}
	defer func() { _ = f.Close() }()
	names, _ := f.Readdirnames(128)
	for _, name := range names {
		if _, err := strconv.Atoi(name); err != nil {
			continue
		}
		path, err := dir.Readlink("fd/" + name)
		if err != nil || fileID(c.Provider, path) == "" {
			continue
		}
		flags := procFile(dir, "fdinfo/"+name, 1024)
		if !writable(flags) {
			continue
		}
		// A descriptor can be closed and reused even within this process.
		if again, err := dir.Readlink("fd/" + name); err == nil && again == path {
			c.observeFile(path)
		}
	}
}

func writable(info []byte) bool {
	for _, line := range strings.Split(string(info), "\n") {
		if raw, ok := strings.CutPrefix(line, "flags:"); ok {
			flags, err := strconv.ParseUint(strings.TrimSpace(raw), 8, 32)
			return err == nil && (flags&3 == 1 || flags&3 == 2)
		}
	}
	return false
}
