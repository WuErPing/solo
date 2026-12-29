package automation

import (
	"testing"
	"testing/synctest"
	"time"
)

func TestHeartbeatDoesNotMaskStalledProvider(t *testing.T) {
	dir := t.TempDir()
	synctest.Test(t, func(t *testing.T) {
		ctx := startTelemetry(t.Context(), dir)
		Report(ctx, "executing")
		ProviderEvent(ctx, new(true))
		ProviderEvent(ctx, nil)
		time.Sleep(3 * time.Minute)
		synctest.Wait()
		a := ReadActivity(dir)
		if a == nil || a.Phase != "waiting for background" || a.HeartbeatAt == a.ProgressAt || a.ProviderAt == "" {
			t.Fatal(a)
		}
		CheckHealth(a, time.Now(), time.Minute)
		if a.Warning == "" || ctx.Err() != nil {
			t.Fatal("waiting must alert without canceling", a)
		}
		ProviderEvent(ctx, new(false))
		finishTelemetry(ctx)
		a = ReadActivity(dir)
		CheckHealth(a, time.Now(), time.Minute)
		if a.Warning != "" || a.Phase != "executing" {
			t.Fatal("progress did not clear warning", a)
		}
		ctx = startTelemetry(t.Context(), dir)
		Report(ctx, "recovering")
		finishTelemetry(ctx)
		if a = ReadActivity(dir); a.Recoveries != 1 || len(a.Events) < 4 {
			t.Fatal("lost timeline", a)
		}
	})
}
