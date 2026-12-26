package relayclient

import (
	"context"
	"errors"
	"net"
	"time"

	"github.com/gorilla/websocket"
)

// SetFallbackIP configures a locally supplied address before Start. Only the
// TCP destination changes. TLS and HTTP still use the configured relay name.
func (c *Client) SetFallbackIP(ip string) {
	if c.wsScheme() == "wss" && net.ParseIP(ip) != nil {
		c.fallbackIP = ip
	}
}

func (c *Client) dialer() *websocket.Dialer {
	d := &websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	if c.fallbackIP != "" {
		d.NetDialContext = func(ctx context.Context, network, address string) (net.Conn, error) {
			return dialWithFallback(ctx, network, address, c.fallbackIP, (&net.Dialer{}).DialContext)
		}
	}
	return d
}

func dialWithFallback(ctx context.Context, network, address, ip string, dial func(context.Context, string, string) (net.Conn, error)) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil || port != "443" || net.ParseIP(host) != nil || net.ParseIP(ip) == nil {
		return dial(ctx, network, address)
	}
	first, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	conn, err := dial(first, network, address)
	cancel()
	var dns *net.DNSError
	if err == nil || ctx.Err() != nil || (!errors.As(err, &dns) && !errors.Is(err, context.DeadlineExceeded)) {
		return conn, err
	}
	conn, other := dial(ctx, network, net.JoinHostPort(ip, port))
	if other != nil {
		return nil, errors.Join(err, other)
	}
	return conn, nil
}
