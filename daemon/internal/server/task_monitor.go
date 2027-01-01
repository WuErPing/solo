package server

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"time"

	"github.com/WuErPing/solo/daemon/internal/automation"
	"github.com/WuErPing/solo/daemon/internal/loop"
	"github.com/WuErPing/solo/daemon/internal/push"
	"github.com/WuErPing/solo/daemon/internal/schedule"
	"github.com/WuErPing/solo/protocol"
)

func configureTasks(st *schedule.Store, ls *loop.Store, policy automation.Policy, home, host string) error {
	err := st.ConfigureScheduler(policy, func(id string) bool {
		for _, r := range ls.Running() {
			if r.TemplateID == id {
				return false
			}
		}
		for _, r := range ls.ListTemplates() {
			if r.ID == id {
				return r.LatestStatus == "succeeded"
			}
		}
		return false
	})
	if err != nil {
		return fmt.Errorf("scheduler policy: %w", err)
	}
	if err := st.Projects().OpenControl(home); err != nil {
		return err
	}
	return st.ConfigureStandby(home, host)
}

func taskOverview(st *schedule.Store, ls *loop.Store) ([]protocol.TaskSummary, error) {
	return taskRows(st, ls, st.Overview)
}

func taskRows(st *schedule.Store, ls *loop.Store, rowsFor func([]protocol.LoopTemplateSummary) ([]protocol.TaskSummary, error)) ([]protocol.TaskSummary, error) {
	if ls == nil {
		return rowsFor(nil)
	}
	rows, err := rowsFor(ls.ListTemplates())
	ls.Decorate(rows)
	workers := ls.Running()
	for i, r := range rows {
		if r.Source != "loop" {
			continue
		}
		for _, worker := range workers {
			if worker.TemplateID != r.ID {
				continue
			}
			if worker.InlineClaimed {
				rows[i].Status = "running"
				rows[i].LastAt = worker.StartedAt
				break
			}
			if worker.WorkerID == "" {
				rows[i].Detail = st.Projects().Reason("loop:"+worker.TemplateID, nil)
				if rows[i].Detail == "" {
					rows[i].Detail = st.Projects().Reason("loop:"+worker.ID, nil)
				}
				if rows[i].Detail == "" {
					rows[i].Detail = "Waiting for a worker"
				}
				rows[i].Status = "waiting"
				continue
			}
			rows[i].Activity = st.Activity(worker.WorkerID, worker.StartedAt)
			rows[i].Status = "running"
			rows[i].LastAt = worker.StartedAt
			break
		}
	}
	return rows, err
}

// Only send fixed metadata to registered devices. One alert per transition,
// even when many clients poll the same running task.
func taskAlerts(rows []protocol.TaskSummary, seen map[string]string) []string {
	var out []string
	for _, row := range rows {
		k := row.Source + ":" + row.ID
		msg := ""
		switch {
		case row.Activity != nil && row.Activity.Warning != "":
			msg = row.Activity.Warning
		case row.LastStatus == "failed" || row.LastStatus == "interrupted":
			msg = "A task needs attention. Check its execution history."
		}
		signature := row.LastAt + msg
		if msg != "" && seen[k] != signature {
			out = append(out, msg)
		}
		seen[k] = signature
	}
	return out
}

func notifyChanges(rows []protocol.TaskSummary, seen map[string]string, send func(string) error) (map[string]string, error) {
	next := make(map[string]string, len(rows))
	for _, r := range rows {
		k := r.Source + ":" + r.ID
		if seen == nil && r.Activity == nil {
			taskAlerts([]protocol.TaskSummary{r}, next) // skip failures from before notifications were enabled
		} else {
			next[k] = seen[k]
		}
	}
	alerts := taskAlerts(rows, next)
	if len(alerts) == 0 {
		return next, nil
	}
	body := alerts[0]
	if len(alerts) > 1 {
		body = fmt.Sprintf("%d tasks need attention. Check their execution history.", len(alerts))
	}
	if err := send(body); err != nil {
		return seen, err
	}
	return next, nil
}

func (d *Daemon) startTaskMonitor(ctx context.Context) {
	timer := automation.NewWakeTimer(d.cfg.SoloHome)
	if !d.taskPolicy.Wake {
		if err := timer.Reconcile(ctx, time.Time{}); err != nil {
			d.logger.Warn("cannot clear previous Solo wake", "error", err)
		}
		if !d.taskPolicy.Notify {
			return
		}
	}
	d.monitorDone = make(chan struct{})
	go func() {
		defer close(d.monitorDone)
		tick := time.NewTicker(15 * time.Second)
		defer tick.Stop()
		var seen map[string]string
		path := filepath.Join(d.cfg.SoloHome, "task-alerts.json")
		if data, err := os.ReadFile(path); err == nil {
			_ = json.Unmarshal(data, &seen)
		}
		for ctx.Err() == nil {
			changes := d.scheduleStore.Projects().Changed()
			rows, err := taskOverview(d.scheduleStore, d.loopStore)
			if err != nil {
				d.logger.Warn("cannot inspect scheduled tasks", "error", err)
			} else {
				if d.taskPolicy.Wake {
					var at time.Time
					if d.scheduleStore.Projects().Mode() == "active" {
						at = automation.WakeAt(rows, time.Now())
					}
					if err := timer.Reconcile(ctx, at); err != nil {
						d.logger.Warn("cannot schedule system wake", "error", err)
					}
				}
				if d.taskPolicy.Notify {
					seen = d.updateTaskAlerts(rows, seen, path)
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			case <-changes:
			}
		}
	}()
}

func (d *Daemon) updateTaskAlerts(rows []protocol.TaskSummary, seen map[string]string, path string) map[string]string {
	next, err := notifyChanges(rows, seen, d.sendTaskAlert)
	if err != nil {
		d.logger.Warn("task alert delivery failed", "error", err)
		return seen
	}
	if !maps.Equal(seen, next) {
		if err = automation.Save(path, next); err != nil {
			d.logger.Warn("cannot save task alerts", "error", err)
		}
	}
	return next
}

func (d *Daemon) sendTaskAlert(body string) error {
	tokens := d.ws.pushTokenStore.GetAll()
	if len(tokens) == 0 {
		return nil
	}
	return d.ws.pusher.Send(tokens, push.NotificationPayload{Title: "Solo Tasks", Body: body, Data: push.NotificationData{Reason: "task", ServerID: d.cfg.ServerID}})
}
