package server

import (
	"errors"
	"strings"
	"testing"

	"github.com/WuErPing/solo/protocol"
)

func TestMonitorDoesNotRepeatOrExposeContent(t *testing.T) {
	a := &protocol.TaskActivity{Warning: "No progress"}
	row := protocol.TaskSummary{ID: "x", Title: "sensitive", Source: "idea", Status: "running", LastAt: "start", Activity: a}
	seen := map[string]string{}
	if alerts := taskAlerts([]protocol.TaskSummary{row}, seen); len(alerts) != 1 || alerts[0] != "No progress" {
		t.Fatal(alerts)
	}
	if alerts := taskAlerts([]protocol.TaskSummary{row}, seen); len(alerts) != 0 {
		t.Fatal("duplicate alert")
	}
	row.Activity = nil
	row.LastStatus = "failed"
	row.Status = "queued"
	if alerts := taskAlerts([]protocol.TaskSummary{row}, seen); len(alerts) != 1 {
		t.Fatal("lost failure")
	}
}

func TestAlertsStartAndRetry(t *testing.T) {
	old := protocol.TaskSummary{ID: "x", Source: "idea", LastStatus: "failed", LastAt: "old"}
	active := protocol.TaskSummary{ID: "y", Source: "schedule", Activity: &protocol.TaskActivity{Warning: "Overdue"}}
	var seen map[string]string
	rows := []protocol.TaskSummary{old, active}
	calls := 0
	send := func(body string) error {
		calls++
		if calls == 1 {
			return errors.New("offline")
		}
		if body != "Overdue" {
			t.Fatal(body)
		}
		return nil
	}
	if _, err := notifyChanges(rows, seen, send); err == nil {
		t.Fatal("lost failed delivery")
	}
	seen, err := notifyChanges(rows, seen, send)
	if err != nil || calls != 2 {
		t.Fatal("not retried")
	}
	if _, err = notifyChanges(rows, seen, send); err != nil || calls != 2 {
		t.Fatal("duplicate")
	}
	rows[0].LastAt = "new"
	active.ID = "z"
	rows = append(rows, active)
	if _, err = notifyChanges(rows, seen, func(body string) error {
		if !strings.Contains(body, "2 tasks") {
			t.Fatal("partial notification", body)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
