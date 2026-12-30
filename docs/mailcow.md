# 自有域名邮箱与 mailcow

Aeris 提供登录、读写邮件和账户管理。mailcow 负责创建真实邮箱、接收和投递邮件、验证邮箱密码、管理配额及保存邮箱原件。两套服务需要分别配置。**只想让已有邮箱登录时，不需要为 Aeris 提供 mailcow API 密钥。**

本指南用 `example.com` 代表你管理的邮箱域名。请先确认域名所有权和当前邮件流向。仓库模板中的 `yumegod.com` 默认关闭，复制模板不会开通邮箱或更改 DNS。

| 用途 | 举例 | 指向 |
| --- | --- | --- |
| 用户邮箱 | `alice@example.com` | mailcow 中的邮箱 |
| 邮件服务器 | `mail.example.com` | mailcow 的公网主机，提供 IMAP、SMTP、管理员面板和 API |
| Aeris 登录页 | `https://webmail.example.com` | [Aeris 的 Caddy 入口](deployment.md) |

## 1. 准备邮件服务

已有可用邮件服务器且仅需登录时，可直接跳到第 3 步。需要在 Aeris 中注册新邮箱时，先准备一套独立运行的 mailcow。

1. 为 mailcow 选择支持反向 DNS 且允许邮件端口的主机。直接与公网邮件服务器交换邮件通常需要双向 TCP 25。Aeris 需要访问 mailcow 的 IMAP 993、SMTP 587 或 465，调用注册 API 还需 HTTPS 443。按官方清单核对系统、资源、端口和防火墙。[mailcow 系统与网络要求](https://docs.mailcow.email/getstarted/prerequisite-system/)
2. 建议分别部署 Aeris 和 mailcow，避免 Caddy 与 mailcow 自带的 Web 服务争用 80 和 443。先为邮件主机配置地址记录，再按[官方安装步骤](https://docs.mailcow.email/getstarted/install/)部署 mailcow，设置 `MAILCOW_HOSTNAME=mail.example.com`，确认 HTTPS 和邮件服务证书有效。
3. 进入 mailcow 管理后台，先更换初始管理员密码，再添加并启用邮箱域名 `example.com`。设置域名邮箱数、总配额和单邮箱上限。先手动创建一个受控邮箱，验证收信、SMTP 提交和 IMAP 访问。注册 API 按 MiB 分配邮箱额度，不能超出管理员设置的限额。[mailcow 邮箱 API 定义](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/api/openapi.yaml)

## 2. 检查 DNS 和迁移时机

若该域名正在使用其他邮箱服务，先准备所有现有地址、别名、邮件迁移和回退方案。**切换 MX 会改变后续来信的投递位置**。先用测试域名或子域名验收，确认目标邮箱就绪后再切换生产域名。

以下按 [mailcow 官方 DNS 指南](https://docs.mailcow.email/getstarted/prerequisite-dns/)整理。应根据现有发信系统和 DNS 服务商的记录格式调整。

| 记录 | 配置与核对 |
| --- | --- |
| `mail` 的 A / AAAA | 指向 mailcow 主机的公网 IP。仅在 IPv6 可用时发布 AAAA |
| `webmail` 的 A / AAAA | 指向 Aeris 主机 |
| 根域的 MX | 例如优先级 10，目标 `mail.example.com.`，指向邮件主机 |
| 发信 IP 的 PTR | 在主机服务商处设置反向解析，返回 `mail.example.com`，正向解析应匹配 |
| 根域的 SPF TXT | 将全部合法发信来源纳入同一策略，保留仍在使用的发信服务 |
| DKIM TXT | 在 mailcow 中为该域生成密钥，按界面给出的选择器和公钥发布。私钥留在邮件服务器 |
| `_dmarc` 的 TXT | 先检查 SPF、DKIM 和发件域对齐情况，结合报告逐步调整拒收策略 |

可以从独立网络检查 DNS 结果。把下列域名和 DKIM 选择器改为实际值，再对每个发信 IP 执行 `dig -x` 核对 PTR。

```sh
dig +short A mail.example.com
dig +short AAAA mail.example.com
dig +short MX example.com
dig +short TXT example.com
dig +short TXT dkim._domainkey.example.com
dig +short TXT _dmarc.example.com
```

## 3. 先开放已有邮箱登录

本机编辑项目根目录的 `aeris.config.json`。托管时编辑 `AERIS_CONFIG_FILE` 指向的独立 JSON，默认部署步骤使用 `/etc/aeris/aeris.config.json`。下例仅允许自有域名的已有邮箱登录。要同时提供其他入口，在 `login` 中打开相应开关，并按[登录配置](../README.md#配置登录入口)填写所需参数。

```json
{
  "login": { "domain": true, "google": false, "microsoft": false, "imap": false },
  "domain": {
    "name": "example.com",
    "imap": { "host": "mail.example.com", "port": 993 },
    "smtp": { "host": "mail.example.com", "port": 587 },
    "registration": "closed",
    "mailcow": {
      "origin": "https://mail.example.com",
      "apiKey": "",
      "quotaMiB": 1024,
      "inviteCode": ""
    }
  }
}
```

保存并重启 Aeris，使用 `alice` 或 `alice@example.com` 和邮箱密码直接登录。Aeris 会连接配置的 IMAP 和 SMTP 服务器验证身份，无需预先建立独立的 Aeris 登录记录。密码由邮件服务器管理，仅在用户确认[延迟或定时发送](mail-tools.md)后，Aeris 为待发任务临时加密保存密码。配置服务器自动回复请参见[筛选器权限与冲突检查](automation.md#自有域名自动回复)。先确认读信和保存草稿正常，再考虑开放注册。

### 在 Aeris 内修改密码

自有域名用户在「设置 → 账户与安全 → 修改密码」输入当前邮箱主密码和两次新密码。整个流程留在 Aeris 内。管理员按以下方式配置。

- `domain.registration` 为 `mailcow` 时自动启用。只允许已有邮箱登录时，保持 `"registration": "closed"`，并在 `domain` 中加入 `"passwordChange": "mailcow"`。只改密无需配置管理员 API 密钥或邀请码。
- 将 `domain.mailcow.origin` 指向管理员信任、Aeris 服务端可访问的 mailcow HTTPS 根地址，例如 `https://mail.example.com`。这里会接收用户本人输入的密码，必须确认指向正确的实例。之前用于跳转的 `passwordChangeUrl` 请移除。设置 `"passwordChange": "disabled"` 可以单独关闭。
- 此适配器支持 mailcow 本地密码账户。Aeris 通过[用户登录流程](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/inc/triggers.user.inc.php#L127-L170)建立临时会话，核对邮箱和角色，将原密码和新密码提交给 [edit/self](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/json_api.php#L2135-L2142)，由服务器[校验原密码和密码策略](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/inc/functions.inc.php#L1061-L1123)。操作后会请求登出临时会话。无需把用户界面暴露给最终用户。
- 该流程依赖 mailcow 自带的用户表单、默认 `MCSESSID` 和 CSRF 标记。额外的双因素挑战、强制设置、第三方单点登录或不兼容的页面会中止操作。这个改密流程不使用管理员密钥。升级或自定义 mailcow 后，先用受控的本地测试账户验证改密、原密码失效和收发连接。
- 改密成功后，同一邮箱的其他 Aeris 会话会退出。当前会话会使用新密码重连 IMAP 和 SMTP。若收到成功回执但重连失败，请使用新密码重新登录。若提交后未收到明确回执，Aeris 会断开该邮箱的连接并提示确认，不会自动重试改密。其他邮件客户端需要各自更新凭据。

### 自有邮箱密码找回

自有域名的密码找回默认开启，省略 `domain.passwordRecovery` 等同于设为 `mailcow`。设为 `disabled` 可单独关闭，不影响登录、注册或已启用的站内改密。

要使用自助找回，站长需配置 mailcow 地址和独立的恢复 API 密钥。缺少该密钥时，`npm run config:check` 会提示待配置。用户仍可正常登录，忘记密码时页面会提示联系管理员。

1. 配置 `domain.mailcow.origin`。务必确认该域名、IMAP 和 mailcow 管理接口属于同一实例，且目标为本地邮箱。服务端会先通过上文的用户会话验证邮箱本人，遇到额外验证或不兼容页面时停止签发密钥。
2. 将有权修改目标邮箱的 API 密钥填入 `AERIS_MAILCOW_RECOVERY_KEY` 或私有配置的 `domain.mailcow.recoveryKey`。非空环境变量优先。Aeris 不会自动使用开户密钥。请限制 API 来源和可访问的接口。此权限允许直接设置邮箱密码。启用前核对目标版本的 [mailcow 邮箱修改接口](https://github.com/mailcow/mailcow-dockerized/blob/master/data/web/api/openapi.yaml#L6724-L6775)。
3. 重启后先用受控邮箱测试「设置 → 账户与安全 → 账户恢复」。验证当前密码后生成密钥，只显示一次，须与邮箱密码分开保管。找回时，用户在登录页填写邮箱、密钥和新密码。只有验证通过才会向上述接口提交一个同域邮箱的新密码。返回结果不确定时，密钥作废并断开该邮箱的会话，请先试用新密码，避免重复提交。
4. 密钥最多有效 365 天。在 Aeris 换发、使用或修改密码后失效。上游直接改密、删除或回收邮箱不会通知 Aeris。重新分配同名邮箱前须先清理旧的 Aeris 资料与恢复凭据。未保存恢复密钥的用户需要联系管理员。

## 4. 可选的自助开户

1. 在 mailcow 管理后台的「System → Configuration → Access → Administrators」下找到 API，为 Aeris 单独创建并启用可写密钥。只允许 Aeris 实际出口 IP 或受控的 CIDR 网段，不跳过来源检查。核对该版本实例的 `/api` 文档是否支持创建邮箱。[mailcow API 密钥管理](https://docs.mailcow.email/manual-guides/mailcow-UI/u_e-mailcow_ui-api/)
2. 设置 `AERIS_MAILCOW_API_KEY` 和 `AERIS_INVITE_CODE`。托管时填写在受保护的 `/etc/aeris/aeris.env`，本机可用进程环境变量。也能直接写入私有 JSON 的 `domain.mailcow.apiKey` 与 `domain.mailcow.inviteCode`。非空环境变量优先。不要将两者放入公开模板、网页或日志。
3. **默认跟随配置时，若环境变量和 JSON 中的邀请码均为空，所有能访问站点的人都可以申请真实邮箱。** 建议先设置固定邀请码，此码可重复使用。启用[站长后台](admin.md)后可切换到限时限次邀请、人工审核或暂停注册。若需永久关闭自助注册，将 `domain.registration` 改回 `closed`，重启 Aeris 并停用不再需要的写入密钥。
4. 将 `domain.registration` 改为 `mailcow`。`domain.mailcow.origin` 只填写 mailcow 的 HTTPS 来源，使用默认 443 端口，省略 `/admin`、`/api` 和其他路径。`quotaMiB` 是分给每个新邮箱的正整数额度，默认 1024。确认没有把 API 指向 Aeris 站点。
5. 应用配置后，用获准的新地址执行一次注册验收。用户名可包含英文字母、数字、点、下划线和连字符，首尾须为字母或数字，不允许连续点。系统保留地址不可注册。新密码需 12 至 256 个字符，并满足 mailcow 的密码策略。

提交注册时，[Aeris 开户逻辑](../server/mailcow.mjs)通过 HTTPS 向 mailcow 的 `POST /api/v1/add/mailbox` 提交地址、显示名称、用户输入的原始新密码和配额。只有邮箱开通后才尝试登录。Aeris 不会为恢复失败的请求而修改已有邮箱。

| 现象 | 如何处理 |
| --- | --- |
| 注册入口未显示 | 核对配置文件路径、`login.domain` 和 `domain.registration`，确认重启后实际加载了这份配置，并检查站长后台是否暂停注册 |
| 注册服务不可用 | 核对 mailcow HTTPS 证书、可写 API 密钥、出口 IP 白名单、域名和配额 |
| 无法确认是否创建 | 先用刚设置的密码登录并请管理员核对邮箱列表，避免重复开户 |
| 已开通但未能连接 | 检查 IMAP、SMTP 访问权限及证书，稍后直接登录，无需再次注册 |
| 能登录但收不到公网邮件 | 核对 MX、目标主机地址、入站 TCP 25 和 mailcow 邮件队列 |
| 外发被拒绝或进入垃圾箱 | 检查 SMTP 响应、PTR、SPF、DKIM、DMARC、发信 IP 信誉与投递限制 |

## 5. 对外开放前

用受控地址验证真实收发、重启后再次登录、错误邀请码拒绝注册和重复地址保护。配置邮箱限额、外发限制、异常注册告警与滥用投诉处理。制定停用、数据删除和凭据轮换流程。Aeris 中退出账户不会注销 mailcow 邮箱。

分别备份 Aeris 的账户库和 mailcow 的邮件、配置、密钥与数据库。安排两套恢复演练。[Aeris 备份流程](deployment.md)、[mailcow 备份工具](https://docs.mailcow.email/backup/)
