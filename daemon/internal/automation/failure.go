package automation

import "strings"

// Diagnostics only. Error text never grants permission to replay a turn.
func FailureCode(r RunResult) string {
	if r.Stopped {
		return ""
	}
	if r.Interrupted {
		return "RESULT_UNKNOWN"
	}
	if r.Error == nil {
		if r.Loop != nil && r.Loop.Status == "failed" {
			if r.Loop.FailureCode != "" {
				return r.Loop.FailureCode
			}
			return "TASK_FAILED"
		}
		return ""
	}
	msg := strings.ToLower(*r.Error)
	for _, category := range []struct {
		code    string
		matches []string
	}{
		{"RESULT_UNKNOWN", []string{"without a checkpoint", "cannot safely resume", "may have been submitted", "unknown result", "no result", "without a reply", "missing receipt", "result_unknown"}},
		{"VERIFICATION_FAILED", []string{"verification", "verify check", "post-check", "pre-check", "recovery check"}},
		{"STORAGE_UNAVAILABLE", []string{"disk full", "no space left", "read-only file system", "database is locked", "cannot save"}},
		{"WORKSPACE_UNAVAILABLE", []string{"workspace", "working directory", "project directory", "chdir"}},
		{"AUTHENTICATION_FAILED", []string{"unauthorized", "authentication", "not logged in", "login required", "invalid api key", "401 "}},
		{"QUOTA_EXHAUSTED", []string{"quota", "rate limit", "too many requests", "429 "}},
		{"PROVIDER_DISCONNECTED", []string{"connection reset", "disconnected", "broken pipe", "unexpected eof"}},
		{"NETWORK_UNAVAILABLE", []string{"network is unreachable", "no such host", "connection refused", "i/o timeout", "network unavailable"}},
		{"WORKER_CRASHED", []string{"worker exited", "start task worker", "start schedule worker", "start loop worker", "panic:"}},
		{"PROVIDER_UNAVAILABLE", []string{"provider unavailable", "not registered", "binary not", "not found in", "service unavailable", "503 "}},
	} {
		for _, m := range category.matches {
			if strings.Contains(msg, m) {
				return category.code
			}
		}
	}
	return "TASK_FAILED"
}
