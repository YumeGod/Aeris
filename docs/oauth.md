# 配置 Gmail 和 Outlook 登录

[Aeris](../README.md) · [文档目录](README.md) · [回调地址](#1-选择回调地址) · [注册应用](#2-注册应用) · [启用登录](#3-在-aeris-中启用) · [排查问题](#4-测试和排查)

**使用邮箱**　在登录页或「添加邮箱」中点 Google 或 Microsoft 图标，按提示授权，再设置独立的 Aeris 密码。已用「其他邮箱」手动连接过同一地址？请从[账户设置切换到 OAuth](security.md#将手动连接切换为-oauth)，可保留原有草稿和偏好。

**配置站点**　两个入口默认关闭，可单独启用。首次安装时，[安装向导](installation.md)会显示所选服务商的回调地址。只需为启用的服务商注册应用。

## 1. 选择回调地址

在对应控制台登记**重定向 URI**。建议将测试和生产应用分开。托管时替换示例域名，路径末尾不加斜杠。

| 服务商 | 环境 | 重定向 URI |
| --- | --- | --- |
| Google | 本机 | `http://127.0.0.1:5173/api/mail/oauth/google/callback` |
| Microsoft | 本机 | `http://localhost:5173/api/mail/oauth/microsoft/callback` |
| Google | 托管 | `https://webmail.example.com/api/mail/oauth/google/callback` |
| Microsoft | 托管 | `https://webmail.example.com/api/mail/oauth/microsoft/callback` |

**本机的两个主机名不同。** Google 用 `127.0.0.1`，Microsoft 用 `localhost`。将 `5173` 换成实际服务端口，`npm run preview` 使用 `45173`。授权后浏览器会回到发起登录的站点。

## 2. 注册应用

### Google · Gmail

1. 在 [Google Cloud 控制台](https://console.cloud.google.com/auth/clients)选择项目，配置品牌、受众和数据访问权限。外部应用处于测试阶段时，先添加[测试用户](https://support.google.com/cloud/answer/15549945?hl=en)。
2. 创建 [Web 应用客户端](https://developers.google.com/identity/protocols/oauth2/web-server)，在「已获授权的重定向 URI」中填入上表地址，保存客户端 ID 和密钥。
3. 核对 `openid`、`email`、`profile` 和 `https://mail.google.com/`。Aeris 请求离线访问，以便重新登录时刷新令牌。Gmail 的 [IMAP 和 SMTP](https://developers.google.com/workspace/gmail/imap/xoauth2-protocol) 需要完整邮件权限。

> [!IMPORTANT]
> `https://mail.google.com/` 允许读写、发送和永久删除邮件。公开发布前，请核对[受限权限](https://developers.google.com/workspace/gmail/api/auth/scopes)、豁免条件和[验证要求](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)。准备域名、主页、隐私政策、用途说明、数据处理说明及演示材料。除获豁免外，公开应用需通过验证。托管时服务器会接触邮件内容，还需完成适用的年度第三方安全评估。

### Microsoft · Outlook

1. 在 [Microsoft Entra 管理中心](https://entra.microsoft.com/)打开「应用注册」，[新建应用](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)。Aeris 使用 [`/common` 端点](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols)。若同时支持 Microsoft 365 工作或学校账户和 Outlook.com，受众选任意组织目录及个人 Microsoft 账户。
2. [登记回调](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-redirect-uri)并保存应用程序 ID。托管时选择 **Web** 平台，在「证书和密码」创建客户端密钥，保存密钥的**值**和到期日。本机可同样配置，或选「移动和桌面应用程序」[公共客户端](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)并留空密钥。请勿选单页应用平台。
3. 在 Office 365 Exchange Online 添加两项[委托权限](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)。仅授予 Microsoft Graph 邮件权限无法连接。按租户策略取得管理员同意并核对[发布者验证](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview)。

| 用途 | Aeris 请求的范围 |
| --- | --- |
| 身份及持续授权 | `openid`、`email`、`profile`、`offline_access` |
| 收信 | `https://outlook.office.com/IMAP.AccessAsUser.All` |
| 发信 | `https://outlook.office.com/SMTP.Send` |

[Outlook.com 个人账户](https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com)需在邮箱设置中开启 IMAP。[Exchange Online](https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission) 还需核对组织与邮箱的 SMTP AUTH 策略。安全默认设置可能禁用该协议。仅在组织允许时为需要的邮箱启用，若策略禁止则无法接入。

## 3. 在 Aeris 中启用

| 安装方式 | 在哪里填凭据 |
| --- | --- |
| 安装向导 | 选择 Google 或 Microsoft，填入 ID 和密钥。后续修改安装目录中的 `aeris.config.json`，默认位于 `~/.config/aeris/installation/`。勿混用手动部署变量 |
| 本机手动配置 | 复制[配置模板](../config/aeris.config.example.json)为项目根目录的 `aeris.config.json`，也可用 `AERIS_CONFIG_FILE` 指定文件 |
| 托管手动配置 | 按[部署指南](deployment.md)设置独立 JSON 和[服务环境变量](../config/.env.example)。两家都使用 Web 应用凭据，`AERIS_PUBLIC_ORIGIN` 须与回调地址的 HTTPS 来源一致 |

**手动配置示例**　只开放两种 OAuth 登录。只用一家时，把另一项改为 `false`。已有站点按需保留原域名和 IMAP 配置。

```json
{
  "login": { "domain": false, "google": true, "microsoft": true, "imap": false },
  "oauth": {
    "google": { "clientId": "", "clientSecret": "" },
    "microsoft": { "clientId": "", "clientSecret": "" }
  }
}
```

可以在受保护的 JSON 中填入凭据，也可通过以下变量提供。全部使用变量时可省略 `oauth`，仍需打开对应的 `login` 开关。

```dotenv
AERIS_GOOGLE_CLIENT_ID=
AERIS_GOOGLE_CLIENT_SECRET=
AERIS_MICROSOFT_CLIENT_ID=
AERIS_MICROSOFT_CLIENT_SECRET=
```

本机手动配置按字段依次读取非空进程变量、根目录 `.env.local` 中的上述四项、JSON 值。托管时只读取进程变量和 JSON。修改后重启服务，使用 Compose 时重新创建容器。

> [!CAUTION]
> 关闭某家 OAuth 入口后，已绑定该服务商的用户也无法再用 Aeris 密码登录。`login.imap` 仅控制手动连接入口，关闭它不影响 OAuth 收发邮件。

[应用凭据](https://developers.google.com/identity/protocols/oauth2/policies)仅放在服务端，与账户库主密钥分开保管。勿将密钥、令牌或带授权参数的回调地址放入前端、仓库、聊天、工单或日志。

### 第一次绑定与后续登录

1. 在原浏览器中授权，保留站点 Cookie。首次绑定时，按提示在 **5 分钟内**设置 12 至 256 个字符的 Aeris 密码。
2. Aeris 会验证 IMAP 和 SMTP 连接，并将刷新令牌加密保存到本站账户库。未获得持续访问权限时，需重新授权或检查组织策略。
3. 以后可用完整邮箱地址和 Aeris 密码登录，仍需连通原邮箱。若站点仅开放 OAuth，请先点「使用 Aeris 密码登录」。令牌轮换时 Aeris 会更新记录。重新授权时请选择原服务商和原邮箱。

退出 Aeris 只结束本站会话。若要撤销授权，请在 Google 或 Microsoft 账户中操作。

## 4. 测试和排查

本机运行 `npm run config:check` 核对入口。容器部署按[检查并启动](deployment.md#检查并启动)操作。配置检查不连接服务商。用测试邮箱实际授权、同步并打开邮件，向获准的测试地址发信。退出后用 Aeris 密码登录，确认草稿、标签和外观仍在。

| 现象 | 优先检查 |
| --- | --- |
| 未显示登录图标 | 确认加载的配置路径、`login` 开关、应用凭据和服务重启状态 |
| 回调地址不匹配 | 逐项对照平台类型、协议、主机名、端口、路径和末尾斜杠 |
| 授权过期 | 请求有效 10 分钟，回调后的一次性凭证有效 2 分钟。保留原浏览器与 Cookie，避免并行授权。服务重启会中断授权 |
| 已授权，仍连不上 | 检查邮箱许可、协议开关、组织策略和出站网络。IMAP 和 SMTP 均须验证通过 |
| 重新登录后数据缺失 | 核对站点、登录方式、邮箱身份、账户库目录、主密钥版本和客户端 ID。旧版 IndexedDB 数据不会自动迁移 |

**Microsoft 密钥轮换**　尽量在原应用注册中更换密钥。Aeris 按服务商、租户和身份令牌的 [`sub`](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference) 识别用户。更换应用 ID 可能让同一用户被识别为新账户，请先验证身份映射和数据迁移方案。
