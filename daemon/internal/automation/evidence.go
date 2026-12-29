package automation

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

type evidence struct {
	RunID     string `json:"runId"`
	Attempt   int    `json:"attempt"`
	Completed bool   `json:"completed"`
	Summary   string `json:"summary,omitempty"`
}

func (v *RunVerification) environment() []string {
	return append(os.Environ(), "SOLO_TASK_KEY="+v.TaskKey, "SOLO_RUN_ID="+v.RunID)
}

// Checks are administrator-provided observers. Avoid copying arbitrary command
// output into task history, and never infer completion from exit code alone.
func (st *verificationState) check(ctx context.Context, phase, command string) (string, error) {
	cmd := exec.CommandContext(ctx, "bash", "--noprofile", "--norc", "-c", command)
	cmd.Dir = st.Cwd
	cmd.WaitDelay = 2 * time.Second
	cmd.Env = append(st.environment(), "SOLO_CHECK_PHASE="+phase, "SOLO_ATTEMPT="+strconv.Itoa(st.attempt))
	configureCheck(cmd)
	var output tail
	needsProof := phase == "post-check" || phase == "recovery-check"
	if needsProof {
		cmd.Stdout = &output
	}
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", errors.New(phase + " failed")
	}
	if !needsProof {
		return "", nil
	}
	var proof evidence
	d := json.NewDecoder(bytes.NewReader(output))
	d.DisallowUnknownFields()
	if len(output) > 8192 || d.Decode(&proof) != nil || d.Decode(new(any)) != io.EOF || !proof.Completed || proof.RunID != st.RunID || proof.Attempt != st.attempt || proof.Attempt <= 0 {
		return "", errors.New(phase + " did not confirm this run and attempt")
	}
	if strings.TrimSpace(proof.Summary) == "" {
		proof.Summary = "Completion confirmed by a trusted check."
	}
	return proof.Summary, nil
}
