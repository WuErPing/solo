package schedule

import (
	"container/heap"
	"time"
)

// Rebuild from the durable snapshot after a coalesced change. Only future
// deadlines arm a timer. Due, blocked work waits for admission notifications
// or reconciliation, avoiding a busy loop on expired timestamps.
type deadlines []time.Time

func (d deadlines) Len() int           { return len(d) }
func (d deadlines) Less(i, j int) bool { return d[i].Before(d[j]) }
func (d deadlines) Swap(i, j int)      { d[i], d[j] = d[j], d[i] }
func (d *deadlines) Push(v any)        { *d = append(*d, v.(time.Time)) }
func (d *deadlines) Pop() any          { n := len(*d) - 1; t := (*d)[n]; *d = (*d)[:n]; return t }
func (e *Executor) deadline(ideas bool) time.Time {
	now := time.Now()
	d := deadlines{now.Add(e.interval)}
	add := func(raw string) {
		if at, err := time.Parse(time.RFC3339, raw); err == nil && at.After(now) {
			d = append(d, at)
		}
	}
	st := e.store
	if ideas {
		st.Ideas.mu.Lock()
		for _, i := range st.Ideas.records {
			if t := i.Task; t != nil && (t.Status == "queued" || t.Status == "waiting") {
				add(t.NextAt)
				add(t.CheckAt)
			}
		}
		st.Ideas.mu.Unlock()
	} else {
		st.mu.RLock()
		for _, j := range st.schedules {
			if j.Status == "active" && j.NextRunAt != nil && !running(j) {
				add(*j.NextRunAt)
			}
		}
		st.mu.RUnlock()
	}
	heap.Init(&d)
	return d[0]
}
