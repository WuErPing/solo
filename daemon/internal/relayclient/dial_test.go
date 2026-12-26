package relayclient

import (
	"context"
	"errors"
	"net"
	"testing"
)

func TestRelayDialFallback(t *testing.T) {
	for _, tc := range []struct {
		name     string
		first    error
		fallback string
		want     int
	}{
		{"healthy", nil, "192.0.2.10", 1},
		{"dns", &net.DNSError{IsNotFound: true}, "192.0.2.10", 2},
		{"deadline", context.DeadlineExceeded, "192.0.2.10", 2},
		{"refused", errors.New("refused"), "192.0.2.10", 1},
		{"invalid", &net.DNSError{}, "host.example", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls []string
			dial := func(ctx context.Context, network, addr string) (net.Conn, error) {
				calls = append(calls, addr)
				if len(calls) == 1 {
					return nil, tc.first
				}
				if addr != "192.0.2.10:443" {
					t.Fatal(addr)
				}
				return nil, nil
			}
			_, err := dialWithFallback(context.Background(), "tcp", "relay.example:443", tc.fallback, dial)
			if len(calls) != tc.want || calls[0] != "relay.example:443" || (tc.want == 2 && err != nil) {
				t.Fatalf("calls %v err %v", calls, err)
			}
		})
	}
}
