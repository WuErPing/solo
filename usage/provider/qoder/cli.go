//go:build unix

package qoder

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/WuErPing/solo/usage/internal/localcli"
	"github.com/WuErPing/solo/usage/provider"
)

//go:embed cli.mjs
var cliScript string

func fetchCLI(ctx context.Context) (*provider.Snapshot, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, fmt.Errorf("qoder: cannot locate home directory")
	}
	dir := filepath.Join(home, ".solo", "qoder-sdk")
	if _, err := os.Stat(filepath.Join(dir, "node_modules", "@qoder-ai", "qoder-agent-sdk", "package.json")); err != nil {
		return nil, fmt.Errorf("qoder: install the Qoder Agent SDK under ~/.solo/qoder-sdk (see docs/configuration.md)")
	}
	cli := localcli.Find(home, "qodercli")
	if cli == "" {
		return nil, fmt.Errorf("qoder: install qodercli and sign in")
	}
	node := localcli.Find(home, "node")
	if node == "" {
		return nil, fmt.Errorf("qoder: Node.js 18+ is required for qodercli authentication")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := localcli.Command(ctx, home, node, "--input-type=module", "--eval", cliScript, cli)
	cmd.Dir = dir
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, fmt.Errorf("qoder: local quota lookup interrupted, retry refresh: %w", ctx.Err())
	}
	if err != nil {
		// SDK errors and subprocess stderr can include account details.
		return nil, fmt.Errorf("qoder: local quota lookup failed, check qodercli status and SDK installation")
	}
	return parseCLI(out)
}

type cliCredits struct {
	Used  *float64 `json:"used"`
	Total float64  `json:"total"`
	Unit  string   `json:"unit"`
}

func parseCLI(data []byte) (*provider.Snapshot, error) {
	var usage struct {
		Plan  cliCredits `json:"plan"`
		AddOn cliCredits `json:"addOn"`
	}
	if json.Unmarshal(data, &usage) != nil {
		return nil, fmt.Errorf("qoder: invalid local quota response")
	}
	s := &provider.Snapshot{Provider: "qoder", FetchedAt: time.Now()}
	add := func(name, label string, b cliCredits) {
		if b.Total <= 0 || b.Used == nil || *b.Used < 0 {
			return
		}
		if b.Unit == "" {
			b.Unit = "credits"
		}
		q := provider.Quota{Name: name, Label: label, Used: b.Used, Limit: &b.Total, Unit: b.Unit}
		computePct(&q)
		s.Quotas = append(s.Quotas, q)
	}
	add("plan_credits", "Plan Credits", usage.Plan)
	add("resource_package_credits", "Resource Package", usage.AddOn)
	if len(s.Quotas) == 0 {
		return nil, fmt.Errorf("qoder: no personal credits available, check qodercli status")
	}
	return s, nil
}
