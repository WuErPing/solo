//go:build unix

package localcli

import (
	"os/exec"
	"syscall"
)

func isolate(cmd *exec.Cmd) {
	// A deadline can fire while a wrapper is starting the CLI. Stop
	// the whole isolated group, even before a daemon handle is available.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
}
