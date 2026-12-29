package agentdiscovery

import (
	"bytes"
	"context"
	"encoding/binary"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

func scanHost(ctx context.Context) ([]Process, error) {
	uid := os.Geteuid()
	list, err := unix.SysctlKinfoProcSlice("kern.proc.uid", uid)
	if err != nil {
		return nil, err
	}
	s := newSnapshot()
	s.partial = len(list) > maxTable
	for _, row := range list[:min(len(list), maxTable)] {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		p := row.Proc
		if int(row.Eproc.Ucred.Uid) != uid || p.P_pid <= 0 || p.P_stat == 5 {
			continue
		}
		pid := int(p.P_pid)
		s.tree[pid] = int(row.Eproc.Ppid)
		if !s.possible(unix.ByteSliceToString(p.P_comm[:])) {
			continue
		}
		b, err := unix.SysctlRaw("kern.procargs2", pid)
		if err != nil {
			continue
		}
		exe, args := darwinArgs(b)
		clear(b)
		state := map[int8]string{1: "I", 2: "R", 3: "S", 4: "T"}[p.P_stat]
		s.add(Process{PID: pid, Foreground: foreground(int(row.Eproc.Pgid), int(row.Eproc.Tpgid)), StartedAt: time.Unix(p.P_starttime.Unix()).UTC(), State: state}, exe, args)
	}
	if len(s.items) != 0 {
		s.enrich(ctx, uid)
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	for pid, p := range s.items {
		row, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
		if err != nil || int(row.Eproc.Ucred.Uid) != uid || !p.StartedAt.Equal(time.Unix(row.Proc.P_starttime.Unix())) {
			delete(s.items, pid)
		}
	}
	return s.results()
}

// KERN_PROCARGS2 returns an argc, the image path, padding and NUL-separated
// arguments. Stop at argc. Never split or retain the following environment.
func darwinArgs(b []byte) (string, []string) {
	if len(b) < 6 {
		return "", nil
	}
	n := int(binary.NativeEndian.Uint32(b))
	if n < 1 {
		return "", nil
	}
	exe, b, ok := bytes.Cut(b[4:min(len(b), maxArgBytes)], []byte{0})
	if !ok {
		return "", nil
	}
	b = bytes.TrimLeft(b, "\x00")
	var args []string
	for range min(n, maxArgs) {
		arg, rest, ok := bytes.Cut(b, []byte{0})
		if !ok {
			break
		}
		args = append(args, string(arg))
		b = rest
	}
	return string(exe), args
}

func (s *snapshot) enrich(ctx context.Context, uid int) {
	var ids []string
	for pid := range s.items {
		ids = append(ids, strconv.Itoa(pid))
	}
	selected := strings.Join(ids, ",")
	data := metadata(ctx, 64<<10, "/bin/ps", "-p", selected, "-o", "uid=,pid=,time=")
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 3 || fields[0] != strconv.Itoa(uid) {
			continue
		}
		pid, _ := strconv.Atoi(fields[1])
		if c := s.items[pid]; c != nil {
			c.CPUTime = cpuTime(fields[2])
		}
	}
	// Scope lsof to the selected UID and PIDs. Request cwd and a bounded
	// set of descriptor names, never log contents or terminal input.
	data = metadata(ctx, 2<<20, "/usr/sbin/lsof", "-nP", "-a", "-p", selected, "-u", strconv.Itoa(uid), "-d", "cwd,0-127", "-F0pufan")
	s.files(uid, data)
}

func cpuTime(s string) time.Duration {
	var d time.Duration
	if days, clock, ok := strings.Cut(s, "-"); ok {
		n, _ := strconv.Atoi(days)
		d = time.Duration(n) * 24 * time.Hour
		s = clock
	}
	pieces := strings.Split(s, ":")
	if len(pieces) < 2 || len(pieces) > 3 {
		return 0
	}
	units := []string{"h", "m", "s"}
	for i, v := range pieces {
		part, err := time.ParseDuration(v + units[3-len(pieces)+i])
		if err != nil {
			return 0
		}
		d += part
	}
	return d
}

func (s *snapshot) files(uid int, data []byte) {
	var c *candidate
	var pid int
	fd := ""
	writable := false
	for _, token := range bytes.Split(data, []byte{0}) {
		token = bytes.TrimPrefix(token, []byte{'\n'})
		if len(token) < 2 {
			continue
		}
		value := string(token[1:])
		switch token[0] {
		case 'p':
			pid, _ = strconv.Atoi(value)
			c, fd = nil, ""
		case 'u':
			if value == strconv.Itoa(uid) {
				c = s.items[pid]
			}
		case 'f':
			fd = value
			writable = false
		case 'a':
			writable = value == "w" || value == "u"
		case 'n':
			if c == nil {
				continue
			}
			if fd == "cwd" {
				c.Cwd = validDir(value)
			} else if writable {
				c.observeFile(value)
			}
		}
	}
}

type limitedOutput struct {
	data bytes.Buffer
	max  int
}

func (b *limitedOutput) Write(data []byte) (int, error) {
	if len(data) > b.max-b.data.Len() {
		return 0, os.ErrInvalid
	}
	return b.data.Write(data)
}

func metadata(ctx context.Context, limit int, path string, args ...string) []byte {
	ctx, cancel := context.WithTimeout(ctx, 750*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(ctx, path, args...)
	cmd.Env = []string{"LC_ALL=C", "PATH=/usr/bin:/bin"}
	cmd.Dir = "/"
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = 100 * time.Millisecond
	b := &limitedOutput{max: limit}
	cmd.Stdout = b
	if err := cmd.Run(); err != nil {
		return nil
	}
	return b.data.Bytes()
}
