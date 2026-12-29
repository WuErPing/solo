package client

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/WuErPing/solo/cli/internal/clienttest"
	"github.com/WuErPing/solo/protocol"
)

func TestGenerateRequestID_Increment(t *testing.T) {
	c := &DaemonClient{}
	id1 := c.GenerateRequestID()
	id2 := c.GenerateRequestID()
	if id1 == id2 {
		t.Error("expected unique request IDs")
	}
	if !strings.HasPrefix(id1, "cli-") {
		t.Errorf("expected prefix cli-, got %q", id1)
	}
}

func TestSubscribeAndUnsubscribe(t *testing.T) {
	c := &DaemonClient{
		subscribers: make(map[string][]*Subscription),
		done:        make(chan struct{}),
	}

	sub := c.Subscribe("test_type")
	if sub == nil || sub.Messages() == nil {
		t.Fatal("expected non-nil subscription channel")
	}

	c.Unsubscribe(sub)

	c.subMu.RLock()
	if len(c.subscribers["test_type"]) != 0 {
		t.Error("expected subscriber to be removed")
	}
	c.subMu.RUnlock()
}

func TestSubscribeAfterDisconnect_ReturnsClosedChannel(t *testing.T) {
	done := make(chan struct{})
	close(done)
	c := &DaemonClient{
		subscribers: make(map[string][]*Subscription),
		done:        done,
	}

	sub := c.Subscribe("test_type")
	select {
	case _, ok := <-sub.Messages():
		if ok {
			t.Fatal("expected closed channel after disconnect")
		}
	default:
		t.Fatal("expected receive on closed channel to proceed immediately")
	}
}

func TestProvidersSnapshot(t *testing.T) {
	snapshot := &protocol.ProvidersSnapshotPayload{}
	c := &DaemonClient{providersSnapshot: snapshot}
	if c.ProvidersSnapshot() != snapshot {
		t.Error("expected same snapshot pointer")
	}
}

func TestServerInfo(t *testing.T) {
	info := &protocol.ServerInfoPayload{ServerID: "test"}
	c := &DaemonClient{serverInfo: info}
	if c.ServerInfo() != info {
		t.Error("expected same server info pointer")
	}
}

func TestSetRequestID(t *testing.T) {
	msg := &protocol.PingMessage{Type: "ping"}
	setRequestID(msg, "req-123")
	if msg.RequestID != "req-123" {
		t.Errorf("expected RequestID req-123, got %q", msg.RequestID)
	}
}

func TestMustMarshal(t *testing.T) {
	data := mustMarshal(map[string]string{"key": "value"})
	var result map[string]string
	if err := json.Unmarshal(data, &result); err != nil {
		t.Fatalf("mustMarshal produced invalid JSON: %v", err)
	}
	if result["key"] != "value" {
		t.Errorf("expected value, got %q", result["key"])
	}
}

func TestNewDaemonClient_Handshake(t *testing.T) {
	mock := clienttest.NewMockDaemon()
	srv := httptest.NewServer(mock)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "test-client")
	if err != nil {
		t.Fatalf("NewDaemonClient failed: %v", err)
	}
	defer c.Close()

	if c.ServerInfo() == nil || c.ServerInfo().ServerID != mock.ServerID {
		t.Error("expected server info to be populated")
	}
	if c.ProvidersSnapshot() == nil || len(c.ProvidersSnapshot().Entries) == 0 {
		t.Error("expected providers snapshot to be populated")
	}
}

func TestNewDaemonClient_InvalidHost(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	_, err := NewDaemonClient(ctx, "::invalid::", "test-client")
	if err == nil {
		t.Error("expected error for invalid host")
	}
}

func TestRequest_Response(t *testing.T) {
	mock := clienttest.NewMockDaemon()
	srv := httptest.NewServer(mock)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "test-client")
	if err != nil {
		t.Fatalf("NewDaemonClient failed: %v", err)
	}
	defer c.Close()

	req := &protocol.PingMessage{Type: "ping"}
	resp, err := c.Request(ctx, req)
	if err != nil {
		t.Fatalf("Request failed: %v", err)
	}
	if resp == nil {
		t.Fatal("expected non-nil response")
	}
}

func TestRequest_ContextCancellation(t *testing.T) {
	mock := clienttest.NewMockDaemon()
	srv := httptest.NewServer(mock)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "test-client")
	if err != nil {
		t.Fatalf("NewDaemonClient failed: %v", err)
	}
	defer c.Close()

	// Cancel context before request
	cancel()
	req := &protocol.PingMessage{Type: "ping"}
	_, err = c.Request(ctx, req)
	if err == nil {
		t.Error("expected error when context is cancelled")
	}
}

func TestClose_Idempotent(t *testing.T) {
	mock := clienttest.NewMockDaemon()
	srv := httptest.NewServer(mock)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "test-client")
	if err != nil {
		t.Fatalf("NewDaemonClient failed: %v", err)
	}

	if err := c.Close(); err != nil {
		t.Fatalf("first Close failed: %v", err)
	}
	if err := c.Close(); err != nil {
		t.Fatalf("second Close failed: %v", err)
	}
}

