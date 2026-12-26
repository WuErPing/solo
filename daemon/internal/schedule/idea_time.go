package schedule

import (
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/WuErPing/solo/protocol"
)

func validatePlan(p protocol.IdeaPlan) error {
	if p.Provider != "auto" && p.Provider != "kimi" && p.Provider != "codex" {
		return errors.New("choose Auto, Kimi or Codex")
	}
	if p.Reserve < 0 || p.Reserve >= 100 {
		return errors.New("reserve must be 0–99%")
	}
	if !filepath.IsAbs(p.Cwd) {
		return errors.New("enter an absolute project path on this host")
	}
	if info, err := os.Stat(p.Cwd); err != nil || !info.IsDir() {
		return errors.New("project directory not found on this host")
	}
	if p.Repeat != "once" && p.Repeat != "daily" && p.Repeat != "weekdays" && p.Repeat != "weekly" {
		return errors.New("invalid repeat option")
	}
	if p.Zone == "" || p.Zone == "Local" {
		return errors.New("select a time zone")
	}
	for _, v := range []string{p.Start, p.End} {
		if _, err := time.Parse("15:04", v); err != nil || len(v) != 5 {
			return errors.New("use HH:mm for start and end times")
		}
	}
	if p.Start == p.End {
		return errors.New("choose a different end time")
	}
	return nil
}

// nextIdeaStart returns a single future occurrence, skipping missed dates. Derive
// each occurrence from the local calendar, not a fixed number of elapsed hours.
func nextIdeaStart(p protocol.IdeaPlan, after time.Time) (time.Time, error) {
	loc, err := time.LoadLocation(p.Zone)
	if err != nil {
		return time.Time{}, errors.New("unknown time zone")
	}
	day, err := time.Parse("2006-01-02", p.Date)
	if err != nil {
		return time.Time{}, errors.New("enter a valid date in YYYY-MM-DD format")
	}
	weekday := day.Weekday()
	today, _ := time.Parse("2006-01-02", after.In(loc).Format("2006-01-02"))
	if p.Repeat != "once" && today.After(day) {
		day = today
	}
	for n := 0; n < 16; n++ {
		date := day.AddDate(0, 0, n)
		if p.Repeat == "once" && n > 0 {
			break
		}
		if p.Repeat == "weekdays" && (date.Weekday() == time.Saturday || date.Weekday() == time.Sunday) {
			continue
		}
		if p.Repeat == "weekly" && date.Weekday() != weekday {
			continue
		}
		const layout = "2006-01-02 15:04"
		wall := date.Format("2006-01-02") + " " + p.Start
		t, err := time.ParseInLocation(layout, wall, loc)
		if err == nil && t.After(after) && t.Format(layout) == wall && t.Year() <= 9999 {
			if _, err := ideaEnd(p, t); err == nil {
				return t, nil
			}
		}
	}
	return time.Time{}, errors.New("choose a valid future start time")
}

func ideaEnd(p protocol.IdeaPlan, start time.Time) (time.Time, error) {
	loc, err := time.LoadLocation(p.Zone)
	if err != nil {
		return time.Time{}, err
	}
	day := start.In(loc)
	if p.End < p.Start {
		day = day.AddDate(0, 0, 1)
	}
	const layout = "2006-01-02 15:04"
	wall := day.Format("2006-01-02") + " " + p.End
	end, err := time.ParseInLocation(layout, wall, loc)
	if err != nil || end.Format(layout) != wall || !end.After(start) || end.Year() > 9999 {
		return time.Time{}, errors.New("invalid end time in this time zone")
	}
	return end, nil
}

func stamp(t time.Time) string { return t.UTC().Format(time.RFC3339) }
