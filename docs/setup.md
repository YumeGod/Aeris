# 安装与配置

[Aeris](../README.md) · [文档目录](README.md) · [模拟体验](#本地全功能模拟) · [登录配置](#配置登录入口) · [开发和测试](#开发和测试)

Aeris 通过 IMAP 收信、SMTP 发信。连接已有邮箱可直接使用服务商的收发服务器。要为自己的域名开通新邮箱，请先准备 [mailcow](mailcow.md)。

| 你想做什么 | 从这里开始 |
| --- | --- |
| 先看看邮箱和站长后台 | [本地模拟](#本地全功能模拟)，无需真实账号 |
| 第一次安装 | [安装向导](#首次安装)，按提示设置站点 |
| 在本机手动配置或使用已有配置 | [本机启动](#本机启动)，连接真实邮箱 |
| 用 Docker 对外提供服务 | [单实例部署与验收](#单实例部署与验收) |

## 首次安装

以下本机命令需要 [Node.js 24](https://nodejs.org/en/download) 和 npm。在项目根目录运行安装向导。

```sh
npm ci
npm run setup
```

向导会自动构建应用。打开终端显示的本机地址，输入一次性安装码，按[安装向导](installation.md)完成配置。回到终端执行以下命令。

```sh
npm run config:check
npm start
```

本机模式下打开 [Aeris](http://127.0.0.1:5173/)。若选择 HTTPS 托管，请在启动前[配置反向代理](deployment.md#准备主机)，禁止公网直连应用端口。

## 本机启动

已通过向导安装的站点直接运行 `npm start`。**手动安装**可跳过向导，在项目根目录运行以下命令。

```sh
npm ci
npm run build
npm start
```

打开 [本机 Aeris](http://127.0.0.1:5173/)。默认仅监听 `127.0.0.1:5173`，请勿为本机模式设置 `AERIS_PUBLIC_ORIGIN`。保持终端运行，按 `Ctrl + C` 停止。

未配置时，手动安装默认只开放 IMAP / SMTP。第一次使用时，点「添加已有邮箱」，填写地址和授权码，核对收发服务器，再设置独立的 Aeris 密码。以后用完整邮箱地址和 Aeris 密码登录，点头像添加或切换邮箱。详见[登录方式](guide.md#如何登录)。

## 本地全功能模拟

在项目根目录运行以下命令。模拟服务使用本机临时数据库，不向外投递邮件。**不要输入真实密码**。按 `Ctrl + C` 停止，重启后数据重置。

```sh
npm ci
npm run preview:all
```

| 入口 | 可以试试 |
| --- | --- |
| [登录页](http://127.0.0.1:5174/?show=login) | 使用预填账号登录，或点 Google、Microsoft 图标模拟授权 |
| [创建邮箱](http://127.0.0.1:5174/?show=create) | 用邀请码 `AERIS` 注册，给自己发信，查看未读提醒和排版 |
| [其他邮箱](http://127.0.0.1:5174/?show=connect) | 填写模拟 IMAP / SMTP 参数 |
| [站长后台](http://127.0.0.1:5174/admin) | 点「进入后台」，查看[用户、域名邮箱和系统配置](admin.md#管理范围) |

默认测试账号为 `yume@yumegod.com`，密码为 `AerisDemo2026!`。只有模拟版会预填本次启动生成的临时站长密钥。

只看部分入口时，可用逗号组合 `domain`、`google`、`microsoft`、`imap`，不会改变正式配置。例如仅预览两个 OAuth 入口时，在 macOS 或 Linux 上运行以下命令。

```sh
AERIS_PREVIEW_LOGIN=google,microsoft npm run preview:all
```

## 配置登录入口

### 找到配置文件

| 安装方式 | 编辑位置 |
| --- | --- |
| 安装向导 | 安装目录下的 `aeris.config.json`，默认目录为 `~/.config/aeris/installation` |
| 本机手动安装 | `AERIS_CONFIG_FILE` 指定的路径，未指定时用项目根目录的 `aeris.config.json` |
| Docker Compose | 宿主机上的[独立配置文件](deployment.md#一次性配置)，示例为 `/etc/aeris/aeris.config.json` |

手动安装时，只有未指定路径且根目录没有配置文件，才会回退到[示例模板](../config/aeris.config.example.json)。显式指定的文件不可读时，服务会停止启动。需要本机配置副本时，可在 macOS 或 Linux 上运行以下命令，保留已有文件。

```sh
if [ ! -e aeris.config.json ]; then
  (umask 077 && cp config/aeris.config.example.json aeris.config.json)
fi
```

配置可能包含明文密钥。根目录的 `aeris.config.json` 已从仓库和镜像构建上下文排除，请勿公开或提交实际配置。

### 选择开放范围

顶层 `login` 的四个开关都必须填写 `true` 或 `false`，至少开启一项。不要在 `domain`、`external` 或 OAuth 应用中添加 `enabled` 字段。停用入口时可保留原有参数及预设。

| 开放范围 | `domain` | `google` | `microsoft` | `imap` |
| --- | :---: | :---: | :---: | :---: |
| 其他邮箱（模板默认） | false | false | false | true |
| 自有域名 | true | false | false | false |
| 自有域名和其他邮箱 | true | false | false | true |
| 自有域名和 Google | true | true | false | false |
| Google 和 Microsoft | false | true | true | false |
| 全部开放 | true | true | true | true |

例如，手动安装时按 [OAuth 指南](oauth.md)用环境变量提供两套应用凭据，配置文件就可以只写以下内容。

```json
{
  "login": { "domain": false, "google": true, "microsoft": true, "imap": false }
}
```

### 填写对应参数

| 字段 | 设置 |
| --- | --- |
| `domain.name`、`domain.imap`、`domain.smtp` | [自有邮箱域名与收发主机](mailcow.md)，IMAP 端口为 993，SMTP 为 465 或 587 |
| `domain.registration` | 默认 `closed` 仅允许已有邮箱登录。`mailcow` 在上游真实开户，请核对[注册策略](admin.md#注册策略) |
| `domain.passwordChange` | 省略时随注册启用。设为 `mailcow` 并填写 `domain.mailcow.origin` 可单独启用[站内改密](mailcow.md#在-aeris-内修改密码)，无需管理员密钥。设为 `disabled` 关闭 |
| `domain.passwordRecovery` | 默认 `mailcow`，需[配置恢复地址和独立密钥](mailcow.md#自有邮箱密码找回)。设为 `disabled` 可单独关闭 |
| `oauth.google`、`oauth.microsoft` | 分别填写 `clientId` 和 `clientSecret`，手动安装也可用环境变量 |
| `external.allowCustom` | 是否允许用户填写公网收发主机。开启 `login.imap` 且禁止自定义时，至少保留一个预设 |
| `external.presets` | 按域名提供完整的收发参数。模板包含 QQ、163、126、iCloud、Yahoo、Gmail 等，不可与已启用的自有域名重复 |

> [!IMPORTANT]
> 手动配置 mailcow 注册且后台策略跟随配置时，**没有邀请码就会公开注册**。安装向导会要求填写初始邀请码。

### 检查并生效

本机运行 `npm run config:check`，确认开放范围后重启服务。检查不会输出密钥或连接真实邮箱。容器部署按[检查并启动](deployment.md#检查并启动)操作。

- **地址补全**　依次列出自有域名、Gmail、Outlook 和手动预设，自动去重。只有一个后缀时自动补全，输入或粘贴 `@` 后以原文为准。首次 OAuth 登录仍须点授权按钮。
- **已有账户**　只开放 OAuth 时，已绑定用户仍可选择「使用 Aeris 密码登录」。关闭某个入口后，通过该入口绑定的账户也无法再用密码登录，绑定和草稿会保留。
- **限制服务商**　`login.imap` 只控制手动绑定，不影响自有域名和 OAuth 的收发。关闭 Google 授权后，Gmail 用户仍可能用应用专用密码手动接入。需要限制时，关闭手动绑定，或禁止自定义并只保留允许的预设。

## 从旧版升级

旧本机版的 IndexedDB 数据留在原浏览器，不会自动迁移。升级前先保留草稿和附件。托管站点先备份数据库和配置，保留原主密钥与数据卷，按[登录配置](#配置登录入口)核对开放范围。切换登录方式或服务器前先做[隔离恢复演练](deployment.md#隔离恢复演练)。

## 单实例部署与验收

Aeris 使用单个 Node.js 进程、本地 SQLite 和内存会话。仅托管 `dist/` 无法提供邮件 API。当前不支持多副本或自动故障转移。

1. 按[部署指南](deployment.md)准备主机、密钥和容器，核对[环境变量](../config/.env.example)。
2. 按需完成 OAuth 应用审核，核对 mailcow 域名、配额、邀请码和 DNS。用授权测试账户验证回调与收发，只向受控地址测试发信。
3. 完成[上线验收与监控](deployment.md#上线验收和监控)，演练备份、恢复和回滚。

## 开发和测试

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 本机开发，端口 5173 |
| `npm run build` 后运行 `npm run preview` | 预览构建结果，端口 45173，需单独登记 OAuth 回调地址 |
| `npm test` | 检查邮件操作、协议、接口、OAuth、存储、账户隔离与动效。使用临时数据库与回环服务，无需外部邮箱 |
| `npm run test:ui` | [浏览器回归检查](../tests/e2e/README.md)，覆盖收发件人详情、弹窗、触控、玻璃融合和截图对比 |

`dev` 和 `preview` 默认共用手动安装的本机账户库，不自动使用向导数据。可用独立的 `AERIS_DATA_DIR` 隔离测试资料。只想模拟收发请用 [`preview:all`](#本地全功能模拟)。真实授权、投递和公网可达性仍需单独验收。

### 代码导航

| 要修改的部分 | 从这里开始 |
| --- | --- |
| 部署模板与开发工具 | [配置目录](../config/)包括站点与环境变量示例，以及 ESLint、Prettier 和 Playwright 配置。开发服务器的 API 和文件访问规则由根目录的 [Vite 配置](../vite.config.mjs)加载 |
| 浏览器启动和邮箱状态 | [网页入口](../src/app/start.tsx) · [主界面](../src/app/main.tsx) · [各账户的阅读与编辑状态](../src/app/useMailboxSession.ts) |
| 邮箱导航与操作 | [侧栏](../src/features/mailbox/MailboxRail.tsx) · [列表](../src/features/mailbox/MailboxList.tsx) · [菜单](../src/features/mailbox/MailboxMenu.tsx) · [快捷键](../src/app/useMailboxKeys.ts) |
| 邮件与草稿 | [移动与撤销](../src/app/messageActions.ts) · [编辑与发送](../src/app/draftActions.ts) · [定时发送与提醒](../src/app/useMailboxAgenda.ts) |
| 单个功能的组件和样式 | [功能目录](../src/features/)中的 [收件箱](../src/features/mailbox/)、[读信](../src/features/reader/)、[写信](../src/features/composer/) 等 |
| 多页面共用的界面 | [通用组件](../src/components/) · [全局样式](../src/styles/) · [语言资源](../src/locales/) |
| 液态玻璃 | [邮箱渲染入口](../src/glass/renderer/glass.ts) · [界面元素与动效的对应关系](../src/glass/surfaces/mailbox.ts) · [折射与水滴计算](../src/glass/optics/) · [着色器](../src/glass/shaders/) |
| 交互与动画 | [布局与渲染时序](../src/app/useMailboxLayout.ts) · [切换与折返](../src/motion/transitions.ts) · [时长与曲线](../src/motion/motion.ts) · [惯性](../src/motion/inertia.ts) |
| 邮件数据和同步 | [邮件模型与操作](../src/domain/) · [请求与存储](../src/services/) |
| 服务端入口与请求分发 | [启动](../server/start.mjs) · [配置](../server/config/) · [请求分发](../server/api/router.mjs) · [登录](../server/api/login.mjs) · [会话](../server/api/sessions.mjs) · [邮件操作](../server/api/messages.mjs) |
| 账户与站点管理 | [认证](../server/auth/) · [站长后台](../server/admin/) · [mailcow](../server/mailcow/) |
| 收发邮件与持久化 | [邮件协议与投递](../server/mail/) · [账户库与队列存储](../server/storage/) |
| 测试 | [单元测试](../tests/unit/) · [集成测试](../tests/integration/) · [浏览器测试](../tests/e2e/) |

功能样式随组件存放。[网页入口](../src/app/start.tsx)按固定顺序加载跨页面样式，避免登录过渡和按需加载改变样式优先级。WebGL 不可用时保留 CSS 和 SVG 效果。背景素材来源见[雨霁](after-rain.md)和[烟雨、晚汐](landscapes.md)。

新增邮箱工具栏时，使用 [GlassToolbar](../src/components/GlassToolbar.tsx) 的 `kind` 指定交互方式。普通操作之间传递水滴，筛选栏保留选中项，格式栏允许多项同时启用。邮件行与阅读窗的连接由[同一组运动参数](../src/glass/optics/selectionSpring.ts)驱动 [WebGL 渲染](../src/glass/renderer/mailScene.ts)和 [SVG 轮廓](../src/glass/renderer/selectionOutline.ts)。修改后可按[界面测试说明](../tests/e2e/README.md)复查。
