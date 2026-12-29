package server

import (
	"testing"
	"time"

	"github.com/WuErPing/solo/protocol"
)

func TestControlPlaneWS(t *testing.T) {
	_, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "dispatch-controls")
	defer conn.Close()
	readInitialMessages(t, conn)
	send := func(req protocol.IdeasRequest) protocol.IdeasResponsePayload {
		t.Helper()
		req.Type, req.RequestID = "ideas/request", req.Action
		if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(req)}); err != nil {
			t.Fatal(err)
		}
		return decodeSessionPayload[protocol.IdeasResponsePayload](t, readUntilType(t, conn, "ideas/response"))
	}
	p := &protocol.IdeaPlan{Provider: "pi", Repeat: "interval", IntervalMinutes: 15, Zone: "UTC", Cwd: t.TempDir()}
	data := send(protocol.IdeasRequest{Action: "preflight", Plan: p})
	if data.Error != nil || len(data.Checks) == 0 {
		t.Fatal(data)
	}
	if data = send(protocol.IdeasRequest{Action: "list"}); len(data.Ideas) != 0 {
		t.Fatal("dry run modified plans")
	}
	data = send(protocol.IdeasRequest{Action: "enqueue", Title: "sample", Prompt: "noop", Plan: p})
	if data.Error != nil {
		t.Fatal(*data.Error)
	}
	data = send(protocol.IdeasRequest{Action: "overview"})
	if data.Scheduler == nil || len(data.Tasks) != 1 {
		t.Fatal(data)
	}
	row := data.Tasks[0]
	req := protocol.IdeasRequest{Action: "runNow", ID: row.ID, Source: "idea", Expected: row.Revision}
	if data = send(protocol.IdeasRequest{Action: "dispatch", Mode: "paused"}); data.Error != nil || data.Scheduler.Mode != "paused" {
		t.Fatal(data)
	}
	if send(req).Error == nil {
		t.Fatal("dispatched while paused")
	}
	if send(protocol.IdeasRequest{Action: "dispatch", Mode: "active"}).Error != nil {
		t.Fatal("resume failed")
	}
	if send(req).Error != nil || send(req).Error == nil {
		t.Fatal("stale or duplicate launch")
	}
}

func TestWaitingCountSkipsFutureAndRunning(t *testing.T) {
	now := time.Now()
	rows := []protocol.TaskSummary{
		{Status: "running"},
		{Status: "waiting", NextAt: now.Add(time.Minute).Format(time.RFC3339)},
		{Status: "queued", NextAt: now.Add(time.Hour).Format(time.RFC3339)},
		{Status: "queued", NextAt: now.Add(-time.Minute).Format(time.RFC3339)},
		{Status: "paused", NextAt: now.Add(-time.Minute).Format(time.RFC3339)},
	}
	if total := countWaiting(rows, now); total != 2 {
		t.Fatal(total)
	}
}
