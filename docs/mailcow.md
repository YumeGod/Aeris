# 自有域名邮箱与 mailcow

[Aeris](../README.md) · [文档目录](README.md) · [已有邮箱登录](#3-先开放已有邮箱登录) · [改密](#在-aeris-内修改密码) · [找回密码](#自有邮箱密码找回) · [自助开户](#4-可选的自助开户) · [上线检查](#5-对外开放前)

Aeris 提供网页登录、读写邮件和账户管理。mailcow 负责开通邮箱、验证密码、收发和保存邮件、管理配额。两套服务分别部署。

**已有邮件服务器，只需要登录？** 直接看[第 3 步](#3-先开放已有邮箱登录)。只要能使用 IMAP 和 SMTP，就无需提供 mailcow API 密钥。

| 用途 | 示例 | 对应服务 |
| --- | --- | --- |
| 邮箱地址 | `alice@example.com` | mailcow 中的邮箱 |
| 邮件服务器 | `mail.example.com` | IMAP、SMTP、mailcow 后台和 API |
| 网页邮箱 | `https://webmail.example.com` | [Aeris 的 Caddy 入口](deployment.md) |

请用自己管理的域名替换 `example.com`。仓库模板中的 `yumegod.com` 默认关闭，复制模板不会开通邮箱或更改 DNS。

## 1. 准备邮件服务

1. **选主机。** 核对[系统与网络要求](https://docs.mailcow.email/getstarted/prerequisite-system/)，确认支持反向 DNS，防火墙和服务商允许下表所需端口。
2. **安装 mailcow。** 建议与 Aeris 分开部署，避免争用 80 和 443。先为邮件主机配置地址记录，再按[官方步骤](https://docs.mailcow.email/getstarted/install/)安装。设置 `MAILCOW_HOSTNAME=mail.example.com`，验证 HTTPS 和邮件服务证书。
3. **建测试邮箱。** 更换初始管理员密码，添加并启用域名，设定邮箱数量、总配额和单邮箱上限。手动创建测试邮箱，验证收信、IMAP 访问和 SMTP 提交。

| 连接方向 | TCP 端口 | 用途 |
| --- | --- | --- |
| mailcow ↔ 公网邮件服务器 | 25 | 直接交换公网邮件 |
| Aeris → 邮件服务器 | 993 | IMAP 收信 |
| Aeris → 邮件服务器 | 587 或 465 | SMTP 提交 |
| Aeris → mailcow | 443 | 注册、改密、找回密码和管理等可选功能 |

## 2. 检查 DNS 和迁移时机

> [!WARNING]
> **切换 MX 会改变新邮件的投递位置。** 如域名已在使用，先清点现有地址和别名，准备迁移及回退方案。用测试域名或子域名验收，确认所有目标邮箱就绪后再切换。

按[官方 DNS 指南](https://docs.mailcow.email/getstarted/prerequisite-dns/)核对记录，结合当前发信系统和 DNS 服务商的格式调整。

| 记录 | 核对内容 |
| --- | --- |
| `mail` 的 A / AAAA | 指向 mailcow 公网 IP。仅在 IPv6 可用时发布 AAAA |
| `webmail` 的 A / AAAA | 指向 Aeris 主机 |
| 根域 MX | 目标为邮件主机，如 `10 mail.example.com.` |
| 发信 IP 的 PTR | 在主机服务商处设置为 `mail.example.com`，与正向解析匹配 |
| 根域 SPF TXT | 将全部合法发信来源纳入同一策略，保留仍在用的服务 |
| DKIM TXT | 在 mailcow 生成密钥，按给出的选择器发布公钥。私钥留在邮件服务器 |
| `_dmarc` 的 TXT | 核对 SPF、DKIM 与发件域的对齐情况，结合报告逐步调整拒收策略 |

<details>
<summary>用 dig 核对解析结果</summary>

从独立网络运行。替换域名和 DKIM 选择器，再对每个发信 IP 执行 `dig -x` 核对 PTR。

```sh
dig +short A mail.example.com
dig +short AAAA mail.example.com
dig +short MX example.com
dig +short TXT example.com
dig +short TXT dkim._domainkey.example.com
dig +short TXT _dmarc.example.com
```

</details>

## 3. 先开放已有邮箱登录

在[安装向导](installation.md)选择「自有域名邮箱」，填写域名与收发服务器，先关闭「使用 mailcow 自助注册」。已有站点请修改正在使用的 `aeris.config.json`。

| 安装方式 | 配置位置 |
| --- | --- |
| 安装向导 | 安装目录内，默认为 `~/.config/aeris/installation/`。直接改文件，勿混用手动部署变量 |
| 本机手动配置 | 项目根目录或 `AERIS_CONFIG_FILE` 指定的文件 |
| Docker Compose | [部署指南](deployment.md)使用宿主机上的 `/etc/aeris/aeris.config.json` |

下例只允许自有域名登录。需要同时接入其他邮箱时，保留相应[登录开关和配置](setup.md#配置登录入口)。

```json
{
  "login": { "domain": true, "google": false, "microsoft": false, "imap": false },
  "domain": {
    "name": "example.com",
    "imap": { "host": "mail.example.com", "port": 993 },
    "smtp": { "host": "mail.example.com", "port": 587 },
    "registration": "closed",
    "passwordRecovery": "disabled"
  }
}
```

本机运行 `npm run config:check` 核对入口，再重启 Aeris。容器部署按[检查并启动](deployment.md#检查并启动)操作。用 `alice` 或 `alice@example.com` 和邮箱密码登录，无需另建 Aeris 账户。确认能读信、保存草稿和发信。

邮箱密码由邮件服务器验证。确认[延迟或定时发送](mail-tools.md)后，Aeris 才会为待发任务临时加密保存一份密码。

### 按需接入 mailcow

在 `domain` 内添加以下 `mailcow` 配置。**先确认邮箱域名、IMAP 和管理接口属于同一实例。** `origin` 填 mailcow 的 HTTPS 根地址，使用默认 443 端口，不带 `/admin` 或 `/api`，也不要填 Aeris 的网址。

```json
{
  "mailcow": {
    "origin": "https://mail.example.com",
    "quotaMiB": 1024,
    "apiKey": "",
    "inviteCode": "",
    "recoveryKey": "",
    "adminKey": ""
  }
}
```

只填需要的字段。手动部署时可改用下表的环境变量，非空变量优先于 JSON。Compose 变量保存在受保护的 `/etc/aeris/aeris.env`。不要把凭据或邀请码放入公开模板、网页或日志。

| 功能 | `domain.mailcow` 下的字段 | 手动部署环境变量 |
| --- | --- | --- |
| 用户知道原密码，自己改密 | 只需 `origin` | 无需 API 密钥 |
| 忘记密码后重设 | `recoveryKey` | `AERIS_MAILCOW_RECOVERY_KEY` |
| 开通新邮箱 | `apiKey` | `AERIS_MAILCOW_API_KEY` |
| 固定邀请码 | `inviteCode` | `AERIS_INVITE_CODE` |
| [后台管理](admin.md#自有域名和-mailcow)和[自动回复](automation.md#自有域名自动回复) | `adminKey` | `AERIS_MAILCOW_ADMIN_KEY` |

### 在 Aeris 内修改密码

- **站长**　开启 mailcow 注册时默认支持改密。仅允许已有邮箱登录时，保持 `"registration": "closed"`，在 `domain` 内加 `"passwordChange": "mailcow"`。设为 `"disabled"` 可单独关闭。移除旧字段 `passwordChangeUrl`。
- **用户**　在「设置 → 账户与安全 → 修改密码」输入邮箱主密码和两次新密码。成功后其他 Aeris 会话退出，当前会话用新密码重连。其他邮件客户端需单独更新密码。
- **结果不确定**　已成功但重连失败时用新密码登录。若没有收到明确回执，Aeris 会断开连接，请先核实结果，避免重复提交。

<details>
<summary>兼容范围与升级检查</summary>

仅支持 mailcow 本地密码账户。Aeris 用用户的[临时会话](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/inc/triggers.user.inc.php#L127-L170)核对角色和邮箱，通过 [edit/self](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/json_api.php#L2135-L2142) 提交原密码和新密码。mailcow [验证原密码和密码策略](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/inc/functions.inc.php#L1061-L1123)后，Aeris 请求登出临时会话。

流程依赖用户表单、默认 `MCSESSID` 和 CSRF 标记。额外的双因素挑战、强制设置、第三方单点登录或不兼容页面都会中止操作。升级或定制后，请用受控邮箱确认改密成功、原密码失效、收发正常。

</details>

### 自有邮箱密码找回

手动配置省略 `domain.passwordRecovery` 时默认为 `mailcow`。上面的仅登录示例设为 `disabled`，安装向导未选择自助注册时也会这样设置。关闭找回不影响登录、注册或站内改密。

1. 设 `"passwordRecovery": "mailcow"`，填写 `origin` 和独立的 `recoveryKey`。此密钥能[直接重设邮箱密码](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/api/openapi.yaml#L6724-L6775)，请限制 API 来源和接口权限。Aeris 不会借用开户密钥。缺少配置时，检查命令会提示，用户仍可登录，忘记密码需联系管理员。
2. 重启后，用本地邮箱在「设置 → 账户与安全 → 账户恢复」验证当前密码，生成**用户恢复密钥**。遇到额外验证或页面不兼容时会停止签发。密钥只显示一次，请与密码分开保存。
3. 在登录页点「忘记密码」，输入邮箱、用户恢复密钥和新密码。验证通过后仅重设该邮箱。若结果不明确，密钥作废、会话断开，请先用新密码尝试登录。

用户恢复密钥最多有效 365 天，使用、换发或在 Aeris 改密后失效。上游直接改密、删除或回收邮箱不会通知 Aeris。**重新分配同名邮箱前，务必清理旧的 Aeris 资料和恢复凭据。**

## 4. 可选的自助开户

> [!WARNING]
> 通过向导启用自助注册时必须填写初始邀请码。手动配置并沿用默认注册策略时，若环境变量和 JSON 都没有邀请码，**任何能访问站点的人都可以开通真实邮箱**。

1. **配置权限。** 在 mailcow 后台的「System → Configuration → Access → Administrators」中为 Aeris 创建[可写 API 密钥](https://docs.mailcow.email/manual-guides/mailcow-UI/u_e-mailcow_ui-api/)。只允许 Aeris 出口 IP 或受控网段，不跳过来源检查。核对实例 `/api` 文档支持创建邮箱。
2. **设置注册。** 填写 `origin`、`apiKey` 和可重复使用的 `inviteCode`。将 `domain.registration` 改为 `mailcow`。`quotaMiB` 是每个新邮箱的[配额](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/api/openapi.yaml)，取正整数，默认 1024 MiB，须在域名限额内。
3. **验证开户。** 应用配置，用获准的新地址注册。用户名限 1 至 64 位英文字母、数字、点、下划线和连字符，首尾为字母或数字，不能连续使用点或占用系统保留地址。新密码须为 12 至 256 个字符，并符合 mailcow 策略。
4. **调整开放范围。** 在[注册与邀请](admin.md#注册策略)切换至限时限次邀请、人工审核或暂停注册。长期关闭时改回 `closed`，重启并停用不再需要的写入密钥。若仍需改密，显式保留 `"passwordChange": "mailcow"`。

[开户请求](../server/mailcow/client.mjs)通过 HTTPS 将地址、显示名称、用户输入的新密码原文和配额提交到 `POST /api/v1/add/mailbox`。Aeris 确认开通后才尝试登录。未收到明确结果时不会自动重试，也不会改动已有邮箱。

### 常见问题

| 现象 | 先检查 |
| --- | --- |
| 看不到注册入口 | 实际配置路径、`login.domain`、`domain.registration`、服务重启状态和后台注册策略 |
| 注册服务不可用 | HTTPS 证书、可写密钥、出口 IP 白名单、域名及配额 |
| 无法确认是否创建 | 用刚设置的密码尝试登录，请管理员核对邮箱列表，避免重复开户 |
| 已开通但无法连接 | IMAP、SMTP 权限和证书。稍后直接登录，无需再次注册 |
| 登录正常，收不到公网邮件 | MX、目标主机地址、入站 TCP 25 和邮件队列 |
| 外发被拒或进入垃圾箱 | SMTP 响应、PTR、SPF、DKIM、DMARC、发信 IP 信誉及投递限制 |

## 5. 对外开放前

- [ ] 用受控邮箱验证真实收发和重启后登录。开放注册时，检查错误邀请码和重复地址会被拒绝。
- [ ] 设置配额、外发限制和异常注册告警，安排滥用投诉、停用、数据删除和密钥轮换流程。退出 Aeris 不会注销 mailcow 邮箱。
- [ ] 分别备份 [Aeris 账户库](deployment.md)及 [mailcow 邮件、配置、密钥和数据库](https://docs.mailcow.email/backup/)，并各做一次恢复演练。
