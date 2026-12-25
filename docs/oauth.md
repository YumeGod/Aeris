# 配置 Gmail 和 Outlook 登录

**邮箱用户**在登录页或「添加邮箱」窗口直接点 Google 或 Microsoft 图标，在官方页面授权。只会显示管理员已启用的图标。「其他邮箱」用于手动连接 IMAP / SMTP。首次授权后设置独立的 Aeris 登录密码，以后可以用完整邮箱地址和 Aeris 密码登录。需要重新授权时，点原服务商的图标并选择原邮箱。

**站点管理员和本机使用者**按下文配置应用。模板默认关闭两个 OAuth 入口。授权应用的客户端 ID 和密钥只填入自己控制的配置文件或服务环境，无需发到聊天里。不要提交凭据、包含授权参数的回调链接或令牌到仓库、工单和日志。[Google OAuth 凭据管理要求](https://developers.google.com/identity/protocols/oauth2/policies)

## 1. 选择回调地址

在服务商控制台登记下表中对应的**重定向 URI**。生产环境和本机测试建议分开注册。生产环境将域名替换为实际站点域名，路径末尾不加斜杠。

| 环境 | Google | Microsoft |
| --- | --- | --- |
| 本机默认端口 | `http://127.0.0.1:5173/api/mail/oauth/google/callback` | `http://localhost:5173/api/mail/oauth/microsoft/callback` |
| 托管站点 | `https://webmail.example.com/api/mail/oauth/google/callback` | `https://webmail.example.com/api/mail/oauth/microsoft/callback` |

本机的 Google 使用 `127.0.0.1`，Microsoft 使用 `localhost`。本机回调地址根据实际服务端口生成。使用 `npm run preview` 时端口为 45173。请保留原浏览器窗口及站点 Cookie，授权完成后 Aeris 会回到发起登录的地址。

## 2. 注册应用

### Google · Gmail

1. 在 [Google Cloud 控制台](https://console.cloud.google.com/auth/clients)选择项目，配置 Google Auth Platform 的品牌、受众与数据访问权限。如果选择外部受众且应用仍在测试阶段，将用于验证的邮箱加入测试用户。[Google 受众与测试用户](https://support.google.com/cloud/answer/15549945?hl=en)
2. 创建 **Web 应用**类型的 OAuth 客户端，把表中对应地址填到「已获授权的重定向 URI」。授权请求中的地址须与控制台登记值精确一致。[Google Web 服务端 OAuth 指南](https://developers.google.com/identity/protocols/oauth2/web-server)
3. Aeris 请求 `openid`、`email`、`profile` 和 `https://mail.google.com/`，并请求离线访问以便重新登录时获取有效的访问令牌。请在数据访问权限中核对完整邮件范围。Gmail 的 IMAP 和 SMTP 使用这一范围，仅授权基本账户资料无法收发邮件。[Gmail IMAP 与 SMTP OAuth](https://developers.google.com/workspace/gmail/imap/xoauth2-protocol)
4. 将凭据填入下文的配置文件，或分别写入 `AERIS_GOOGLE_CLIENT_ID` 和 `AERIS_GOOGLE_CLIENT_SECRET`。

**对外发布前**，确认业务确实需要整个邮箱的访问权限。该范围属于受限权限，可读写、发送和永久删除邮件。除符合豁免条件外，公开应用须通过受限权限验证。托管版由服务器接触邮件内容，须按 Google 的规则完成适用的年度第三方安全评估。准备好域名、应用主页、隐私政策、权限用途、数据处理说明和演示材料。[Gmail 权限范围](https://developers.google.com/workspace/gmail/api/auth/scopes)、[Google 受限权限验证](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification)

### Microsoft · Outlook

1. 在 [Microsoft Entra 管理中心](https://entra.microsoft.com/)的「应用注册」中新建应用。Aeris 使用 `/common` 授权端点。若要同时支持 Microsoft 365 工作或学校账户和 Outlook.com 个人账户，选择支持任意组织目录及个人 Microsoft 账户的受众。[应用注册](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)、[Microsoft 身份平台端点](https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols)
2. **托管版选择 Web 平台**，登记 HTTPS 回调，并在「证书和密码」中创建客户端密钥。记录应用程序的客户端 ID 和密钥的「值」。本机也可用 Web 平台及密钥，或选择「移动和桌面应用程序」公共客户端、登记本机回调并留空密钥。不要选单页应用平台。[重定向 URI 配置](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-redirect-uri)、[授权码流程](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow)
3. 在 API 权限中添加 Office 365 Exchange Online 的 **委托权限** `IMAP.AccessAsUser.All` 和 `SMTP.Send`。Aeris 请求的完整范围为 `openid`、`email`、`profile`、`offline_access`、`https://outlook.office.com/IMAP.AccessAsUser.All` 和 `https://outlook.office.com/SMTP.Send`。仅配置 Microsoft Graph 的邮件读取或发送权限无法替代这些协议权限。[Microsoft 邮件协议 OAuth 指南](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth)
4. 将凭据填入下文的配置文件，或分别写入 `AERIS_MICROSOFT_CLIENT_ID`、`AERIS_MICROSOFT_CLIENT_SECRET`。记录密钥到期日，提前安排替换。按目标租户策略取得管理员同意，并检查发布者验证要求。[Microsoft 发布者验证](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview)

**授权成功后仍须验证 IMAP 和 SMTP AUTH。** Aeris 登录时会逐一检查两者。个人 Outlook.com 账户先在邮箱设置中开启 IMAP。Exchange Online 由管理员核对组织与目标邮箱的 SMTP AUTH 策略，安全默认设置可能会禁用该协议。请按组织安全要求评估，仅为确有需要的邮箱配置访问。若策略不允许，当前版本无法接入该邮箱。[Outlook.com 协议设置](https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com)、[Exchange Online SMTP AUTH 设置](https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission)

## 3. 在 Aeris 中启用

首次启动前复制 [aeris.config.example.json](../aeris.config.example.json) 为 `aeris.config.json`，或通过 `AERIS_CONFIG_FILE` 指定独立文件。下例仅开放 Google 和 Microsoft。只使用一家时，将另一家的开关改为 `false`。已有站点可以保留域名和手动连接的预设。

```json
{
  "login": { "domain": false, "google": true, "microsoft": true, "imap": false },
  "oauth": {
    "google": { "clientId": "", "clientSecret": "" },
    "microsoft": { "clientId": "", "clientSecret": "" }
  }
}
```

可以直接在受保护的 JSON 中填写 `clientId` 和 `clientSecret`。如果凭据全部通过下列环境变量提供，可以省略整个 `oauth` 节。只填写已启用服务商的凭据。仅设置环境变量不会自动打开对应入口。

```dotenv
AERIS_GOOGLE_CLIENT_ID=
AERIS_GOOGLE_CLIENT_SECRET=
AERIS_MICROSOFT_CLIENT_ID=
AERIS_MICROSOFT_CLIENT_SECRET=
```

- **本机**按字段优先读取非空进程环境变量，其次读取项目根目录 `.env.local` 中的这四个字段，最后使用 JSON 中的值。维护配置后重新启动服务。
- **托管**按[部署指南](deployment.md)配置独立 JSON 文件和 [Compose 环境变量](../.env.example)。非空环境变量覆盖 JSON 中的值。托管版不读取 `.env.local`，两家服务商都要使用 Web 应用凭据。保持 `AERIS_PUBLIC_ORIGIN` 与回调地址的来源一致，修改配置后重新创建容器。
- **保护凭据**。应用凭据由服务器读取，不要放进前端构建变量。OAuth 客户端密钥和账户库主密钥需要分别保管。

关闭 `login.google` 或 `login.microsoft` 后，通过该服务商授权绑定的账户也无法再用 Aeris 密码登录。手动 IMAP 绑定由 `login.imap` 单独控制。关闭这个入口不会影响 OAuth 使用 IMAP 和 SMTP 收发邮件。

### 第一次绑定与后续登录

回调完成后首次绑定需要在 5 分钟内设置 12 至 256 个字符的独立 Aeris 密码。登录同时检查 IMAP 和 SMTP。若服务商没有返回可持续使用的刷新令牌，绑定不会完成，请重新授权或检查组织策略。

Aeris 将用户的刷新令牌加密保存到本机或托管账户库，服务商轮换令牌时更新记录。每次用 Aeris 密码登录都要能恢复上游连接。退出 Aeris 只结束会话，若需撤销授权，请在 Google 或 Microsoft 账户中撤销。已绑定同一外部邮箱的用户应沿用原绑定方式。

## 4. 测试和排查

用有权限的测试账户，在同一浏览器中完成服务商授权。检查邮箱地址、同步和打开邮件，再用获准的受控目标地址单独验证发送。退出后重新登录，检查原有草稿、标签和外观能否恢复。自动化测试不能替代真实服务商授权、发信验证和上线审核。

| 现象 | 优先检查 |
| --- | --- |
| 登录按钮未出现 | 核对 `login.google` 或 `login.microsoft`、客户端凭据和实际加载的 JSON 路径。本机用 `npm run config:check` 检查入口，确认已重启服务 |
| 回调地址不匹配 | 平台类型、协议、主机名、端口、路径和末尾斜杠，特别是本机两个不同的主机名 |
| 登录流程过期 | 使用原浏览器，允许站点 Cookie，避免同时开启多个授权流程。Aeris 的授权请求有效 10 分钟，回调后的一次性凭证有效 2 分钟。重启服务会丢失进行中的授权 |
| 授权成功但连不上邮箱 | 邮箱许可、协议开关、组织策略和服务器到服务商的出站网络。IMAP 和 SMTP 都必须能通过验证 |
| 重新登录后原数据未出现 | 确认使用同一站点、登录方式和邮箱身份。检查账户库目录、主密钥版本和客户端 ID。旧本机版 IndexedDB 数据不会自动迁移 |

更换 Microsoft 凭据时，优先在原应用注册下轮换密钥。Aeris 用提供商、租户和身份令牌的 `sub` 区分 OAuth 账户。Microsoft 的 `sub` 与应用 ID 相关，改用新应用可能将同一用户识别为不同账户。需要更换应用时，先验证身份映射与数据迁移方案。[Microsoft 身份令牌声明](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference)
