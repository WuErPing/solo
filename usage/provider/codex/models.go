package codex

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"time"
)

// Model contains the picker fields of a Codex model/list entry.
type Model struct {
	Slug        string `json:"model"`
	ID          string `json:"id"`
	DisplayName string `json:"displayName"`
	Description string `json:"description"`
	IsDefault   bool   `json:"isDefault"`
	Hidden      bool   `json:"hidden"`
}

// ListModels queries the installed CLI without opening a thread or sending a prompt.
func ListModels(ctx context.Context, bin string) ([]Model, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	var models []Model
	err = withServer(ctx, home, bin, func(in io.Writer, lines *bufio.Scanner) error {
		enc := json.NewEncoder(in)
		var cursor string
		const maxPages = 32
		for pageIndex := 0; pageIndex < maxPages; pageIndex++ {
			id := pageIndex + 2 // initialization uses request ID 1
			params := map[string]any{"includeHidden": false}
			if cursor != "" {
				params["cursor"] = cursor
			}
			if err := enc.Encode(map[string]any{"id": id, "method": "model/list", "params": params}); err != nil {
				return err
			}
			var page struct {
				Data       []Model `json:"data"`
				NextCursor string  `json:"nextCursor"`
			}
			if json.Unmarshal(response(lines, id), &page) != nil || page.Data == nil {
				return errors.New("codex: model list unavailable")
			}
			models = append(models, page.Data...)
			if page.NextCursor == "" {
				return nil
			}
			if page.NextCursor == cursor {
				break
			}
			cursor = page.NextCursor
		}
		return errors.New("codex: incomplete model list")
	})
	if err != nil {
		return nil, err
	}
	return models, nil
}
