//go:build unix

package automation

import (
	"os/exec"
	"syscall"
)

func configureCheck(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	// Include child build and test processes when a user stops a task.
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
}
