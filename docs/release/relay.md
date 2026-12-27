# Relay 发版（solo-relay）

Go WebSocket Relay 由 systemd 管理，客户端通过 Nginx 的 HTTPS/WSS 入口连接。拓扑和排障见[运行时部署](../architecture/deployment.md)。

## 生产配置

| 项目 | 当前设置 |
|------|----------|
| 服务账户 | `solo-relay:solo-relay`，密码锁定，无登录 shell、附加组或 sudo 权限 |
| 程序 | `/opt/solo-relay/solo-relay`，部署账户管理，目录和程序均为 `0755` |
| 服务定义 | [solo-relay.service](../../deploy/systemd/solo-relay.service)，安装在 `/etc/systemd/system/`，归 `root:root`，模式 `0644` |
| 环境文件 | `/opt/solo-relay/solo-relay.env`，由 systemd 读取，归 `root:root`，模式 `0600` |
| 监听 | 仅监听 `127.0.0.1:8081`，同机 Nginx 通过 `443` 提供 HTTPS/WSS 入口 |
| 日志 | `/var/log/solo-relay/` 为 `0750`，`access.log` 为 `0640`，归服务账户 |

服务进程不能改写程序、环境文件或服务定义。systemd 禁止提权、清空 Linux 能力集，保护用户主目录和系统文件，为 Relay 提供独立的临时目录和可写的日志目录。

## 构建和部署

在仓库根目录使用部署账户对应的 SSH 配置。重启会短暂断开 WebSocket，发版前先记录健康检查中的会话数。

```bash
ssh tencent_gz_6 'curl -fsS http://127.0.0.1:8081/health'
make deploy-solo-relay
```

该目标构建 Linux AMD64 二进制，上传到部署目录下的 `solo-relay.new`，设置执行权限，备份现有程序为 `solo-relay.prev`，再通过重命名替换程序并重启。它保留已安装的 unit、环境文件和日志轮转配置。同一主机一次只执行一次部署。

单独构建可用 `make solo-relay-linux-amd64`（产物在 `output/linux/solo-relay`）或 `make solo-relay`（本机）。Relay 版本由 [server.go](../../relay-go/internal/relay/server.go) 的 `version` 常量决定，详见[版本管理](versioning.md)。

## 验证

```bash
ssh tencent_gz_6 '
  systemctl show solo-relay -p User -p Group -p ActiveState -p NRestarts
  pid=$(systemctl show solo-relay -p MainPID --value)
  ps -p "$pid" -o user,group,comm
  sudo grep -E "^(CapEff|CapBnd|NoNewPrivs):" "/proc/$pid/status"
  sudo -l -U solo-relay
  sudo ss -lntp "sport = :8081"
  curl -fsS http://127.0.0.1:8081/health
  sudo stat -c "%U:%G %a %n" /var/log/solo-relay{,/access.log}
  sudo logrotate -d /etc/logrotate.d/solo-relay-access
'
curl -fsS https://solo.up2ai.top/health
```

检查实际进程用户和组均为 `solo-relay`，`CapEff`、`CapBnd` 全零，`NoNewPrivs` 为 `1`，sudo 明确拒绝授权。确认 `8081` 只监听 `127.0.0.1`。内外健康检查均应返回 `status=ok`。等待 Daemon 重连并对照发版前的 `sessions`，必要时在客户端核对主机列表。

## 回滚

二进制发布失败时，先确认备份可用，再用同目录的临时文件替换运行中的程序。随后重复验证。

```bash
ssh tencent_gz_6 '
  set -e
  cd /opt/solo-relay
  test -s solo-relay.prev
  install -m 0755 solo-relay.prev solo-relay.rollback
  mv -f solo-relay.rollback solo-relay
  sudo systemctl restart solo-relay
'
```

变更服务配置前，另行备份 unit、环境文件、轮转规则和日志权限。若配置变更失败，恢复匹配的整组配置和权限，再执行 `sudo systemctl daemon-reload` 和 `sudo systemctl restart solo-relay`。二进制备份只覆盖程序本身。

## 加固迁移

以下步骤适用于首次部署或迁移旧主机。已有生产主机日常发版可直接使用上面的部署命令。

1. 在服务器上检查 `id solo-relay`。账户不存在时创建独立的系统用户和同名组。检查 `sudo -l -U solo-relay`，确保没有 sudo 授权。

   ```bash
   sudo useradd --system --user-group --no-create-home --home-dir /nonexistent \
     --shell /usr/sbin/nologin solo-relay
   ```

2. 由部署账户持有 `/opt/solo-relay` 和程序，保留服务账户的读取及执行权限。新主机先准备好可执行文件。不要将部署目录交给服务账户。
3. 同机部署时，按[环境示例](../../deploy/solo-relay.env.example)设置 `HOST=127.0.0.1`、`PORT=8081`，保留现有允许的来源和日志路径。切换前将所有相关的 [Nginx 上游](../../deploy/nginx/solo-relay.conf)指向 `http://127.0.0.1:8081`，执行 `sudo nginx -t && sudo systemctl reload nginx` 并验证公网入口。
4. 备份旧配置后，在服务器上从已审核的部署文件目录执行以下命令。这里的 `solo-relay.env` 是上一步准备的实际配置。

   ```bash
   sudo install -o root -g root -m 0600 solo-relay.env /opt/solo-relay/solo-relay.env
   sudo install -o root -g root -m 0644 systemd/solo-relay.service /etc/systemd/system/
   sudo install -o root -g root -m 0644 logstats/logrotate.d/solo-relay-access /etc/logrotate.d/
   sudo systemd-analyze verify /etc/systemd/system/solo-relay.service
   sudo logrotate -d /etc/logrotate.d/solo-relay-access
   ```

5. 迁移旧日志时先确认目录中只有 Relay 的普通日志文件，排除软链接和硬链接。将目录和文件交给 `solo-relay:solo-relay`，目录设为 `0750`，文件设为 `0640`。新主机由 systemd 创建日志目录。[轮转规则](../../deploy/logstats/logrotate.d/solo-relay-access) 使用服务账户执行 `copytruncate`，保留正在写入的文件及其权限。
6. 执行 `sudo systemctl daemon-reload`、`sudo systemctl enable solo-relay` 和 `sudo systemctl restart solo-relay`，按上文验证进程权限、健康状态和重连结果。
