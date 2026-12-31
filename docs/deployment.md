# Aeris 单实例托管

[Aeris](../README.md) · [文档目录](README.md) · [配置](#一次性配置) · [启动](#检查并启动) · [验收](#上线验收和监控) · [备份](#在线备份) · [恢复](#隔离恢复演练) · [回滚](#升级与回滚)

在一台 Linux 主机上用 Docker Compose 运行 Aeris。准备独立的 HTTPS 域名，以下用 `webmail.example.com` 举例。若只在自己的电脑上收发邮件，见[本机启动](setup.md#本机启动)。

```mermaid
flowchart LR
    browser["浏览器"] -->|HTTPS| proxy["Caddy"]
    proxy -->|5173| app["Aeris · Node.js 24"]
    app --> db[("本机 SQLite")]
    app -->|IMAP / SMTP| mail["邮箱服务商或 mailcow"]
```

**只运行一个应用实例。** 会话和活动连接保存在内存中，重启后用户需重新登录。数据库保存在本地卷，邮件原件由上游保存。自建 [mailcow](mailcow.md) 时，使用另一个主机名（如 `mail.example.com`），两边分别部署和备份。

## 准备主机

| 项目 | 上线前确认 |
| --- | --- |
| 主机 | 安装 Docker Engine、Compose v2、OpenSSL 和 curl。运维账户需有 Docker 权限和下文目录的写权限。限制主机、Docker 与备份访问，启用磁盘加密，校准时钟 |
| 入站 | DNS 的 A 记录及启用的 AAAA 记录直指主机。只有 Caddy 发布 TCP 80、443 和 UDP 443。**不要发布 5173**。[Caddy 自动申请和续期证书](https://caddyserver.com/docs/automatic-https)，将 HTTP 重定向到 HTTPS |
| 反向代理 | [Caddy](../deploy/Caddyfile) 直接接收请求，匹配 Host 并重写[来源地址和协议](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#headers)。若前置 CDN 或负载均衡器，须重新配置可信代理链并验证限流 |
| 出站 | 允许必要的 DNS、HTTPS、IMAP 993 和 SMTP 465/587。确认云主机能连接选定服务商，勿向 Compose 网络加入无关容器 |

## 一次性配置

在项目根目录执行。以下命令首次创建 [JSON 配置](../config/aeris.config.example.json)、[环境文件](../config/.env.example)和 32 字节随机主密钥。已有站点请编辑原文件。

> [!IMPORTANT]
> 请把主密钥单独备份到密钥保管系统。丢失密钥将无法解密旧数据，直接换值会导致启动失败。

```sh
(
  set -euC
  umask 077
  install -d -m 700 /etc/aeris
  test ! -e /etc/aeris/aeris.env
  test ! -e /etc/aeris/aeris.config.json
  key=$(openssl rand -base64 32)
  cat config/aeris.config.example.json > /etc/aeris/aeris.config.json
  {
    cat <<'ENV'
AERIS_PUBLIC_ORIGIN=https://webmail.example.com
AERIS_CONFIG_FILE=/etc/aeris/aeris.config.json
AERIS_GOOGLE_CLIENT_ID=
AERIS_GOOGLE_CLIENT_SECRET=
AERIS_MICROSOFT_CLIENT_ID=
AERIS_MICROSOFT_CLIENT_SECRET=
AERIS_ADMIN_KEY=
AERIS_MAILCOW_ADMIN_KEY=
AERIS_MAILCOW_RECOVERY_KEY=
AERIS_MAILCOW_API_KEY=
AERIS_INVITE_CODE=
ENV
    printf 'AERIS_MASTER_KEY=%s\n' "$key"
  } > /etc/aeris/aeris.env
)
```

用受控编辑器修改 `/etc/aeris/aeris.env`，权限保持 `0600`。

- **站点地址**　把 `AERIS_PUBLIC_ORIGIN` 改为实际 HTTPS 来源，使用小写域名与默认 443 端口，不写路径、端口号或结尾斜杠。应用会在容器内监听 `0.0.0.0:5173`。
- **数据与配置**　Compose 将 `AERIS_DATA_DIR` 指向持久卷，按宿主机的 `AERIS_CONFIG_FILE` 只读挂载配置。请保留独立路径，省略时会挂载仅开放手动绑定且允许自定义服务器的示例模板。
- **密钥**　非空环境变量覆盖 JSON 凭据，托管模式不读取 `.env.local`。含 `$` 的值用单引号包住，执行前清除终端中的同名变量，避免[覆盖文件值](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/)。需要[站长后台](admin.md#正式启用)时另设 `AERIS_ADMIN_KEY`。

### 决定哪些邮箱可以登录

编辑 `/etc/aeris/aeris.config.json`。顶层 `login` 的四项都要填布尔值，至少启用一项，不添加 `enabled` 字段。下例只允许已存在的自有域名邮箱登录。请替换域名和收发主机，其他组合见[登录配置](setup.md#配置登录入口)。

```json
{
  "login": { "domain": true, "google": false, "microsoft": false, "imap": false },
  "domain": {
    "name": "example.com",
    "imap": { "host": "mail.example.com", "port": 993 },
    "smtp": { "host": "mail.example.com", "port": 587 },
    "registration": "closed"
  }
}
```

| 登录入口 | 需要配置 |
| --- | --- |
| `login.domain` | 按上例填写域名、IMAP 和 SMTP，外部预设不能重复该域名。可按 [mailcow 指南](mailcow.md)单独启用站内改密或开户 |
| `login.google`、`login.microsoft` | 分别登记 [Web 回调和应用凭据](oauth.md)。只开放 OAuth 时关闭 `domain` 和 `imap` 两个入口，可保留预设 |
| `login.imap` | 仅允许预设时，设 `external.allowCustom` 为 `false`，并在 `external.presets` 保留至少一个域名和收发参数。设为 `true` 时，首次绑定须同域或完整匹配预设，之后可凭 Aeris 密码和新授权码改用其他公网服务器 |

**自有域名**　注册默认关闭。启用 mailcow 注册需 `AERIS_MAILCOW_API_KEY`，按初始策略，**未设邀请码会公开注册**。请核对[注册策略](admin.md#注册策略)。[密码找回](mailcow.md#自有邮箱密码找回)默认开启，需配置 `domain.mailcow.origin` 和独立的 `AERIS_MAILCOW_RECOVERY_KEY`。缺少恢复密钥不影响登录，设 `domain.passwordRecovery` 为 `disabled` 可关闭找回。

**接入限制**　禁用某个 OAuth 入口也会阻止该入口绑定的账户用 Aeris 密码登录。若允许手动绑定，用户仍可能用同一服务商的授权码接入。请一并检查预设、自定义权限和 OAuth 应用受众。

## 检查并启动

### 1. 验证配置

在项目根目录**选择一种方式**，后续命令在同一终端沿用所选函数。只有应用容器接收主密钥、登录配置和 mailcow 凭据。请勿输出完整的 `docker compose config`、容器环境或调试转储。

**使用发布镜像**　适用于 Linux x86-64，建议使用 Compose 2.24.4 或更高版本。使用与目标版本配套的 Compose 文件和 Caddyfile。在 `/etc/aeris/aeris.env` 中设置 `AERIS_IMAGE`，从 [GitHub Releases](https://github.com/YumeGod/Aeris/releases) 复制完整镜像引用。

- 推荐固定摘要，如 `ghcr.io/yumegod/aeris@sha256:<64 位摘要>`。也可指定完整版本，如标签 `v1.2.3` 对应 `ghcr.io/yumegod/aeris:1.2.3`。示例版本仅说明格式，不提供 `latest`。
- [镜像覆盖文件](../deploy/compose.release.yaml)用 [Compose 的 `!reset`](https://docs.docker.com/reference/compose-file/merge/#reset-value) 移除源码构建。请保留两个 `-f` 参数及顺序，缺少镜像引用时配置检查会失败。发布规则见[版本发布](release.md)。

```sh
aeris_compose() {
  docker compose -f compose.yaml -f deploy/compose.release.yaml --env-file /etc/aeris/aeris.env "$@"
}
aeris_prepare_image() {
  aeris_compose "$@" pull app
}
```

**从源码构建**　默认使用仓库的 `compose.yaml`，无需设置 `AERIS_IMAGE`。

```sh
aeris_compose() {
  docker compose --env-file /etc/aeris/aeris.env "$@"
}
aeris_prepare_image() {
  aeris_compose "$@" build --pull app
}
```

**检查并准备镜像**　以下权限命令适用于普通 Linux Docker。使用用户命名空间或 rootless Docker 时，请按实际映射调整属组，确保容器内的 `node` 用户对配置文件可读不可写。

```sh
aeris_compose config --quiet
aeris_compose run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
aeris_prepare_image
node_gid=$(aeris_compose run --rm --no-deps -T app id -g)
chgrp "$node_gid" /etc/aeris/aeris.config.json
chmod 0640 /etc/aeris/aeris.config.json
aeris_compose run --rm --no-deps -T app node server/check-config.mjs
```

最后一条命令与 `npm run config:check` 使用同一脚本，显示生效的登录入口，不输出密钥。真实授权和收发仍需[单独验收](#上线验收和监控)。

### 2. 启动容器

```sh
aeris_compose up -d --wait
aeris_compose ps
```

应用以 `node` 用户运行，根文件系统只读。`mail_data` 挂载到 `/var/lib/aeris`，`caddy_data` 和 `caddy_config` 保存 TLS 材料和配置。限制[卷访问](https://docs.docker.com/engine/storage/volumes/)，不要执行 `down -v` 或将 SQLite 放在共享网络盘。

### 3. 核对权限和连通性

将示例域名换成实际地址。目录和数据库应归 `node` 所有，权限分别为 `0700`、`0600`，两个健康端点都应返回 `ok`。

```sh
aeris_compose exec -T app stat -c '%U %a %n' /var/lib/aeris /var/lib/aeris/aeris.sqlite
origin=https://webmail.example.com
curl -fsS "$origin/healthz"
curl -fsS "$origin/readyz"
```

首次签发证书可能需要等待。未就绪时，依次核对站点地址、登录配置、文件权限、卷归属、磁盘余量和密钥版本。不要删除数据库或放宽到全员可写。

修改登录策略或凭据后，请复查文件权限和配置，再运行 `aeris_compose up -d --force-recreate --wait`，让容器挂载新文件。

## 上线验收和监控

- [ ] **公网入口**　从站点外验证 HTTPS 证书、HTTP 跳转、两个健康端点返回 200，确认 5173 不可直连。检查会话 Cookie 的 `Secure`、`HttpOnly`、`SameSite=Strict` 属性。
- [ ] **邮箱操作**　用两个授权测试邮箱检查登录、收信、附件、草稿同步、账户隔离和退出。确认关闭的登录方式被拒绝，验证首次自定义绑定的同域限制。只在获准时向受控测试邮箱发信。
- [ ] **数据恢复**　重启后应要求重新登录，已保存的数据应仍可读取。完成[备份](#在线备份)和[隔离恢复演练](#隔离恢复演练)。
- [ ] **告警**　从站点外持续探测 `/healthz`（进程存活）和 `/readyz`（应用就绪），连续三次异常通知值班人员。两者都不检测上游服务商。先排查原因，避免反复重启丢失会话。
- [ ] **容量**　监控证书到期、容器重启、CPU、内存、磁盘余量、SQLite 与 WAL 文件增长、备份时间和演练结果。按预计负载压测，核对上游配额。
- [ ] **隐私**　日志仅供运维访问，不记录邮件内容、地址、Cookie、密码、授权码、邀请码、API 密钥、回调查询串或请求体。落实用户准入、滥用处置、数据保留和删除流程。

### 邮件正文与文件夹

保留应用为 `/mail-body.html` 和 `/mail-body.html?images=1` 设置的 CSP 与 `X-Frame-Options: SAMEORIGIN`。这两个地址仅用于同源、无脚本的正文阅读页。主页禁止嵌入，反向代理不要再叠加全站 `DENY`。

普通邮件默认由浏览器直接加载外部 HTTPS 图片，来源可能记录用户的 IP 和打开时间。垃圾邮件、纯文本模式和关闭「自动显示外部图片」的账户不会加载外部图片。

文件夹、垃圾邮件和移动操作使用上游 IMAP。用测试邮箱核对特殊目录映射、全文搜索、移动和恢复、发件副本与密送可见性。只删除空目录。IMAP 的 STATUS 和 DELETE 分两步执行，避免让投递规则同时写入待删目录。

## 在线备份

至少每天一次，升级前额外备份。若可接受的数据丢失窗口更短，请提高频率。**数据库无法恢复上游邮件原件、活动会话或尚未保存的编辑。**

| 位置 | 保存内容 |
| --- | --- |
| Aeris 账户库 | 加密保存外接邮箱参数、授权码或 OAuth 刷新令牌，以及草稿、附件、标签、外观、发件人名称、最近 10 次成功登录的浏览器与系统类别和时间、恢复密钥摘要及有效期。退出登录保留绑定 |
| 登录与投递 | Aeris 密码存为加盐验证值。域名邮箱密码由上游验证，普通登录和即时发送不留数据库副本。延迟或定时发送时为任务临时加密保存密码，见[队列存储](mail-tools.md#部署与数据保留) |
| 上游邮箱 | 默认将新建或修改的草稿同步至支持安全替换的 IMAP 草稿箱，包含附件和密送地址。可在「设置 → 常规 → 草稿同步」选择仅保存在 Aeris |

先在账户卷用 [Node SQLite 备份接口](https://nodejs.org/api/sqlite.html#sqlitebackupsourcedb-path-options)创建一致性快照，再写入主机受限目录。卷内至少预留一份完整数据库的空间。[直接复制写入中的主文件可能遗漏事务](https://www.sqlite.org/howtocorrupt.html#backup_or_restore_while_a_transaction_is_active)。

<details>
<summary>查看在线备份命令</summary>

沿用[验证配置](#1-验证配置)时定义的 `aeris_compose` 函数。

```sh
(
  set -eu
  umask 077
  install -d -m 700 /var/backups/aeris
  snapshot_dir=$(mktemp -d /var/backups/aeris/backup-XXXXXXXX)
  aeris_compose exec -T app node --input-type=module - > "$snapshot_dir/aeris.tmp" <<'JS'
import { DatabaseSync, backup } from 'node:sqlite'
import { createReadStream, mkdtempSync, rmSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
const dir = process.env.AERIS_DATA_DIR
const db = new DatabaseSync(dir + '/aeris.sqlite', { readOnly: true })
const tmp = mkdtempSync(dir + '/.backup-')
try {
  await backup(db, tmp + '/snapshot')
  await pipeline(createReadStream(tmp + '/snapshot'), process.stdout)
} finally {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
}
JS
  test -s "$snapshot_dir/aeris.tmp"
  cd "$snapshot_dir"
  mv aeris.tmp aeris.sqlite
  sha256sum aeris.sqlite > SHA256SUMS
  pwd
)
```

</details>

记录输出目录、时间、版本、镜像摘要和密钥版本。快照及校验文件加密异地保存，数据库、配置和密钥分别保管，Caddy 私钥卷单独加密备份。限制保留周期并监控任务失败。

## 隔离恢复演练

> [!WARNING]
> **恢复前隔离外发网络。** 投递队列随应用启动。旧快照可能包含已发送或已撤销的任务，并缺少较新的投递记录。核对[投递回执](#smtp-投递记录)、队列和上游发送记录后再恢复外发。

用匹配快照的代码和主密钥，把 `backup_dir` 设为上一步输出的绝对路径。以下命令只在新 Compose 项目卷中导入并校验，不启动 Web 服务，不修改原卷。演练涉及真实数据时也要限制访问。

<details>
<summary>查看隔离导入与校验命令</summary>

沿用[验证配置](#1-验证配置)时定义的两个函数。使用发布镜像时，先核对 `AERIS_IMAGE` 与快照记录的摘要一致。

```sh
(
  set -eu
  : "${backup_dir:?请先设置备份目录}"
  (cd "$backup_dir" && sha256sum -c SHA256SUMS)
  recovery="aeris-restore-$(date -u +%Y%m%d%H%M%S)"
  aeris_prepare_image -p "$recovery"
  aeris_compose -p "$recovery" run --rm --no-deps -T app node --input-type=module -e '
import { createWriteStream, readdirSync } from "node:fs"
import { pipeline } from "node:stream/promises"
import { DatabaseSync } from "node:sqlite"
import { createVault } from "./server/storage/vault.mjs"
const directory = process.env.AERIS_DATA_DIR
if (readdirSync(directory).length) throw Error("目标卷非空")
const file = directory + "/aeris.sqlite"
await pipeline(process.stdin, createWriteStream(file, { flags: "wx", mode: 0o600 }))
const db = new DatabaseSync(file, { readOnly: true })
if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
    !db.prepare("SELECT 1 FROM metadata WHERE id = 1").get()) throw Error("快照校验失败")
db.close()
const vault = createVault({ directory, masterKey: process.env.AERIS_MASTER_KEY })
vault.close()
' < "$backup_dir/aeris.sqlite"
  printf '恢复校验通过，项目名为 %s\n' "$recovery"
)
```

</details>

在隔离环境用受控账户检查草稿、附件、标签和外观，记录恢复耗时。快照内的授权码或刷新令牌可能已失效，必要时更新绑定或重新授权。

- **仅做演练**　结束后按数据保留要求清理隔离副本。
- **实际切换**　先停止旧实例并保留旧卷，再用校验通过的项目名启动恢复实例。后续命令都要指定新项目名，新项目也有独立的 Caddy 卷。始终只让一个实例写入。

### SMTP 投递记录

SMTP 回执在同一 SQLite 库加密保存，按账户和请求 ID 去重，有效期 30 天。重新登录和服务重启后仍有效，打开账户库或处理投递记录时清理过期回执。备份中的副本另受备份保留周期约束。

| 投递结果 | 同一个请求 ID |
| --- | --- |
| 已提交 | 返回原回执，不重复投递 |
| 明确拒绝且确认未投递 | 可以重试 |
| 连接中断或进程退出，结果不明 | 阻止重试。先核对「已发送」和服务商记录，避免换 ID 重发 |

## 升级与回滚

先阅读[发布说明](https://github.com/YumeGod/Aeris/releases)，记录当前镜像摘要或源码提交、Compose 项目名和卷名。保留配套配置、主密钥和旧镜像，完成[备份](#在线备份)并验证可恢复。切换时沿用原项目名和数据卷，确保只有一个实例写入。重启会结束会话，请通知用户保存草稿。

**升级**　在维护窗口把 `/etc/aeris/aeris.env` 中的 `AERIS_IMAGE` 改为新版本摘要。源码部署则切换到目标标签。核对该版 Compose 文件，重新执行[验证配置](#1-验证配置)，确认检查和镜像准备成功后再替换应用。

```sh
aeris_compose up -d --no-build --pull never --force-recreate --wait app
aeris_compose ps
```

**回滚**　先执行 `aeris_compose stop app`，保留数据卷和故障现场。根据数据库兼容性选择恢复方式。

| 情况 | 操作 |
| --- | --- |
| 旧版支持当前数据库 | 恢复旧版镜像摘要或源码提交及配套配置，沿用当前账户库和原主密钥。重新验证配置、准备镜像并执行上述替换命令 |
| 数据库不兼容或无法确认 | 暂停外发，按[隔离恢复演练](#隔离恢复演练)在新卷验证升级前快照。核对备份后的数据变化、待发任务和上游投递记录，避免重复发信。确认旧实例已停后再切换 |

切换后重新执行[上线验收](#上线验收和监控)。如发布说明要求调整反向代理，另行核对并更新 Caddy。

当前版本不支持自动故障转移、跨实例会话共享或在线主密钥轮换。
