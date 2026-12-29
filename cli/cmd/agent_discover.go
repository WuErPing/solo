package cmd

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"unicode"

	"github.com/spf13/cobra"

	"github.com/WuErPing/solo/cli/internal/output"
	"github.com/WuErPing/solo/protocol"
)

var agentDiscoverCmd = &cobra.Command{
	Use:   "discover",
	Short: "List managed agents, tmux panes and agent processes on the selected host",
	Long: `Find agents on the selected host. ACCESS shows how Solo can interact
with each instance. Use --json for all available identifiers and timestamps.`,
	Example: "  solo agent discover\n  solo agent discover --host host:17612 --json",
	Args:    cobra.NoArgs,
	RunE:    runAgentDiscover,
}

func init() {
	agentCmd.AddCommand(agentDiscoverCmd)
}

func runAgentDiscover(cmd *cobra.Command, _ []string) error {
	ctx := cmd.Context()
	c, err := newClient(ctx, flagHost)
	if err != nil {
		return err
	}
	defer closeDaemonClient(c)
	info := c.ServerInfo()
	if info == nil || info.Capabilities == nil || !info.Capabilities.AgentCenter {
		return &output.CommandError{Code: "AGENT_CENTER_UNAVAILABLE", Message: "Upgrade the selected daemon to use agent discovery"}
	}

	req := &protocol.AgentCenterRequest{Type: "agent_center_request", Action: "list"}
	resp, err := c.Request(ctx, req)
	if err != nil {
		return fmt.Errorf("discover agents: %w", err)
	}
	data, err := json.Marshal(resp.Message)
	if err != nil {
		return err
	}
	var reply protocol.AgentCenterResponse
	if err := json.Unmarshal(data, &reply); err != nil {
		return fmt.Errorf("decode agent discovery: %w", err)
	}
	if reply.Payload.Error != "" {
		return &output.CommandError{Code: "AGENT_DISCOVERY_FAILED", Message: discoveryText(reply.Payload.Error)}
	}
	if reply.Type != reply.MsgType() {
		return fmt.Errorf("unexpected agent discovery response %q", reply.Type)
	}
	if reply.Payload.Warning != "" {
		if err := errFprintln(cmdStderr, "warning:", discoveryText(reply.Payload.Warning)); err != nil {
			return err
		}
	}
	opts := getOutputOpts(flagFormat, flagJSON, flagQuiet, flagNoHeaders, flagNoColor)
	if len(reply.Payload.Entries) == 0 && opts.Format == output.FormatTable {
		return errFprintln(cmdStdout, "No agents discovered")
	}
	items := make([]any, 0, len(reply.Payload.Entries))
	for _, entry := range reply.Payload.Entries {
		items = append(items, entry)
	}
	return output.Render(cmdStdout, output.ListResult(items, discoverySchema()), opts)
}

// Paths and tmux names come from the selected host. Keep control characters
// out of terminal output while preserving the original data in JSON and YAML.
func discoveryText(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
}

func discoverySchema() *output.Schema {
	type instance = protocol.AgentInstance
	column := func(name string, value func(instance) string) output.ColumnDef {
		return output.ColumnDef{Header: name, FieldFunc: func(i any) string {
			if s := value(i.(instance)); s != "" {
				return discoveryText(s)
			}
			return "-"
		}}
	}
	return &output.Schema{
		IDField: func(i any) string { return discoveryText(i.(instance).ID) },
		Columns: []output.ColumnDef{
			column("ID", func(a instance) string { return a.ID }),
			column("PROVIDER", func(a instance) string { return a.Provider }),
			column("MODEL", func(a instance) string { return a.Model }),
			column("SOURCE", func(a instance) string { return a.Source }),
			column("STATUS", func(a instance) string { return a.Status }),
			column("ACCESS", func(a instance) string { return a.Access }),
			column("NATIVE ID", func(a instance) string { return a.NativeID }),
			column("PID", func(a instance) string {
				if a.PID > 0 {
					return strconv.Itoa(a.PID)
				}
				return ""
			}),
			column("AGENT / PANE", func(a instance) string {
				if a.PaneID != "" {
					return strings.TrimSpace(a.SessionName + " " + a.PaneID)
				}
				return a.AgentID
			}),
			column("CWD", func(a instance) string { return a.Cwd }),
		},
	}
}
