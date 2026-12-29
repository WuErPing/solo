//go:build darwin || linux

package automation

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

const WorkerSupported = true

func prepareWorker(cmd *exec.Cmd, lock *os.File) error {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	cmd.ExtraFiles = []*os.File{lock}
	return syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
}

func inheritedLock(path string) (*os.File, error) {
	const fd = 3
	syscall.CloseOnExec(fd) // Never let a provider or tool keep our lease alive.
	lock := os.NewFile(fd, "worker lock")
	got, err := lock.Stat()
	want, statErr := os.Stat(path)
	if err != nil || statErr != nil || !os.SameFile(got, want) || syscall.Flock(fd, syscall.LOCK_EX|syscall.LOCK_NB) != nil {
		_ = lock.Close()
		return nil, errors.New("invalid worker lock")
	}
	return lock, nil
}

func workerAlive(path string) (bool, error) {
	lock, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer func() { _ = lock.Close() }()
	err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if errors.Is(err, syscall.EWOULDBLOCK) {
		return true, nil
	}
	return false, err
}
