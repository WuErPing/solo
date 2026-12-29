//go:build !darwin && !linux

package automation

import "os"

func lockStandby(_ *os.File) error { return errNoWorker }