// triggerFloodServer completes the daemon handshake, then waits for any
// session message and floods `count` session messages of msgType (no
// requestId, so they only reach subscribers). With count 0 it never responds,
// which exercises request timeouts.
type triggerFloodServer struct {
	upgrader websocket.Upgrader
	msgType  string
	count    int
}

func (f *triggerFloodServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	conn, err := f.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()

	var hello protocol.WSInboundMessage
	if err := conn.ReadJSON(&hello); err != nil {
		return
	}

	_ = conn.WriteJSON(protocol.WSOutboundMessage{
		Type: "session",
		Message: map[string]interface{}{
			"type":     "server_info",
			"status":   "server_info",
			"serverId": "flood-server",
		},
	})
	_ = conn.WriteJSON(protocol.WSOutboundMessage{
		Type:    "session",
		Message: map[string]interface{}{"type": "providers_snapshot_update", "payload": map[string]interface{}{}},
	})

	// Wait for the flood trigger (any session message from the client).
	for {
		var inbound protocol.WSInboundMessage
		if err := conn.ReadJSON(&inbound); err != nil {
			return
		}
		if inbound.Type == "session" {
			break
		}
	}

	for i := 0; i < f.count; i++ {
		err := conn.WriteJSON(protocol.WSOutboundMessage{
			Type:    "session",
			Message: map[string]interface{}{"type": f.msgType, "payload": map[string]interface{}{}},
		})
		if err != nil {
			return
		}
	}

	// Keep the connection alive until the client goes away.
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			return
		}
	}
}

func TestDisconnect_ClosesSubscriptionChannels(t *testing.T) {
	mock := clienttest.NewMockDaemon()
	srv := httptest.NewServer(mock)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "test-client")
	if err != nil {
		t.Fatalf("NewDaemonClient failed: %v", err)
	}
	defer c.Close()

	sub := c.Subscribe("agent_update")

	// Close the server-side connection to simulate the daemon dying.
	mock.CloseConnections()

	select {
	case _, ok := <-sub.Messages():
		if ok {
			t.Fatal("expected subscription channel to be closed on disconnect")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("subscription channel was not closed after disconnect")
	}
}

func TestSubscription_DropCounting(t *testing.T) {
	const floodCount = 100
	flood := &triggerFloodServer{
		upgrader: websocket.Upgrader{CheckOrigin: func(_ *http.Request) bool { return true }},
		msgType:  "flood_event",
		count:    floodCount,
	}
	srv := httptest.NewServer(flood)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "test-client")
	if err != nil {
		t.Fatalf("NewDaemonClient failed: %v", err)
	}
	defer c.Close()

	sub := c.Subscribe("flood_event")

	// Trigger the flood; the server never responds, so use a short deadline.
	triggerCtx, triggerCancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer triggerCancel()
	_, _ = c.Request(triggerCtx, &protocol.PingMessage{Type: "ping"})

	// The consumer never reads: the 16-slot buffer fills, the rest is dropped.
	wantDropped := floodCount - 16
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) && sub.DroppedCount() < int64(wantDropped) {
		time.Sleep(10 * time.Millisecond)
	}
	if sub.DroppedCount() != int64(wantDropped) {
		t.Fatalf("DroppedCount() = %d, want %d", sub.DroppedCount(), wantDropped)
	}
	if buffered := len(sub.Messages()); buffered != 16 {
		t.Fatalf("buffered = %d, want 16", buffered)
	}
}

func TestRequest_DefaultTimeoutApplies(t *testing.T) {
	silent := &triggerFloodServer{
		upgrader: websocket.Upgrader{CheckOrigin: func(_ *http.Request) bool { return true }},
		count:    0, // never responds
	}
	srv := httptest.NewServer(silent)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "test-client", WithRequestTimeout(200*time.Millisecond))
	if err != nil {
		t.Fatalf("NewDaemonClient failed: %v", err)
	}
	defer c.Close()

	// No deadline on the request context: the client's default must apply.
	start := time.Now()
	_, err = c.Request(context.Background(), &protocol.PingMessage{Type: "ping"})
	elapsed := time.Since(start)
	if err == nil {
		t.Fatal("expected timeout error for unresponsive server")
	}
	if elapsed > 2*time.Second {
		t.Fatalf("Request took %v, expected ~200ms default timeout", elapsed)
	}
}

func TestHelloRespectsContextDeadline(t *testing.T) {
	mock := clienttest.NewMockDaemon()
	mock.HelloFrames = []protocol.WSOutboundMessage{protocol.NewPongMessage()}
	srv := httptest.NewServer(mock)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)
	defer cancel()
	if c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "missing-hello"); err == nil {
		c.Close()
		t.Fatal("accepted server without server_info")
	} else if ctx.Err() != context.DeadlineExceeded {
		t.Fatal(err)
	}
}

func TestDisconnectWhileWaitingForProviders(t *testing.T) {
	mock := clienttest.NewMockDaemon()
	mock.ProvidersSnapshot = nil
	srv := httptest.NewServer(mock)
	defer srv.Close()
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	c, err := NewDaemonClient(ctx, srv.Listener.Addr().String(), "old-daemon")
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	mock.CloseConnections()
	if ps, err := c.WaitProvidersSnapshot(ctx); ps != nil || err == nil || !strings.Contains(err.Error(), "connection closed") {
		t.Fatalf("unexpected snapshot after disconnect: %+v (%v)", ps, err)
	}
}
