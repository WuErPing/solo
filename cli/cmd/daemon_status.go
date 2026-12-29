package cmd

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/spf13/cobra"

	"github.com/WuErPing/solo/cli/internal/client"
	"github.com/WuErPing/solo/cli/internal/output"
	"github.com/WuErPing/solo/protocol"
)

var daemonStatusCmd = &cobra.Command{
	Use:   "status",
	Short: "Show daemon status",
	RunE:  runDaemonStatus,
}

func init() {
	daemonCmd.AddCommand(daemonStatusCmd)
}

func runDaemonStatus(cmd *cobra.Command, _ []string) error {
	ctx := cmd.Context()
	c, err := newClient(ctx, flagHost)
	if err != nil {
		return &output.CommandError{
			Code:    "DAEMON_NOT_RUNNING",
			Message: "Cannot connect to daemon",
			Details: "Start the daemon with: solo daemon start",
		}
	}
	defer closeDaemonClient(c)

	si := c.ServerInfo()
	ps, err := c.WaitProvidersSnapshot(ctx)
	if err != nil {
		_, _ = fmt.Fprintln(cmdStderr, "warning:", err)
	}

	ready, disabled := 0, 0
	if ps != nil {
		for _, entry := range ps.Entries {
			if !entry.Enabled {
				disabled++
			} else if entry.Status == protocol.ProviderReady {
				ready++
			}
		}
	}
	var agents *int
	count, err := fetchAgentCount(ctx, c)
	if err != nil {
		_, _ = fmt.Fprintln(cmdStderr, "warning: unable to count agents:", err)
	} else {
		agents = &count
	}

	opts := getOutputOpts(flagFormat, flagJSON, flagQuiet, flagNoHeaders, flagNoColor)

	if opts.Format == output.FormatJSON || opts.Format == output.FormatYAML {
		result := map[string]interface{}{
			"status":            "running",
			"serverId":          "",
			"providers":         nil,
			"providersReady":    nil,
			"providersDisabled": nil,
			"agents":            agents,
		}
		if si != nil {
			result["serverId"] = si.ServerID
			if si.Version != nil {
				result["version"] = *si.Version
			}
		}
		if ps != nil {
			result["providers"] = len(ps.Entries)
			result["providersReady"] = ready
			result["providersDisabled"] = disabled
		}
		return output.Render(cmdStdout, output.SingleResult(result, nil), opts)
	}

	// Human-readable output
	_, _ = fmt.Fprintf(cmdStdout, "Daemon is running\n")
	if si != nil {
		_, _ = fmt.Fprintf(cmdStdout, "  Server ID: %s\n", si.ServerID)
		if si.Version != nil {
			_, _ = fmt.Fprintf(cmdStdout, "  Version:   %s\n", *si.Version)
		}
	}
	if ps != nil {
		_, _ = fmt.Fprintf(cmdStdout, "  Providers: %d (%d ready, %d disabled)\n", len(ps.Entries), ready, disabled)
	}
	if agents != nil {
		_, _ = fmt.Fprintf(cmdStdout, "  Agents:    %d\n", *agents)
	}

	return nil
}

// Each page needs a typed request so the client can send its request ID.
// Never publish a partial count if a daemon returns an invalid cursor.
func fetchAgentCount(ctx context.Context, c *client.DaemonClient) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, client.DefaultRequestTimeout)
	defer cancel()
	seen := map[string]bool{}
	page := &protocol.FetchPage{Limit: 100}
	total := 0
	for {
		req := &protocol.FetchAgentsRequest{Type: "fetch_agents_request", Scope: new("active"), Page: page}
		resp, err := c.Request(ctx, req)
		if err != nil {
			return 0, err
		}
		data, err := json.Marshal(resp.Message)
		if err != nil {
			return 0, err
		}
		var result protocol.FetchAgentsResponse
		if err := json.Unmarshal(data, &result); err != nil {
			return 0, err
		}
		if result.Type != result.MsgType() || result.Payload.Entries == nil {
			return 0, errors.New("invalid agent directory response")
		}
		total += len(result.Payload.Entries)
		info := result.Payload.PageInfo
		if !info.HasMore {
			return total, nil
		}
		if info.NextCursor == nil || *info.NextCursor == "" || seen[*info.NextCursor] {
			return 0, errors.New("invalid agent directory cursor")
		}
		seen[*info.NextCursor] = true
		page.Cursor = info.NextCursor
	}
}
