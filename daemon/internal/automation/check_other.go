//go:build !unix

package automation

import "os/exec"

func configureCheck(*exec.Cmd) {}
