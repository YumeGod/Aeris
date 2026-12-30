# 安装与配置

[返回首页](../README.md) · [本机启动](#本机启动) · [模拟体验](#本地全功能模拟) · [登录入口](#配置登录入口) · [部署与验收](#单实例部署与验收) · [开发和测试](#开发和测试)

Aeris 用 Node.js 通过 IMAP 收信、SMTP 发信。接入已有邮箱时，可以直接使用邮箱服务商的收发服务器。为自己的域名开通新邮箱时，请先准备 [mailcow](mailcow.md)。

## 首次安装

安装 Node.js 24 后，在项目根目录运行 `npm ci`、`npm run setup`。在本机浏览器打开终端打印的地址，用一次性安装码进入[安装向导](installation.md)。向导完成后运行 `npm start`。已有手动配置的站点可继续沿用原有启动方式。

## 本机启动

安装 [Node.js 24](https://nodejs.org/en/download) 和 npm。在项目根目录执行以下命令。

```sh
npm ci
npm run build
npm start
```

打开 [本机 Aeris](http://127.0.0.1:5173/)。保持终端运行，按 Ctrl + C 停止。默认只监听 `127.0.0.1:5173`。本机使用时不要设置 `AERIS_PUBLIC_ORIGIN`。

未使用向导且没有手动配置时，默认只开启 IMAP / SMTP。首次使用时，点「添加已有邮箱」，填写邮箱地址与授权码，核对收发服务器，再设置独立的 Aeris 密码。下次用完整邮箱地址和 Aeris 密码登录。点头像可以添加或切换邮箱。详见[各种邮箱的登录方式](guide.md#如何登录)。

## 本地全功能模拟

在项目根目录执行 `npm ci` 安装依赖后，运行 `npm run preview:all`，打开[登录页](http://127.0.0.1:5174/?show=login)。可以使用预填账号登录，或直接点 Google、Microsoft 图标体验模拟授权。点[创建邮箱](http://127.0.0.1:5174/?show=create)体验注册，点[其他邮箱](http://127.0.0.1:5174/?show=connect)直接进入 IMAP / SMTP 连接表单。默认账号为 `yume@yumegod.com`，测试密码为 `AerisDemo2026!`，邀请码为 `AERIS`。

打开[模拟站长后台](http://127.0.0.1:5174/admin)，点击「进入后台」。仅本地模拟版会自动填入本次启动生成的临时密钥。在「用户与邮箱」切换本站用户与域名邮箱，在「系统与配置」查看运行状态和登录配置。详见[后台导航](admin.md#管理范围)。

想先看某个组合，可以运行 `AERIS_PREVIEW_LOGIN=google,microsoft npm run preview:all`。预览仅显示所选入口，支持用逗号组合 `domain`、`google`、`microsoft`、`imap`，不会修改正式配置。仅开放 OAuth 时，首页优先显示授权按钮，已绑定的用户还可以选择「使用 Aeris 密码登录」。

仅使用虚构资料。预览独立监听本机，使用临时数据库和示例邮件，无需配置真实服务。Google 和 Microsoft 跳过第三方网页并模拟授权成功。创建邮箱、收发信和连接设置均在本地模拟，邮件不会投递到外部。给当前测试地址写信时，收件箱会增加一封未读副本，方便检查排版和通知。按 Ctrl + C 停止，重新启动后模拟账号和邮件恢复初始状态。

## 配置登录入口

未指定配置文件且根目录下没有 `aeris.config.json` 时，Aeris 会读取[配置模板](../aeris.config.example.json)。如需调整登录方式，请在本机复制一份配置，保留已有文件。以下命令适用于 macOS 和 Linux。

```sh
if [ ! -e aeris.config.json ]; then
  (umask 077 && cp aeris.config.example.json aeris.config.json)
fi
```

站长在 `aeris.config.json` 顶层的 `login` 中选择登录方式。四个开关都要写成 `true` 或 `false`，至少打开一个。`domain`、`external` 和两个 OAuth 应用里都不支持 `enabled` 字段。

例如只提供 Google 和 Microsoft 登录时，无需自建邮件服务器。按 [OAuth 指南](oauth.md)通过环境变量提供两套应用凭据后，整个配置文件只需写下面这些内容。

```json
{
  "login": { "domain": false, "google": true, "microsoft": true, "imap": false }
}
```

使用[完整模板](../aeris.config.example.json)时，只需调整 `login` 并填好启用项的参数。关闭入口时可以保留原有配置和预设。

| 站点开放范围 | 自有域名 `domain` | Google `google` | Microsoft `microsoft` | 手动绑定 `imap` |
| --- | --- | --- | --- | --- |
| 仅其他邮箱，模板默认 | false | false | false | true |
| 仅自有域名 | true | false | false | false |
| 自有域名和其他邮箱 | true | false | false | true |
| 自有域名和 Google | true | true | false | false |
| 仅 Google 和 Microsoft | false | true | true | false |
| 全部开放 | true | true | true | true |

只开放 OAuth 时，已绑定的用户仍可用邮箱地址和 Aeris 密码返回账户。**关闭某个入口后，通过该方式绑定的账户也无法再用密码登录**，已有绑定和草稿会保留。

密码登录框按自有域名、Gmail、Outlook、手动邮箱预设的顺序列出可用后缀，重复项只出现一次。只有一个后缀时自动补全。输入或粘贴包含 `@` 的地址时，以输入内容为准。选后缀只补全地址，首次使用 Google 或 Microsoft 仍需点相应的授权按钮。

`login.imap` 只控制手动连接 IMAP / SMTP。关闭它不影响自有域名和 OAuth 的收发。反过来，关闭 Google 授权后，如果仍开放手动绑定，符合规则的 Gmail 邮箱仍可能通过应用专用密码接入。需要限制服务商时，请关闭手动绑定，或禁用自定义服务器并只保留允许的预设。

| 字段 | 作用 |
| --- | --- |
| `domain.name`、`domain.imap`、`domain.smtp` | 开启 `login.domain` 时填写自己的邮箱域名、收发主机和端口。见[自有域名示例](mailcow.md) |
| `domain.registration` | 默认 `closed` 只允许已有域名邮箱登录。`mailcow` 会在上游真实开通邮箱。启用后，[注册与邀请](admin.md#注册策略)的初始策略为「固定邀请码」或「公开注册」，**未配置邀请码时会向公众开放注册** |
| `domain.passwordChange` | 可选。设置为 `mailcow` 时，Aeris 通过 `domain.mailcow.origin` 提供站内改密。省略时随 mailcow 注册一同启用。关闭注册也可单独启用改密，无需管理员密钥。设为 `disabled` 可单独关闭。详见[支持范围](mailcow.md#在-aeris-内修改密码) |
| `domain.passwordRecovery` | 自有域名默认开启，省略时为 `mailcow`。配置 [mailcow 地址和独立的恢复 API 密钥](mailcow.md#自有邮箱密码找回)后即可使用。设为 `disabled` 可单独关闭，不影响注册或改密 |
| `external.allowCustom` | 允许用户填写公网 IMAP 和 SMTP 主机。若开启 `login.imap` 且禁止自定义，须至少提供一个预设，手动连接仅限这些预设 |
| `external.presets` | 按邮箱域名指定完整收发参数。模板包含 QQ、163、126、iCloud、Yahoo、Gmail 等 |
| `oauth.google`、`oauth.microsoft` | 分别提供已启用应用的 `clientId` 和 `clientSecret`，也可以用环境变量提供 |

保存后在项目根目录运行 `npm run config:check` 核对实际启用的入口，检查通过后重启服务。命令不输出密钥，也不测试真实收发或授权。可以用 `AERIS_CONFIG_FILE` 指向独立 JSON 文件。显式指定的路径不可读时会停止启动。未指定路径且项目根目录没有实际配置时才回退到模板。实际配置文件可能包含明文密钥，已从仓库和镜像构建上下文中排除。

## 从旧版升级

旧本机版的 IndexedDB 数据留在原浏览器中，不会自动迁移到账户库。升级前先保留需要的草稿和附件。托管版请先备份数据库和配置，沿用原主密钥和数据卷，按[登录配置](#配置登录入口)核对开放范围。切换登录方式或更改服务器前，先在隔离环境验证历史数据能恢复。

## 单实例部署与验收

[部署指南](deployment.md)包括密钥生成、容器启动、监控、在线快照和隔离恢复。用 [Compose 环境变量模板](../.env.example)核对配置。仅静态托管 `dist/` 无法提供邮件 API。当前设计使用一个 Node.js 进程、本地 SQLite 和内存会话，不支持多副本或自动故障转移。

上线前逐项验证以下内容。

- Aeris 主机只有 Caddy 暴露 Web 端口，证书、HTTPS 跳转、`/healthz` 和 `/readyz` 正常，5173 不可从公网直连。
- 按需完成 OAuth 应用审核及授权，核对 mailcow 域名、配额、邀请码和 DNS。用获准测试账户验证真实回调、收发连接、账户隔离、退出和重启后的恢复。发信只投递到受控测试地址。
- 验证账户卷权限和主密钥备份，演练隔离恢复、回滚与告警。落实容量评估、用户准入、滥用处置和数据删除流程。

## 开发和测试

- `npm run dev` 启动本机开发服务。构建后可用 `npm run preview` 在 45173 端口预览。预览端口有独立的 OAuth 回调地址，默认使用同一账户库。需要隔离测试数据时，请设置独立的 `AERIS_DATA_DIR`。
- `npm test` 运行自动化测试，涵盖邮件操作、协议与接口、OAuth 流程、存储、账户隔离和动效。测试使用替身、临时数据库与回环服务，不需要外部邮箱。真实授权、投递和公网可达性需单独验收。
- [网页入口](../src/start.tsx)、[服务入口](../server/start.mjs)、[邮件接口](../server/api.mjs)、[OAuth](../server/oauth.mjs) 和 [账户库](../server/vault.mjs) 在服务端运行。[账户持久化](../src/persistence.ts) 负责草稿、标签和偏好设置的保存与恢复。
- [雨霁](after-rain.md)和[烟雨、晚汐](landscapes.md)记录背景素材来源。[登录页](../src/login.frag)与[邮箱](../src/glass.frag)共用[玻璃光照](../src/glassLight.glsl)和[波纹与惯性计算](../src/glassWave.ts)。[动效参数](../src/motion.ts)控制拉伸、回缩与余光。WebGL 不可用时保留 CSS 和 SVG 效果。
