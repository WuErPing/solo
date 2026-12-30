package codex

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
	"strings"
	"time"
)

// Turn contains only the visible text messages in a saved Codex turn.
type Turn struct {
	ID                     string
	StartedAt, CompletedAt time.Time
	Messages               []Message
}

type Message struct {
	ID, Role, Text string
}

type savedTurn struct {
	ID          string `json:"id"`
	Status      string `json:"status"`
	StartedAt   int64  `json:"startedAt"`
	CompletedAt int64  `json:"completedAt"`
	Items       []struct {
		ID      string          `json:"id"`
		Type    string          `json:"type"`
		Text    string          `json:"text"`
		Content json.RawMessage `json:"content"`
	} `json:"items"`
}

func (t savedTurn) visible() Turn {
	turn := Turn{ID: t.ID}
	if t.StartedAt > 0 {
		turn.StartedAt = time.Unix(t.StartedAt, 0).UTC()
	}
	turn.CompletedAt = turn.StartedAt
	if t.CompletedAt > 0 {
		turn.CompletedAt = time.Unix(t.CompletedAt, 0).UTC()
	}
	for _, item := range t.Items {
		msg := Message{ID: item.ID}
		switch item.Type {
		case "userMessage":
			var parts []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			}
			if json.Unmarshal(item.Content, &parts) != nil {
				continue
			}
			var text strings.Builder
			for _, part := range parts {
				if part.Type == "text" {
					text.WriteString(part.Text)
				}
			}
			msg.Role, msg.Text = "user", text.String()
		case "agentMessage":
			msg.Role, msg.Text = "assistant", item.Text
		default:
			continue
		}
		if strings.TrimSpace(msg.Text) == "" {
			continue
		}
		// The client concatenates consecutive assistant chunks. These are
		// complete messages, sometimes separated by a tool call.
		if n := len(turn.Messages); n > 0 && msg.Role == "assistant" && turn.Messages[n-1].Role == "assistant" {
			msg.Text = "\n\n" + msg.Text
		}
		turn.Messages = append(turn.Messages, msg)
	}
	return turn
}

// ListTurns reads up to 1,000 recent turns without resuming the thread.
// Codex returns the newest turn first, with items in chronological order.
// If a later page fails, the error accompanies the complete, more recent pages.
func ListTurns(ctx context.Context, bin, threadID string) ([]Turn, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var turns []Turn
	err = withServer(ctx, home, bin, func(in io.Writer, lines *bufio.Scanner) error {
		enc := json.NewEncoder(in)
		var cursor string
		seen := make(map[string]bool)
		cursors := make(map[string]bool)
		for i := 0; i < 40; i++ {
			id := i + 2
			params := map[string]any{"threadId": threadID, "itemsView": "summary", "sortDirection": "desc", "limit": 25}
			if cursor != "" {
				params["cursor"] = cursor
			}
			if err := enc.Encode(map[string]any{"id": id, "method": "thread/turns/list", "params": params}); err != nil {
				return err
			}
			var page struct {
				Data       []savedTurn `json:"data"`
				NextCursor string      `json:"nextCursor"`
			}
			if json.Unmarshal(response(lines, id), &page) != nil || page.Data == nil {
				return errors.New("codex: thread history unavailable")
			}
			for _, t := range page.Data {
				if t.ID == "" || seen[t.ID] || t.Status == "inProgress" {
					continue
				}
				seen[t.ID] = true
				if turn := t.visible(); len(turn.Messages) > 0 {
					turns = append(turns, turn)
				}
			}
			cursor = page.NextCursor
			if cursor == "" {
				break
			}
			if cursors[cursor] {
				return errors.New("codex: history cursor did not advance")
			}
			cursors[cursor] = true
		}
		return nil
	})
	slices.Reverse(turns)
	return turns, err
}
