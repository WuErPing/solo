//go:build !darwin && !linux

package automation

import (
	"errors"
	"os"
	"os/exec"
)

const WorkerSupported = false

var errNoWorker = errors.New("independent workers require macOS or Linux")

func prepareWorker(*exec.Cmd, *os.File) error { return errNoWorker }
func inheritedLock(string) (*os.File, error)  { return nil, errNoWorker }
func workerAlive(string) (bool, error)        { return false, nil }
