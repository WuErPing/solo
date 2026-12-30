package tmuxassist

import (
	"cmp"
	"errors"
	"slices"
	"strings"
)

// send_text already submits. A model may still spell out the trailing
// Enter. Never let that second key accept an unrelated follow-up prompt.
func foldSubmitKeys(actions []Action, source string) []Action {
	out := actions[:0]
	for _, a := range actions {
		if len(out) > 0 && a.Kind == "send_key" && a.Value == "Enter" && !a.OnFailure && !a.IncludeOutput {
			prev := out[len(out)-1]
			if prev.Kind == "send_text" && cmp.Or(prev.Pane, source) == cmp.Or(a.Pane, source) {
				continue
			}
		}
		out = append(out, a)
	}
	return out
}

// Validate model output and bind a wait to the same pane as its predecessor.
func validate(actions []Action, maxSteps int, targets map[string]Target) error {
	invalid := errors.New("unsafe or unsupported plan. Nothing sent")
	if len(actions) == 0 || len(actions) > maxSteps {
		return invalid
	}
	for i, a := range actions {
		if a.Pane != "" && targets[a.Pane].PaneID == "" {
			return invalid
		}
		if a.OnFailure || a.IncludeOutput {
			if i == 0 || actions[i-1].Kind != "run_command" || a.Kind != "send_text" || a.OnFailure && i != len(actions)-1 {
				return invalid
			}
		}
		if !validAction(a, i, len(actions)) {
			return invalid
		}
		if a.Kind == "wait" && i > 0 {
			prev := actions[i-1]
			if !compatibleWait(prev, a) {
				return invalid
			}
			actions[i].Pane = prev.Pane
		}
	}
	return nil
}

// Commands already carry exit receipts. A literal in an echoed prompt could
// otherwise satisfy the next wait immediately.
func compatibleWait(prev, a Action) bool {
	if prev.IncludeOutput || a.Pane != "" && a.Pane != prev.Pane {
		return false
	}
	return prev.Kind != "run_command" && (prev.Kind != "send_text" || !strings.Contains(prev.Value, a.Value))
}

func validAction(a Action, index, count int) bool {
	switch a.Kind {
	case "answer", "clarify":
		return count == 1 && a.Pane == "" && safeLine(strings.ReplaceAll(a.Value, "\n", " "))
	case "switch_pane", "switch_window":
		return a.Pane != "" && index == count-1 && a.Value == ""
	case "send_key":
		return slices.Contains([]string{"Escape", "Enter", "Tab", "Up", "Down", "C-c", "PageUp", "PageDown"}, a.Value)
	case "select_option":
		return len(a.Value) == 1 && strings.Contains("123456789", a.Value)
	case "run_command", "send_text", "wait":
		return safeLine(a.Value)
	default:
		return false
	}
}

func risky(a Action) bool {
	return high.MatchString(a.Value) || a.Kind == "select_option" || a.Kind == "send_key" && a.Value == "Enter" || a.IncludeOutput || a.Kind == "run_command" && !readOnly(a.Value)
}
func readOnly(cmd string) bool {
	return slices.Contains([]string{"pwd", "ls", localGitStatus}, cmd)
}
func autoAllowed(a Action, f Frame) bool {
	return a.Kind == "run_command" && readOnly(a.Value) && f.shell() || a.Kind == "send_key" && f.Paging && strings.HasPrefix(a.Value, "Page") ||
		a.Kind == "send_text" && a.Value == "continue" && f.Agent != "" && slices.Contains([]string{"›", "❯", ">"}, tail(f.Screen, 1)) && !approval.MatchString(tail(f.Screen, 10))
}
