# Deployment Architecture

> **Note**: 发版的构建与部署步骤（如何 cut a release）见 [`../release/`](../release/README.md)。本文聚焦**运行时部署与排障**：拓扑、Nginx、systemd、Docker、端口、监控、故障排除。
>
> Deployment configuration templates are tracked in [`deploy/`](../../deploy/) (Nginx: `deploy/nginx/solo-relay.conf`, Systemd: `deploy/systemd/solo-relay.service`, env: `deploy/solo-relay.env.example`). Relay is deployed via `make deploy-solo-relay` (scp + systemctl restart). Mobile builds use EAS (Expo Application Services).

## Table of Contents

- [Development Environment](#development-environment)
- [Production Environment](#production-environment)
- [Port Mapping](#port-mapping)
  - [Grafana 远程访问](#grafana-远程访问)
- [Relay 部署](#relay-部署)
- [Systemd Service](#systemd-service)
- [Nginx 配置](#nginx-配置)

## Development Environment

### Local Development

```
┌─────────────────────────────────────┐
│           Dev Machine                │
│  ┌─────────┐    ┌─────────────────┐ │
│  │ App     │───►│ Daemon:17612    │ │
│  │ (Web)   │    │ (Local Dev)     │ │
│  └─────────┘    └─────────────────┘ │
└─────────────────────────────────────┘
```

**Start Commands**:
```bash
# 1. Start Daemon
make run-daemon

# 2. Start Web App
make dev-web

# Or start all at once
make dev
```

### Configuration

**~/.solo/config.json**:
```json
{
  "daemon": {
    "listen": "127.0.0.1:17612",
    "cors": {
      "origins": ["https://solo.up2ai.top", "http://localhost:19000"]
    }
  }
}
```

## Production Environment

### Full Architecture

```
┌─────────────────────────────────────────────────────────┐
│                      Public Internet                     │
│  ┌─────────┐    ┌─────────┐    ┌─────────────────────┐ │
│  │ User    │───►│  Nginx  │───►│ Relay Server:8081   │ │
│  │         │    │ (SSL)   │    │ (Tencent Cloud)     │ │
│  └─────────┘    └─────────┘    └──────────┬──────────┘ │
│                                            │            │
└────────────────────────────────────────────┼────────────┘
                                             │
                              ┌──────────────┼──────────────┐
                              │              │              │
                              ▼              ▼              ▼
                        ┌─────────┐   ┌─────────┐   ┌─────────┐
                        │ Daemon 1│   │ Daemon 2│   │ Daemon N│
                        │ (User A)│   │ (User B)│   │ (User N)│
                        └─────────┘   └─────────┘   └─────────┘
```

### Actual Deployment Info

| Item | Value |
|------|-----|
| **Server** | Tencent Cloud Guangzhou |
| **Hostname** | tencent_gz_6 |
| **Public IP** | 106.52.40.152 |
| **Private IP** | 172.16.0.2 |
| **OS** | Ubuntu 22.04 LTS |
| **Domain** | solo.up2ai.top |
| **SSL Certificate** | Let's Encrypt (Certbot) |

## Port Mapping

| 端口 | 服务 | 监听地址 | 说明 | 访问控制 |
|------|------|----------|------|----------|
| 80 | Nginx | 0.0.0.0 | HTTP 重定向到 HTTPS | 公网开放 |
| 443 | Nginx | 0.0.0.0 | HTTPS + WebSocket 代理 | 公网开放 |
| 8081 | Solo Relay (Go) | 127.0.0.1 | Relay WebSocket 服务 | 仅本机，外部客户端经 Nginx 443 |
| 3000 | Grafana (Snap) | 127.0.0.1 | 监控仪表盘 | 仅本机，远程管理使用 SSH 隧道 |
| 17612 | Daemon | 127.0.0.1 | Daemon 本地服务 | 仅本地 |

生产环境的 Nginx 和 Relay 在同一台服务器上。[Relay 环境配置](../../deploy/solo-relay.env.example)使用 `HOST=127.0.0.1` 和 `PORT=8081`。两个站点的 Relay 上游均使用 `http://127.0.0.1:8081`。App 与 Daemon 通过域名和 `443` 端口连接。

对应的域名解析路径：

```
solo.up2ai.top ──► 106.52.40.152 (腾讯云)
                      │
                      ├──► :443 ──► Nginx (SSL) ──► Relay (127.0.0.1:8081)
                      │
                      └──► :80  ──► Nginx (重定向到 443)
```

### Grafana 远程访问

Snap 版 Grafana 从 `/var/snap/grafana/current/conf/grafana.ini` 读取配置。在 `[server]` 下设置 `http_addr = 127.0.0.1`。修改后执行 `sudo systemctl restart snap.grafana.grafana`。升级或重启后，在服务器上检查两个端口的监听地址和 Grafana 数据库状态。

```bash
sudo ss -lntp '( sport = :8081 or sport = :3000 )'
curl -fsS http://127.0.0.1:3000/api/health
```

两个端口都应仅监听 `127.0.0.1`，Grafana 应返回 `"database":"ok"`。远程查看仪表盘时，在本机运行以下命令并保持终端打开。

```bash
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:13000:127.0.0.1:3000 tencent_gz_6
```

在浏览器打开 [Grafana 登录页](http://127.0.0.1:13000/login)。使用完毕后在终端按 `Ctrl+C` 关闭隧道。

## Relay 部署

### 二进制部署

> 完整的构建与部署步骤（含验证、回滚、加固迁移）见 [`../release/relay.md`](../release/relay.md)。此处仅说明运行时服务配置。

**构建与部署**（摘要）:
```bash
make solo-relay-linux-amd64   # 构建 → output/linux/solo-relay
make deploy-solo-relay        # scp 二进制（保留 .prev 备份）+ systemctl restart，不推送 unit
```

### Systemd Service

生产使用仓库中的 [systemd 服务定义](../../deploy/systemd/solo-relay.service)。日常部署只替换二进制并重启。首次部署和修改 unit 时，按[加固迁移](../release/relay.md#加固迁移)准备账户、配置和日志权限。

- **部署账户**管理 `/opt/solo-relay` 下的程序和备份。systemd 读取由 root 管理的 `/opt/solo-relay/solo-relay.env`。
- **运行账户**为 `solo-relay:solo-relay`，无交互登录或 sudo 权限。服务启用 `NoNewPrivileges` 和 `ProtectSystem=strict`，Linux 能力集为空。
- **访问日志**写入 `/var/log/solo-relay/access.log`，目录权限为 `0750`，文件权限为 `0640`。[日志轮转](../../deploy/logstats/logrotate.d/solo-relay-access)以同一低权限账户执行。

**启动服务**:
```bash
sudo systemctl enable solo-relay
sudo systemctl start solo-relay
sudo systemctl status solo-relay
```

### Docker 部署

**Dockerfile**:
```dockerfile
FROM golang:1.25-alpine AS builder
WORKDIR /app
COPY . .
RUN go build -o solo-relay ./relay-go/cmd/relay

FROM alpine:latest
RUN apk --no-cache add ca-certificates
WORKDIR /root/
COPY --from=builder /app/solo-relay .
CMD ["./solo-relay"]
```

**构建**:
```bash
docker build -t solo-relay:latest .
```

**运行**:
```bash
docker run -d \
  -p 8080:8080 \
  -e PORT=8080 \
  -e HOST=0.0.0.0 \
  -e MAX_BUFFER=200 \
  --name solo-relay \
  solo-relay:latest
```

## Nginx 配置

### 实际配置 (solo.up2ai.top)

```nginx
# /etc/nginx/sites-enabled/solo.up2ai.top

# HTTP 重定向到 HTTPS
server {
    listen 80;
    server_name solo.up2ai.top;
    return 301 https://$server_name$request_uri;
}

# HTTPS + WebSocket
server {
    listen 443 ssl;
    server_name solo.up2ai.top;
    
    # Let's Encrypt SSL
    ssl_certificate /etc/letsencrypt/live/solo.up2ai.top/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/solo.up2ai.top/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;

    # 所有请求代理到 Relay
    location / {
        proxy_pass http://127.0.0.1:8081;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;

        # WebSocket 长连接：必须显式抬高超时，否则 nginx 默认 60s
        # 会回收空闲的下行连接，导致 App 连接间歇性断开。
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
        proxy_buffering off;
    }
}
```

### 通用配置模板

```nginx
upstream solo_relay {
    server 127.0.0.1:8080;
    keepalive 32;
}

server {
    listen 80;
    server_name relay.example.com;
    return 301 https://$server_name$request_uri;
}

server {
    listen 443 ssl http2;
    server_name relay.example.com;
    
    ssl_certificate /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_ciphers HIGH:!aNULL:!MD5;
    
    location / {
        proxy_pass http://solo_relay;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 86400;
        proxy_send_timeout 86400;
    }
    
    location /health {
        proxy_pass http://solo_relay/health;
        access_log off;
    }
}
```

### 负载均衡配置

```nginx
upstream solo_relay_cluster {
    least_conn;
    
    server 10.0.1.10:8080 weight=5;
    server 10.0.1.11:8080 weight=5;
    server 10.0.1.12:8080 backup;
    
    keepalive 32;
}

server {
    listen 443 ssl http2;
    server_name relay.example.com;
    
    location / {
        proxy_pass http://solo_relay_cluster;
        proxy_http_version 1.1;
        
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        
        proxy_read_timeout 86400;
        proxy_send_timeout 86400;
    }
}
```

## Daemon 部署

> **Supervised 运行模型**：Daemon 通常由 `solo-supervisor` 看门狗托管运行（spawn/respawn、退出码契约 42=重启/0=干净停止、崩溃回退），版本二进制放在 `~/.solo/versions/solo-*` 并通过 `current` 指针切换；开发环境用 `make restart` 构建、发布版本并启动 supervisor。详见 [Daemon Supervision](daemon-supervision.md)。

### 本地部署

**Systemd 服务** (`~/.config/systemd/user/solo.service`):
```ini
[Unit]
Description=Solo Daemon
After=network.target

[Service]
Type=simple
ExecStart=%h/.solo/bin/solo
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
```

**启动**:
```bash
systemctl --user enable solo
systemctl --user start solo
systemctl --user status solo
```

### 配置 Relay 连接

```bash
# 使用 Makefile
make use-solo-relay

# 或手动配置
cat > ~/.solo/config.json << 'EOF'
{
  "daemon": {
    "relay": {
      "enabled": true,
      "endpoint": "solo.up2ai.top:443",
      "publicEndpoint": "solo.up2ai.top:443"
    }
  }
}
EOF
```

## Pairing Link 配置

### 完整配置示例

**~/.solo/config.json**:
```json
{
  "daemon": {
    "listen": "127.0.0.1:17612",
    "hostnames": ["localhost"],
    "cors": {
      "origins": ["http://localhost:19000"]
    },
    "relay": {
      "enabled": true,
      "endpoint": "solo.up2ai.top:443",
      "publicEndpoint": "solo.up2ai.top:443"
    }
  }
}
```

### 配置说明

| 配置项 | 示例值 | 说明 |
|--------|--------|------|
| `relay.enabled` | `true` | 是否启用 Relay |
| `relay.endpoint` | `solo.up2ai.top:443` | Relay 连接地址 (Daemon → Relay) |
| `relay.publicEndpoint` | `solo.up2ai.top:443` | Relay 公网地址 (用于 Pairing Link) |
| `app.baseUrl` | `https://solo.up2ai.top` | 前端应用地址 (用于生成 Pairing Link) |

### 配置注意事项

> **安全说明**: `cors.origins` 为空列表时，所有携带 Origin 头的 WebSocket 请求将被拒绝（fail-closed）。生产环境必须显式配置允许的来源。

`relay.endpoint` 使用域名和 `443` 端口。Nginx 负责 TLS 终止并代理到 Relay。直接连接 `IP:8081` 会绕过 HTTPS/WSS 入口，可能出现[握手超时](#app-扫码连接超时-handshaketimeout)。

### 生成 Pairing Link

```bash
# 确保 Relay 已启用
solo pair

# 输出 Pairing Link 和 QR Code
# https://solo.up2ai.top/#offer=eyJ2IjoyLCJzZXJ2ZXJJZCI6...
```

## 环境变量

### Relay

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` | 8080 | 监听端口 |
| `HOST` | 0.0.0.0 | 监听地址 |
| `MAX_BUFFER` | 200 | 最大消息缓冲数 |
| `MAX_CONNS` | 10000 | 最大并发连接数 |
| `LOG_LEVEL` | info | 日志级别 |
| `ALLOWED_ORIGINS` | `https://solo.up2ai.top,http://localhost:19000` | CORS 白名单（空值拒绝所有非空 Origin） |

### Daemon

| 变量 | 说明 |
|------|------|
| `SOLO_HOME` | Solo 数据目录 (~/.solo) |
| `APP_VARIANT` | 应用变体 (development/production) |
| `SOLO_ENABLE_MOCK_PROVIDER` | 启用 Mock Provider |

## 监控和日志

### Relay 监控

**指标端点**: `/metrics`

**Prometheus 配置**:
```yaml
scrape_configs:
  - job_name: 'solo-relay'
    static_configs:
      - targets: ['relay.example.com:8080']
```

### 日志查看

```bash
# Relay 日志
sudo journalctl -u solo-relay -f

# Daemon 日志
# 本地日志文件
tail -f ~/.solo/logs/daemon.log

# 或使用 systemd
journalctl --user -u solo -f
```

### 健康检查

```bash
# Relay 健康检查 (服务器本地)
curl http://127.0.0.1:8081/health

# Relay 健康检查 (公网, 通过 Nginx)
curl https://solo.up2ai.top/health
```

**响应示例**:
```json
{
  "status": "ok",
  "sessions": 1,
  "connections": 1,
  "version": "relay-go-v2"
}
```

判断 Daemon 是否在线：`sessions: 0` 表示 Daemon 未连接到 Relay，`sessions: 1` 表示已连接。

```bash
# Daemon 健康检查
curl http://localhost:17612/api/health
# {"status":"ok","timestamp":"2026-05-19T18:31:48Z"}

# 检查 Daemon 到 Relay 的网络连接
lsof -p $(pgrep solo) | grep -E 'solo.up2ai|443'
# 预期: ... TCP 192.168.x.x:xxxxx->solo.up2ai.top:https (ESTABLISHED)
```

## 备份和恢复

### 备份

```bash
# 备份 Solo 数据
tar czf solo-backup-$(date +%Y%m%d).tar.gz ~/.solo/
```

### 恢复

```bash
# 恢复 Solo 数据
tar xzf solo-backup-20240101.tar.gz -C ~/
```

## 故障排除

### Relay 无法启动

1. 检查端口占用
   ```bash
   sudo lsof -i :8081
   ```

2. 检查权限
   ```bash
   ls -la /opt/solo-relay/solo-relay
   ```

3. 查看日志
   ```bash
   sudo journalctl -u solo-relay --no-pager | tail -50
   ```

### Daemon 无法连接 Relay

1. 检查网络连通性
   ```bash
   telnet relay.example.com 8080
   ```

2. 检查配置
   ```bash
   cat ~/.solo/config.json
   ```

3. 查看 Daemon 日志
   ```bash
   tail -f /tmp/solo-daemon.log
   ```

### WebSocket 连接失败

1. 检查 Nginx 配置
   ```bash
   nginx -t
   ```

2. 检查防火墙
   ```bash
   sudo iptables -L | grep 8080
   ```

3. 测试 WebSocket
   ```bash
   wscat -c wss://relay.example.com/ws?serverId=test&role=client
   ```

### App 扫码连接超时 (HandshakeTimeout)

**症状**: App 扫描二维码后，连接约 10 秒后超时断开。

**原因**: Daemon 的 Relay 配置使用了直接 IP + 8081 端口。Relay 只接受来自服务器本机的连接，远程客户端需要通过 Nginx 的 TLS 入口访问。

**错误配置**:
```json
{
  "daemon": {
    "relay": {
      "endpoint": "106.52.40.152:8081"
    }
  }
}
```

**正确配置** (域名 + 443 端口):
```json
{
  "daemon": {
    "relay": {
      "endpoint": "solo.up2ai.top:443",
      "publicEndpoint": "solo.up2ai.top:443"
    }
  }
}
```

**修复步骤**:
1. 修改 `~/.solo/config.json`，将 `endpoint` 和扫码使用的 `publicEndpoint` 均设为 `solo.up2ai.top:443`
2. 按[当前部署方式](../release/daemon.md)重启 Daemon。若 App 保存了旧的 `IP:8081` 地址，再用新二维码配对。
3. 验证 Relay 连接状态
   ```bash
   ssh tencent_gz_6 "curl -s http://127.0.0.1:8081/health"
   # {"connections":1,"sessions":1,...}  ✅ Daemon 已连接
   # {"connections":0,"sessions":0,...}  ❌ Daemon 未连接
   ```
