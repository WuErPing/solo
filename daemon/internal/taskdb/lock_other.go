//go:build !darwin && !linux

package taskdb

import (
	"errors"
	"os"
)

var errMaintenance = errors.New("offline maintenance requires macOS or Linux")

func ownerLock(_ string, offline bool) (func(), error) {
	if offline {
		return nil, errMaintenance
	}
	return func() {}, nil
}
func tryExclusive(_ *os.File) error { return errMaintenance }
