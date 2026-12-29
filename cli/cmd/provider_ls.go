package cmd

import (
	"fmt"

	"github.com/spf13/cobra"

	"github.com/WuErPing/solo/cli/internal/output"
)

var providerLsCmd = &cobra.Command{
	Use:   "ls",
	Short: "List available providers",
	RunE:  runProviderLs,
}

func init() {
	providerCmd.AddCommand(providerLsCmd)
}

func runProviderLs(cmd *cobra.Command, _ []string) error {
	ctx := cmd.Context()
	c, err := newClient(ctx, flagHost)
	if err != nil {
		return err
	}
	defer closeDaemonClient(c)

	ps, err := c.WaitProvidersSnapshot(ctx)
	if err != nil {
		return err
	}

	opts := getOutputOpts(flagFormat, flagJSON, flagQuiet, flagNoHeaders, flagNoColor)

	if opts.Format == output.FormatJSON || opts.Format == output.FormatYAML {
		return output.Render(cmdStdout, output.SingleResult(ps.Entries, nil), opts)
	}

	if len(ps.Entries) == 0 && opts.Format == output.FormatTable {
		return errFprintln(cmdStdout, "No providers available")
	}

	// Table output
	schema := &output.Schema{
		IDField: func(item interface{}) string {
			return item.(providerEntry).Provider
		},
		Columns: []output.ColumnDef{
			{Header: "PROVIDER", FieldFunc: func(i interface{}) string { return i.(providerEntry).Provider }, Width: 15},
			{Header: "STATUS", FieldFunc: func(i interface{}) string { return string(i.(providerEntry).Status) }, Width: 12,
				ColorFunc: func(val string, _ interface{}) string {
					switch val {
					case "ready":
						return "green"
					case "error", "unavailable":
						return "red"
					case "loading", "disabled":
						return "yellow"
					}
					return ""
				}},
			{Header: "LABEL", FieldFunc: func(i interface{}) string { return i.(providerEntry).Label }, Width: 15},
			{Header: "MODELS", FieldFunc: func(i interface{}) string { return fmt.Sprintf("%d", i.(providerEntry).ModelCount) }, Width: 8},
		},
	}

	var items []interface{}
	for _, entry := range ps.Entries {
		status := entry.Status
		if !entry.Enabled {
			status = "disabled"
		}
		items = append(items, providerEntry{
			Provider:   entry.Provider,
			Status:     status,
			Label:      entry.Label,
			ModelCount: len(entry.Models),
		})
	}

	return output.Render(cmdStdout, output.ListResult(items, schema), opts)
}

type providerEntry struct {
	Provider   string
	Status     string
	Label      string
	ModelCount int
}
