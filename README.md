<h1 align="center">
  <img src="public/aeris.svg" width="68" alt=""><br>
  Aeris
</h1>

<p align="center"><strong>采用液态玻璃设计的开源网页邮箱（Webmail），支持自托管</strong></p>

<p align="center">
  在同一界面管理 Gmail、Outlook 等已有邮箱，无需自建邮件服务器。<br>
  搭配 mailcow，还可以为自己的域名开通和管理邮箱。
</p>

<p align="center">
  <a href="#快速体验">快速体验</a> · <a href="#接入与部署">接入与部署</a> · <a href="#指针下的液态玻璃">液态玻璃</a> · <a href="docs/guide.md">使用指南</a> · <a href="docs/admin.md">站长后台</a>
</p>

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/screenshots/reader-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/reader.jpg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/reader-dark.gif">
  <img src="docs/screenshots/reader.gif" width="100%" alt="Aeris 双栏阅读。切换邮件时，左侧选中行从右侧阅读窗拉开，滑到下一封信，再与阅读窗融为一体。">
</picture>

## 核心功能

- **切换邮箱**　每个邮箱都有独立的收件箱、通讯录、签名和外观设置。界面支持简体中文、繁体中文和英语。
- **整理来信**　搜索历史邮件、批量归档，或在同步时按[邮件规则](docs/automation.md)整理新邮件。
- **撰写邮件**　用模板起草，预约发送，或为普通邮件留出 [5 至 30 秒的撤销时间](docs/mail-tools.md#写信与投递)。
- **账户安全**　启用[双重验证](docs/security.md#开启双重验证)，查看登录记录，远程退出其他设备。
- **站点管理**　管理用户、查看安全日志。开放邮箱注册后，还可[审核申请、发放邀请码](docs/admin.md#注册策略)。

## 指针下的液态玻璃

从「收件箱」滑向「星标邮件」，再划过几封来信。玻璃边缘随指针贴合、拉伸，再轻轻分开。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/liquid-glass.png">
  <img src="docs/screenshots/liquid-glass.gif" width="100%" alt="浅色侧栏的高光在收件箱、星标邮件与草稿箱之间滑动。深色收件箱里，高光沿筛选栏移动，相邻的邮件行短暂相连后分开。">
</picture>

## 快速体验

安装 [Node.js 24](https://nodejs.org/en/download) 后，在终端启动本地演示，无需绑定真实邮箱。

```sh
git clone https://github.com/YumeGod/Aeris.git
cd Aeris
npm ci
npm run preview:all
```

打开[模拟邮箱](http://127.0.0.1:5174/)，直接点「登录」，试着给自己写封信。也可以进入[模拟站长后台](http://127.0.0.1:5174/admin)查看用户和站点设置。

预览仅在本机运行，不会向外投递邮件。请勿输入真实密码。按 `Ctrl + C` 停止，重启后数据重置。

## 接入与部署

首次部署时，安装依赖后运行 `npm run setup`，跟随[安装向导](docs/installation.md)选择登录方式、配置站长后台。完成后运行 `npm start`。也可以[手动配置](docs/setup.md#配置登录入口)。

| 你想做什么 | 从这里开始 |
| --- | --- |
| 在本机收发真实邮件 | [本机启动](docs/setup.md#本机启动) · [绑定已有邮箱](docs/guide.md#如何登录) |
| 用 Google 或 Microsoft 登录 | [配置 OAuth 授权](docs/oauth.md) |
| 使用自己的邮箱域名 | [接入现有邮件服务器](docs/mailcow.md#3-先开放已有邮箱登录) · [用 mailcow 开放注册](docs/mailcow.md#4-可选的自助开户) |
| 部署给多人使用 | [Docker Compose 部署与备份](docs/deployment.md) · [启用站长后台](docs/admin.md#正式启用) |

## 隐私与存储

邮件原件由邮箱服务商保存。Aeris 通过 IMAP 同步邮件，按需读取正文和附件，通过 SMTP 发信。

Aeris 服务器[加密保存](docs/guide.md#账户和存储)外接邮箱凭据、通讯录、设置、草稿和待发邮件（含附件）。新建或编辑的草稿默认也同步至支持写入的原邮箱，可在「设置 → 常规」关闭。请只在可信站点绑定邮箱。

## 许可证

Aeris 源代码采用 [AGPL-3.0-only](LICENSE) 许可证。第三方组件和素材遵循各自的许可条款。
