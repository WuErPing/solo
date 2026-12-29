package base

import (
	"os"
	"os/exec"
	"testing"
)

func TestProcessIdentity(t *testing.T) {
	var p ProcessIdentity
	p.TrackProcess(nil)
	p.TrackProcess(&exec.Cmd{})
	if p.ProcessID() != 0 {
		t.Fatal("no process expected")
	}
	p.TrackProcess(&exec.Cmd{Process: &os.Process{Pid: 123}})
	if p.ProcessID() != 123 {
		t.Fatal("PID not recorded")
	}
}
