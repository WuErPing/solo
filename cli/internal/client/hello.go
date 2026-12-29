package client

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/WuErPing/solo/protocol"
)

const helloTimeout = protocol.HelloTimeoutMs * time.Millisecond

// Only server_info is required to start sending requests. The daemon discovers
// provider models asynchronously, potentially after many agent updates.
func (c *DaemonClient) readHello(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, helloTimeout)
	defer cancel()
	stop := context.AfterFunc(ctx, func() { _ = c.conn.Close() })
	defer stop()

	for {
		var frame struct {
			Type    string          `json:"type"`
			Message json.RawMessage `json:"message"`
		}
		if err := c.conn.ReadJSON(&frame); err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return err
		}
		if frame.Type != "session" {
			continue
		}
		var msg struct {
			Type    string          `json:"type"`
			Status  string          `json:"status"`
			Payload json.RawMessage `json:"payload"`
		}
		if err := json.Unmarshal(frame.Message, &msg); err != nil {
			return err
		}
		if msg.Type == "providers_snapshot_update" {
			c.receiveProviders(frame.Message)
			continue
		}
		// Older daemons sent the status fields directly on the session message.
		data := frame.Message
		if msg.Status != "server_info" && msg.Type != "server_info" {
			if msg.Type != "status" {
				continue
			}
			data = msg.Payload
		}
		var info protocol.ServerInfoPayload
		if err := json.Unmarshal(data, &info); err != nil {
			return err
		}
		if info.Status == "server_info" || msg.Type == "server_info" {
			c.serverInfo = &info
			return nil
		}
	}
}

// The handshake and the read pump are consecutive single writers. Closing
// providersReady publishes an immutable first result to all waiting callers.
func (c *DaemonClient) receiveProviders(message []byte) {
	select {
	case <-c.providersReady:
		return
	default:
	}
	var update protocol.ProvidersSnapshotUpdate
	if err := json.Unmarshal(message, &update); err != nil {
		c.providersErr = fmt.Errorf("decode provider snapshot: %w", err)
	} else if update.Payload.Entries == nil {
		c.providersErr = errors.New("provider snapshot is missing entries")
	} else {
		c.providersSnapshot = &update.Payload
	}
	close(c.providersReady)
}

// WaitProvidersSnapshot distinguishes an empty inventory from an unavailable
// or invalid snapshot. Missing feature flags are normal on older daemons.
func (c *DaemonClient) WaitProvidersSnapshot(ctx context.Context) (*protocol.ProvidersSnapshotPayload, error) {
	if c.providersReady == nil {
		return c.providersSnapshot, c.providersErr
	}
	if info := c.serverInfo; info != nil && info.Features != nil {
		if enabled := info.Features.ProvidersSnapshot; enabled != nil && !*enabled {
			return nil, errors.New("daemon does not support provider snapshots")
		}
	}
	ctx, cancel := context.WithTimeout(ctx, helloTimeout)
	defer cancel()
	select {
	case <-c.providersReady:
		return c.providersSnapshot, c.providersErr
	case <-ctx.Done():
		return nil, fmt.Errorf("wait for provider snapshot: %w", ctx.Err())
	case <-c.done:
		select {
		case <-c.providersReady:
			return c.providersSnapshot, c.providersErr
		default:
			return nil, errors.New("connection closed before provider snapshot")
		}
	}
}

// ProvidersSnapshot is the convenience accessor for callers that allow a
// missing snapshot. Commands that display provider data use WaitProvidersSnapshot.
func (c *DaemonClient) ProvidersSnapshot() *protocol.ProvidersSnapshotPayload {
	snapshot, _ := c.WaitProvidersSnapshot(context.Background())
	return snapshot
}
