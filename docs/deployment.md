# Aeris 单实例托管

适用于一台 Linux 主机和一个独立 HTTPS 域名。Caddy 负责 TLS，Node.js 24 运行 `server/start.mjs`，`node:sqlite` 使用本地磁盘。**只运行一个 app 实例**。登录会话和活动连接只在内存里，重启后用户需要重新登录。

账户库加密保存外部邮箱的连接信息与授权码或 OAuth 刷新令牌，以及每个邮箱的草稿、草稿附件、标签和外观。用户新建或修改的草稿默认也会写入支持安全替换的 IMAP 草稿箱，包含草稿附件和密送地址。仅保存在 Aeris 可在「设置 → 常规 → 草稿同步」中选择。发件人名称、最近 10 次成功登录的浏览器及系统类别和时间、恢复密钥的摘要与有效期也按账户加密。独立的 Aeris 密码保存为加盐验证值。自有域名邮箱密码交由邮件服务器验证，普通登录和即时发送不保存密码副本。确认延迟或定时发送后，Aeris 为任务临时加密保存密码。队列随应用启动，恢复旧快照前必须隔离外发网络，详见[队列存储与恢复](mail-tools.md#部署与数据保留)。退出登录后已有绑定仍保留。请把数据库快照和服务器配置都当作敏感数据处理。

本文使用 `webmail.example.com` 表示 Aeris 站点。若自建邮件服务，另用 `mail.example.com` 作为 [mailcow](mailcow.md) 主机。两者分别部署和备份。数据库备份无法恢复上游邮箱原件、活动会话或尚未保存的编辑。

## SMTP 投递记录

托管版将 SMTP 投递回执加密保存在同一 SQLite 库中，按账户和请求 ID 去重，有效期为 30 天。记录在重新登录和服务重启后仍生效，过期记录在打开账户库或处理投递记录时清理。

- 已确认提交的相同请求会返回原回执，不再次投递。明确拒绝且确认未投递的请求可重试。
- 如果连接中断或进程退出导致投递结果不明，相同请求 ID 会被阻止。先核对原邮箱的「已发送」和服务商投递记录，避免直接新建请求重发。
- 从旧快照恢复会丢失快照之后的投递记录。恢复期间先核对这段时间内的发信，避免重复投递。备份中的回执另受备份保留周期约束。

## 邮件正文与文件夹

应用主页禁止被嵌入。仅 `/mail-body.html`（含 `?images=1`）允许同源框架载入这个无脚本的空白阅读页。请让反向代理保留应用为此路径返回的 CSP 和 `X-Frame-Options: SAMEORIGIN`，避免再叠加全站 `DENY`。正文由浏览器载入阅读页，普通邮件默认由浏览器直接加载外部 HTTPS 图片，图片来源可能记录用户的 IP 地址和打开时间。垃圾邮件、纯文本模式和关闭「自动显示外部图片」的账户不会加载外部图片。

自定义文件夹、垃圾邮件和移动操作使用上游 IMAP。上线前在测试邮箱中核对特殊目录映射、全文搜索、移动及恢复、发件副本和密送可见性。删除只针对空文件夹，IMAP 的 STATUS 和 DELETE 不是原子操作，避免让投递规则同时写入待删除目录。

## 准备主机

- 安装 Docker Engine、Compose v2、OpenSSL 和 curl。在项目根目录用有 Docker 权限的运维账户操作。限制主机、Docker 和备份访问权限，启用主机磁盘加密并校准系统时间。
- 将域名的 A 记录及已启用的 AAAA 记录直指这台主机。入站仅由 Caddy 发布 TCP 80、443 和 UDP 443。不要发布应用端口 5173。Caddy 会申请并续期证书，将 HTTP 重定向到 HTTPS。[Caddy 自动 HTTPS](https://caddyserver.com/docs/automatic-https)
- 保持 Caddy 直接接收客户端请求。它按站点域名匹配 Host，并重写传给应用的来源地址和协议。前置 CDN、负载均衡器或其他代理会改变实际来源 IP，须先重新设计可信代理链并验证限流。[Caddy 代理请求头](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#headers)
- 允许必要的出站 DNS、HTTPS、IMAP 993 和 SMTP 465/587。确认云主机允许连接所选邮箱服务商。生产环境不向此 Compose 网络加入无关容器。

## 一次性配置

从项目根目录运行。下面的首次配置步骤会复制 [JSON 模板](../aeris.config.example.json)、生成独立的环境文件和 32 字节随机主密钥。若已有配置请直接编辑现有文件。主密钥须另外存入独立密钥保管系统。密钥丢失无法解密旧数据，直接改值会导致启动失败。

```sh
(
  set -euC
  umask 077
  install -d -m 700 /etc/aeris
  test ! -e /etc/aeris/aeris.env
  test ! -e /etc/aeris/aeris.config.json
  key=$(openssl rand -base64 32)
  cat aeris.config.example.json > /etc/aeris/aeris.config.json
  {
    cat <<'ENV'
AERIS_PUBLIC_ORIGIN=https://webmail.example.com
AERIS_CONFIG_FILE=/etc/aeris/aeris.config.json
AERIS_GOOGLE_CLIENT_ID=
AERIS_GOOGLE_CLIENT_SECRET=
AERIS_MICROSOFT_CLIENT_ID=
AERIS_MICROSOFT_CLIENT_SECRET=
AERIS_MAILCOW_API_KEY=
AERIS_INVITE_CODE=
ENV
    printf 'AERIS_MASTER_KEY=%s\n' "$key"
  } > /etc/aeris/aeris.env
)
```

用受控编辑器修改 `/etc/aeris/aeris.env`，权限保持 `0600`。将 `AERIS_PUBLIC_ORIGIN` 换成实际 HTTPS 来源，使用小写域名和默认 443 端口，不写路径、端口号或结尾斜杠。该变量开启托管模式，应用在容器内监听 `0.0.0.0:5173`。托管启动需要 `AERIS_DATA_DIR` 和 `AERIS_MASTER_KEY`，前者由 Compose 指向持久卷。带 `$` 的密钥用单引号包住，执行前清除 shell 中同名变量，避免覆盖文件值。[Compose 变量插值](https://docs.docker.com/compose/how-tos/environment-variables/variable-interpolation/)

### 决定哪些邮箱可以登录

编辑 `/etc/aeris/aeris.config.json`。Compose 用宿主机的 `AERIS_CONFIG_FILE` 指定源文件，并将其只读挂载到应用容器。若未设置该变量，Compose 默认挂载项目中的示例文件，便于持续集成验证。**模板仅开放手动绑定，允许用户自定义收发服务器。生产环境请显式指定独立配置文件，核对开放范围再启动。**

顶层 `login` 中的四个开关都要填写布尔值，至少启用一个。缺少 `login` 或保留其他位置的 `enabled` 字段都会导致启动失败。参见[常用组合](setup.md#配置登录入口)。下例只允许已有的自有域名邮箱登录，请将邮箱域名和收发主机换成实际值。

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

| 打开的开关 | 配套设置 |
| --- | --- |
| `login.domain` | 填写 `domain.name`、`domain.imap`、`domain.smtp`。仅允许已有邮箱登录时保持 `domain.registration` 为 `closed`。按 [mailcow 指南](mailcow.md)启用站内改密或可选注册。注册需要 `AERIS_MAILCOW_API_KEY`，未配置邀请码时向公众开放。[自助找回](mailcow.md#自有邮箱密码找回)默认开启，需配置 `domain.mailcow.origin` 和独立的 `AERIS_MAILCOW_RECOVERY_KEY`。缺少恢复 API 密钥时仍可登录。将 `domain.passwordRecovery` 设为 `disabled` 可关闭找回功能 |
| `login.google`、`login.microsoft` | 两项互相独立。按 [OAuth 指南](oauth.md)分别登记 Web 回调与服务端凭据。只开放 OAuth 时关闭 `login.domain` 和 `login.imap`，无需清空预设 |
| `login.imap` | 手动绑定 IMAP / SMTP。仅允许预设时，将 `external.allowCustom` 设为 `false`，在 `external.presets` 至少保留一个允许的域名及收发参数。允许自定义时设为 `true`，首次绑定须同域或完整匹配预设，之后可凭 Aeris 密码和新授权码改用其他公网服务器 |

启用自有域名后，不要再给该域名配置外部预设。关闭某个 OAuth 入口会同时阻止该方式绑定的账户用 Aeris 密码登录。若还允许手动绑定，用户仍可能用同一服务商的邮箱授权码接入。要限制可接入的邮箱，请同时检查手动绑定预设、自定义权限及 OAuth 应用受众。可对照[环境变量模板](../.env.example)配置密钥。非空环境变量覆盖 JSON 凭据，托管模式不读取 `.env.local`。

## 检查并启动

在项目根目录定义下列函数，后文沿用。只有应用容器接收主密钥、登录配置和 mailcow 凭据。不要输出完整的 `docker compose config`、容器环境或调试转储。以下权限命令适用于普通 Linux Docker 主机。若使用用户命名空间或 rootless Docker，请按实际映射调整文件属组，确保容器中的 `node` 用户可读、不可写配置文件。

```sh
aeris_compose() {
  docker compose --env-file /etc/aeris/aeris.env "$@"
}
aeris_compose config --quiet
aeris_compose run --rm --no-deps -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
aeris_compose build --pull app
node_gid=$(aeris_compose run --rm --no-deps -T app id -g)
chgrp "$node_gid" /etc/aeris/aeris.config.json
chmod 0640 /etc/aeris/aeris.config.json
aeris_compose run --rm --no-deps -T app node server/check-config.mjs
```

最后一条命令与本机 `npm run config:check` 使用同一检查脚本，显示生效的入口，不输出密钥。它只验证配置，真实授权与收发仍需单独验收。核对开放范围和文件权限后再启动。以后修改账号策略或凭据时，重新检查配置文件权限并执行 `aeris_compose up -d --force-recreate --wait`，避免容器仍挂载旧文件。

```sh
aeris_compose up -d --wait
aeris_compose ps
```

应用以 `node` 用户运行，根文件系统只读。命名卷 `mail_data` 挂到 `/var/lib/aeris`，目录应归该用户所有且权限为 `0700`，`aeris.sqlite` 权限为 `0600`。另外两个命名卷 `caddy_data`、`caddy_config` 保存 TLS 材料与配置。限制卷访问，不执行 `down -v`，不要把 SQLite 放到共享网络盘。[Docker 命名卷](https://docs.docker.com/engine/storage/volumes/)

```sh
aeris_compose exec -T app stat -c '%U %a %n' /var/lib/aeris /var/lib/aeris/aeris.sqlite
origin=https://webmail.example.com
curl -fsS "$origin/healthz"
curl -fsS "$origin/readyz"
```

用实际地址替换上面的域名。首次签发证书可能需要等待，容器启动本身不能证明外部 HTTPS 已经可用。若应用未就绪，先检查站点地址、登录配置与文件可读性、卷归属、磁盘余量和密钥版本。不要删除数据库或放宽到全员可写。

## 在线备份

按可接受的数据丢失窗口安排备份，至少每天一次并在升级前加做。下例在账户库同一卷上临时创建一致性快照，再写入主机受限目录，预留至少一份完整数据库的额外空间。使用 [Node SQLite 备份接口](https://nodejs.org/api/sqlite.html#sqlitebackupsourcedb-path-options)，直接复制写入中的主文件可能遗漏事务。[SQLite 备份注意事项](https://www.sqlite.org/howtocorrupt.html#backup_or_restore_while_a_transaction_is_active)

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

记录时间、版本、镜像摘要与对应密钥版本。将快照和校验文件加密异地保存，密钥另存。限制保留周期并监控任务失败。Caddy 的私钥卷单独加密备份。不要将数据库、密钥和配置文件放进同一份备份。

## 隔离恢复演练

使用与快照匹配的代码和主密钥，设置 `backup_dir` 为上一步输出的绝对路径。下例在全新的 Compose 项目卷中校验并导入快照，只运行离线检查，不启动 Web 服务，不改原卷。演练使用真实数据时也须隔离访问。

```sh
(
  set -eu
  : "${backup_dir:?请先设置备份目录}"
  (cd "$backup_dir" && sha256sum -c SHA256SUMS)
  recovery="aeris-restore-$(date -u +%Y%m%d%H%M%S)"
  aeris_compose -p "$recovery" build app
  aeris_compose -p "$recovery" run --rm --no-deps -T app node --input-type=module -e '
import { createWriteStream, readdirSync } from "node:fs"
import { pipeline } from "node:stream/promises"
import { DatabaseSync } from "node:sqlite"
import { createVault } from "./server/vault.mjs"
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

定期在隔离环境用受控账户验证草稿、附件、标签与外观可读，并记录恢复耗时。快照中可能包含已失效的授权码和已轮换的刷新令牌，恢复后可能需要更新绑定或重新授权。演练结束按数据保留要求清理隔离副本。实际切换时先停止旧实例并保留旧卷，再用校验通过的项目名启动恢复实例，更新后续命令的项目名。切换期间确保只有一个写入实例，注意新项目也有独立的 Caddy 卷。

## 上线验收和监控

- 从外部检查 HTTPS 证书、HTTP 跳转、两个健康端点返回 200、5173 不可访问。验证会话 Cookie 包含 Secure、HttpOnly、SameSite=Strict。确认未开放的登录方式被拒绝，开启自定义时验证首次绑定的同域限制。
- 用两个授权测试邮箱分别验证登录、收信、附件、草稿同步、账户隔离和退出。只有获得发信授权时才向受控测试邮箱投递。重启后确认须重新登录，已保存数据仍可读取。
- 从站点外持续探测 `/healthz` 和 `/readyz`，分别监测进程存活与应用就绪。连续三次异常通知值班人员。另监测证书到期、容器重启、CPU、内存、磁盘余量、SQLite 及 WAL 文件增长、备份时间和恢复演练结果。健康端点不能证明邮箱服务商可用。
- 日志仅限运维人员访问。不要记录邮件内容、地址、Cookie、密码、授权码、邀请码、API 密钥、回调查询串或请求体。应用健康检查失败时应查明原因，避免反复重启丢失会话。
- 升级前保留旧镜像和配置，做备份并验证恢复。维护窗口内更新镜像和代码，重新执行配置检查、构建及 `aeris_compose up -d --force-recreate --wait`。失败时停止新实例，恢复兼容的旧镜像、配置和必要的数据库快照，重新验收。

本版没有自动故障转移、跨实例会话共享或在线主密钥轮换。容量由单机内存、磁盘、SQLite 写入和上游邮箱配额共同约束。对外开放前还需按预计负载压测，并落实用户准入、滥用处置、数据保留与删除流程。
