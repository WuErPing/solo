package base

import (
	"os/exec"
	"sync/atomic"
)

// ProcessIdentity tracks the launch PID for correlating a live provider
// process with its session. A PID alone never authorizes sending input.
type ProcessIdentity struct{ pid atomic.Int64 }

func (p *ProcessIdentity) TrackProcess(cmd *exec.Cmd) {
	if cmd != nil && cmd.Process != nil {
		p.pid.Store(int64(cmd.Process.Pid))
	}
}
func (p *ProcessIdentity) ProcessID() int { return int(p.pid.Load()) }
