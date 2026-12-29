package cmd

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/spf13/cobra"

	"github.com/WuErPing/solo/protocol"
)

func serverHello(supportsProviders bool) protocol.WSOutboundMessage {
	return protocol.NewSessionMessage(&protocol.StatusMessage{
		Type: "status",
		Payload: protocol.ServerInfoPayload{
			Status: "server_info", ServerID: "my-daemon",
			Features: &protocol.ServerFeatures{ProvidersSnapshot: &supportsProviders},
		},
	})
}

func TestProviderSnapshotAfterAgentUpdates(t *testing.T) {
	mock, out, _ := setupTestCLI(t)
	mock.HelloFrames = []protocol.WSOutboundMessage{serverHello(true), protocol.NewPongMessage()}
	for range 50 {
		mock.HelloFrames = append(mock.HelloFrames, protocol.NewSessionMessage(&protocol.AgentUpdateMessage{Type: "agent_update"}))
	}
	mock.HelloFrames = append(mock.HelloFrames, protocol.NewSessionMessage(&protocol.ProvidersSnapshotUpdate{Type: "providers_snapshot_update", Payload: *mock.ProvidersSnapshot}))
	cmd := &cobra.Command{}
	cmd.SetContext(t.Context())
	if err := runProviderLs(cmd, nil); err != nil || !strings.Contains(out.String(), "openai") {
		t.Fatalf("provider ls after a burst of active agents: %q (%v)", out.String(), err)
	}
	out.Reset()
	if err := runProviderModels(cmd, []string{"openai"}); err != nil || !strings.Contains(out.String(), "gpt-4") {
		t.Fatalf("provider models: %q (%v)", out.String(), err)
	}
	out.Reset()
	flagJSON = true
	if err := runDaemonStatus(cmd, nil); err != nil || !strings.Contains(out.String(), "my-daemon") || !strings.Contains(out.String(), `"providers": 2`) {
		t.Fatalf("daemon status: %q (%v)", out.String(), err)
	}
}

func TestProviderMissingOrMalformedIsNotAnEmptyList(t *testing.T) {
	for name, frames := range map[string][]protocol.WSOutboundMessage{
		"disabled":        {serverHello(false), protocol.NewPongMessage()},
		"timeout":         {serverHello(true), protocol.NewPongMessage()},
		"invalid":         {serverHello(true), {Type: "session", Message: map[string]any{"type": "providers_snapshot_update", "payload": map[string]any{"entries": "broken"}}}},
		"missing entries": {serverHello(true), {Type: "session", Message: map[string]any{"type": "providers_snapshot_update", "payload": map[string]any{}}}},
	} {
		t.Run(name, func(t *testing.T) {
			mock, out, _ := setupTestCLI(t)
			mock.HelloFrames = frames
			ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
			defer cancel()
			cmd := &cobra.Command{}
			cmd.SetContext(ctx)
			err := runProviderLs(cmd, nil)
			if err == nil || !strings.Contains(err.Error(), "provider") || out.Len() != 0 {
				t.Fatalf("provider ls reported success without a snapshot: %q (%v)", out.String(), err)
			}
		})
	}
}

func TestProviderExplicitEmptySnapshotJSON(t *testing.T) {
	mock, out, _ := setupTestCLI(t)
	mock.ProvidersSnapshot.Entries = []protocol.ProviderSnapshotEntry{}
	flagJSON = true
	cmd := &cobra.Command{}
	cmd.SetContext(t.Context())
	if err := runProviderLs(cmd, nil); err != nil || strings.TrimSpace(out.String()) != "[]" {
		t.Fatalf("expected empty JSON array, got %q (%v)", out.String(), err)
	}
}

func TestProvidersAliasWithEarlySnapshotAndLegacyServerInfo(t *testing.T) {
	mock, out, _ := setupTestCLI(t)
	snapshot := protocol.NewSessionMessage(&protocol.ProvidersSnapshotUpdate{Type: "providers_snapshot_update", Payload: *mock.ProvidersSnapshot})
	mock.HelloFrames = []protocol.WSOutboundMessage{
		protocol.NewPongMessage(), snapshot,
		{Type: "session", Message: map[string]any{"status": "server_info", "serverId": "legacy"}},
		snapshot,
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	rootCmd.SetArgs([]string{"providers", "ls", "--host", flagHost, "--json"})
	defer rootCmd.SetArgs([]string{})
	defer rootCmd.SetContext(rootCmd.Context())
	defer providerLsCmd.SetContext(providerLsCmd.Context())
	providerLsCmd.SetContext(ctx)
	if err := rootCmd.ExecuteContext(ctx); err != nil || !strings.Contains(out.String(), "openai") {
		t.Fatalf("providers ls failed with old hello format: %s (%v)", out.String(), err)
	}
}

func TestDaemonStatusMissingProvidersIsUnknown(t *testing.T) {
	mock, out, warnings := setupTestCLI(t)
	mock.HelloFrames = []protocol.WSOutboundMessage{serverHello(false)}
	cmd := &cobra.Command{}
	cmd.SetContext(t.Context())
	flagJSON = true
	if err := runDaemonStatus(cmd, nil); err != nil || !strings.Contains(out.String(), `"providers": null`) || !strings.Contains(warnings.String(), "provider") {
		t.Fatalf("expected unavailable inventory: %q, %q (%v)", out.String(), warnings.String(), err)
	}
}

func TestDisabledProvidersAreNotReady(t *testing.T) {
	mock, out, _ := setupTestCLI(t)
	mock.HelloFrames = []protocol.WSOutboundMessage{
		serverHello(true),
		{Type: "session", Message: map[string]any{
			"type": "providers_snapshot_update",
			"payload": map[string]any{"entries": []map[string]any{
				{"provider": "enabled", "status": "ready", "enabled": true},
				{"provider": "unavailable", "status": "unavailable", "enabled": true},
				{"provider": "disabled", "status": "ready", "enabled": false},
				{"provider": "legacy", "status": "ready"},
			}},
		}},
	}
	cmd := &cobra.Command{}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	cmd.SetContext(ctx)
	flagNoColor = true
	if err := runProviderLs(cmd, nil); err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(out.String(), "\n") {
		if fields := strings.Fields(line); len(fields) > 1 && (fields[0] == "legacy" || fields[0] == "disabled") && fields[1] != "disabled" {
			t.Fatalf("disabled provider shown as ready: %q", line)
		}
	}
	out.Reset()
	if err := runDaemonStatus(cmd, nil); err != nil || !strings.Contains(out.String(), "4 (1 ready, 2 disabled)") {
		t.Fatalf("incorrect provider count: %q (%v)", out.String(), err)
	}
	out.Reset()
	flagJSON = true
	if err := runProviderLs(cmd, nil); err != nil || strings.Count(out.String(), `"enabled": false`) != 2 {
		t.Fatalf("disabled state missing from JSON: %q (%v)", out.String(), err)
	}
	out.Reset()
	if err := runDaemonStatus(cmd, nil); err != nil || !strings.Contains(out.String(), `"providers": 4`) || !strings.Contains(out.String(), `"providersReady": 1`) || !strings.Contains(out.String(), `"providersDisabled": 2`) {
		t.Fatalf("incorrect provider count in JSON: %q (%v)", out.String(), err)
	}
}
