<h1 align="center">
  <img src="public/aeris.svg" width="68" alt=""><br>
  Aeris
</h1>

<p align="center">采用液态玻璃设计的自托管中文网页邮箱<br>支持 Gmail、Outlook、IMAP 和自有域名邮箱</p>

<p align="center">
  <a href="#快速体验">快速体验</a> · <a href="docs/guide.md">使用指南</a> · <a href="docs/deployment.md">自托管</a> · <a href="docs/admin.md">站长后台</a>
</p>

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/screenshots/reader-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/reader.jpg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/reader-dark.gif">
  <img src="docs/screenshots/reader.gif" width="100%" alt="Aeris 双栏阅读。切换邮件时，左侧选中行从右侧阅读窗拉开，滑到下一封信，再与阅读窗融为一体。">
</picture>

## 快速体验

安装 [Node.js 24](https://nodejs.org/en/download) 后，在终端运行以下命令。

```sh
git clone https://github.com/YumeGod/Aeris.git
cd Aeris
npm ci
npm run preview:all
```

打开[模拟邮箱](http://127.0.0.1:5174/)，直接点「登录」。读一读「第一批样书到了」，给自己写封信，或逛逛[模拟站长后台](http://127.0.0.1:5174/admin)。

预览只用本机测试数据，不会向外投递邮件。请勿输入真实密码。按 Ctrl + C 停止，重启后数据重置。

## 从收信到回信

电脑上，点开一封信，选中行与右侧阅读窗连成一片玻璃。切换邮件时，玻璃边缘随之拉伸、分离，再轻轻合拢。手机上，点开邮件进入单栏阅读，从左边缘右滑即可回到列表。

<p align="center">
  <img src="docs/screenshots/mobile-inbox.jpg" width="31%" alt="手机收件箱，按未读和附件筛选">
  <img src="docs/screenshots/mobile-reader.jpg" width="31%" alt="深色模式下单栏阅读《潮汐来信》样书邮件">
  <img src="docs/screenshots/mobile-compose.jpg" width="31%" alt="在手机上回复样书邮件，草稿自动保存">
</p>

- **切换邮箱**　每个账户都有独立的收件箱、通讯录、签名和外观设置。
- **整理来信**　搜索历史邮件，批量归档，或用[邮件规则](docs/automation.md)自动分类。
- **安排发送**　用模板起草，预约发送时间，或给自己留出[撤销发送的时间](docs/mail-tools.md)。

## 接入自己的邮箱

| 你想做什么 | 从这里开始 |
| --- | --- |
| 连接已有邮箱 | [本机启动](docs/setup.md#本机启动)，默认开启 IMAP / SMTP |
| 使用 Google 或 Microsoft 登录 | [配置 OAuth 授权](docs/oauth.md) |
| 为自己的域名开通邮箱 | [连接 mailcow](docs/mailcow.md) |
| 部署给多人使用 | [配置登录入口](docs/setup.md#配置登录入口) · [部署与备份](docs/deployment.md) · [账户安全](docs/security.md) |

邮件原件留在邮箱服务商。连接凭据、草稿和个人设置加密保存在你使用的 Aeris 服务器上。请只在可信的站点绑定邮箱。
