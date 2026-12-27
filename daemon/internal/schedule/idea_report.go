package schedule

import (
	"strings"

	"github.com/WuErPing/solo/protocol"
)

// Request the report in the same turn. Only the queue runner sends this
// instruction. Never change stored prompts or start a second paid turn.
func IdeaRunPrompt(prompt string) string {
	return `This is an unattended task. Follow the task below, including its output requirements.
Unless it requires an exact format, finish your reply with two short, plain lines in the language of the task.
Start the first with "SOLO_RUN:" and describe what you actually did. Start the second with "SOLO_RESULT:" and state the outcome, verification and any blocker or remaining work. Do not include secrets or private reasoning.

Task:
` + prompt
}

// Keep the last paragraph of a plain reply when the provider omits the
// requested footer. Extract it before the raw history output is truncated.
func ideaReport(output string) (description, summary string) {
	text := strings.TrimSpace(strings.ReplaceAll(output, "\r\n", "\n"))
	const activityTag = "SOLO_RUN:"
	start := strings.LastIndexByte(text, '\n') + 1
	last := strings.TrimSpace(text[start:])
	if result, ok := strings.CutPrefix(last, "SOLO_RESULT:"); ok {
		// Both adapters can join a progress message to the final response
		// without a newline. Only interpret this suffix as a report.
		if i := strings.LastIndex(text[:start], activityTag); i >= 0 {
			description = conciseText(text[i+len(activityTag):start], 180)
		}
		return description, conciseText(result, 280)
	}
	if run, ok := strings.CutPrefix(last, activityTag); ok {
		return conciseText(run, 180), ""
	}
	if i := strings.LastIndex(text, "\n\n"); i >= 0 {
		text = text[i+2:]
	}
	return "", conciseText(text, 280)
}

func conciseText(text string, limit int) string {
	flat := strings.Join(strings.Fields(text), " ")
	count, last := 0, 0
	for index := range flat {
		if count == limit {
			return flat[:last] + "…"
		}
		count++
		last = index
	}
	return flat
}

func completeIdeaRun(run *protocol.IdeaRun, result RunResult) {
	run.Output = boundedText(result.Output)
	if result.Error != nil {
		run.Error = boundedText(result.Error)
		run.Summary = conciseText(run.Error, 280)
	} else if result.Output != nil {
		run.Description, run.Summary = ideaReport(*result.Output)
	}
	if run.Summary == "" {
		run.Error = "The agent returned no result. Check the project and CLI login before retrying."
		run.Summary = run.Error
	}
	run.Status = "completed"
	if result.Error != nil || run.Error != "" {
		run.Status = "failed"
	}
}
