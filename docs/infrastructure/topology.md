# Deployment Topology

> Physical facts about where Solo runs. These constrain architecture decisions
> (e.g., single-relay bottleneck, no K8s orchestration, Tencent Cloud security groups).

## Production

```
Solo App ── WSS ──┐
                  ├──► solo.up2ai.top:443 (Nginx) ──► 127.0.0.1:8081 (Solo Relay)
Daemons ─── WSS ──┘
                       solo.up2ai.top:80  (HTTP)  ──► HTTPS redirect

Admin browser ──► 127.0.0.1:13000 ── SSH tunnel ──► 127.0.0.1:3000 (Grafana)
```

## Server Inventory

| Role | Host | Provider | OS | Notes |
|------|------|----------|-----|-------|
| Relay + Nginx | tencent_gz_6 (106.52.40.152 / 172.16.0.2) | Tencent Cloud Guangzhou | Ubuntu 22.04 LTS | Single instance, no LB |

## Network Constraints

- Relay listens on `127.0.0.1:8081`. Both Nginx sites use that IPv4 loopback address for the Relay upstream.
- Grafana listens on `127.0.0.1:3000`. For remote administration, use the [SSH tunnel](../architecture/deployment.md#grafana-远程访问).
- Daemon → Relay is an **outbound** WebSocket from user machines; no inbound ports required on daemon hosts.
- E2EE (X25519 + XSalsa20-Poly1305) means Relay cannot inspect payload.

## DNS

| Record | Value | TTL |
|--------|-------|-----|
| solo.up2ai.top | 106.52.40.152 | — |

## SSL

- Provider: Let's Encrypt (Certbot auto-renew)
- Protocols: TLSv1.2, TLSv1.3
- Cert path: `/etc/letsencrypt/live/solo.up2ai.top/`

## Daemon Hosts (user-side)

- Listen: `127.0.0.1:17612` (localhost only)
- Data dir: `~/.solo/` (also holds `versions/` with switchable `solo-*` builds and a `current` pointer)
- Service: primarily **solo-supervisor** (watchdog that spawns/respawns the daemon; owns `~/.solo/solo.pid` and `~/.solo/logs/daemon.log`); alternatively user-level systemd (`~/.config/systemd/user/solo.service`) or foreground process
