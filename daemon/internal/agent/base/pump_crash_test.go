package base

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"github.com/WuErPing/solo/protocol"
)

func TestEventPump_ReadFailureIsNotCrash(t *testing.T) {
	for _, tc := range []struct {
		name   string
		reader io.Reader
		want   string
	}{
		{"oversize", strings.NewReader(strings.Repeat("x", maxEventBytes+1)), "16 MiB"},
		{"read", iotest.ErrReader(io.ErrUnexpectedEOF), "unexpected EOF"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			logger := slog.New(slog.DiscardHandler)
			dispatcher := NewCallbackDispatcher(logger)
			var events []interface{}
			dispatcher.Subscribe(func(event interface{}) { events = append(events, event) })
			pump := NewEventPump(logger, dispatcher)
			pump.SetProvider("codex")
			_, err := pump.RunBlocking(t.Context(), tc.reader, &pumpNoopTranslator{}, nil)
			if err == nil || errors.Is(err, ErrProviderCrashed) || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected read failure containing %q, got %v", tc.want, err)
			}
			if len(events) != 1 {
				t.Fatalf("expected one failure event, got %d", len(events))
			}
			failed, ok := events[0].(AgentStreamEvent).Event.(protocol.TurnFailedStreamEvent)
			if !ok || failed.Provider != "codex" || failed.Error != err.Error() {
				t.Errorf("unexpected failure event: %+v", failed)
			}
		})
	}
}

// TestEventPump_StreamEndBeforeTerminal_WrapsCrash verifies that when the
// provider stream hits EOF without a terminal event (i.e. the subprocess died
// mid-turn), the returned error wraps ErrProviderCrashed so upstream crash
// recovery can detect it via errors.Is.
func TestEventPump_StreamEndBeforeTerminal_WrapsCrash(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	pump := NewEventPump(logger, nil)

	_, err := pump.RunBlocking(context.Background(), strings.NewReader("{\"partial\":true}\n"), &pumpNoopTranslator{}, nil)
	if err == nil {
		t.Fatal("expected error when stream ends before terminal state")
	}
	if !errors.Is(err, ErrProviderCrashed) {
		t.Fatalf("err = %v, want wrapped ErrProviderCrashed", err)
	}
}

// TestEventPump_ContextCancel_NotCrash verifies that a cancelled turn is not
// misclassified as a provider crash.
func TestEventPump_ContextCancel_NotCrash(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	pump := NewEventPump(logger, nil)

	pr, _ := io.Pipe() // hangs until ctx cancel closes it
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errCh := make(chan error, 1)
	go func() {
		_, err := pump.RunBlocking(ctx, pr, &pumpNoopTranslator{}, nil)
		errCh <- err
	}()

	time.Sleep(20 * time.Millisecond)
	cancel()

	select {
	case err := <-errCh:
		if errors.Is(err, ErrProviderCrashed) {
			t.Fatalf("canceled turn misclassified as crash: %v", err)
		}
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("err = %v, want context.Canceled", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("pump did not return after context cancel")
	}
}
