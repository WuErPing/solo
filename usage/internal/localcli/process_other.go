//go:build !unix

package localcli

import "os/exec"

func isolate(_ *exec.Cmd) {}
