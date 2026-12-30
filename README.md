<h1 align="center">
  <img src="public/aeris.svg" width="64" alt=""><br>
  Aeris
</h1>

<p align="center">
  <strong>采用液态玻璃设计的开源网页邮箱（Webmail），支持自托管</strong>
</p>

<p align="center">
  在同一界面管理 Gmail、Outlook 和其他 IMAP 邮箱，无需自建邮件服务器。<br>
  搭配 mailcow，还可以为自己的域名开通和管理邮箱。
</p>

<p align="center">
  <a href="#快速体验">快速体验</a> · <a href="#接入与部署">接入与部署</a> · <a href="docs/guide.md">使用指南</a> · <a href="docs/README.md">全部文档</a>
</p>

<picture>
  <source media="(prefers-reduced-motion: reduce) and (prefers-color-scheme: dark)" srcset="docs/screenshots/reader-dark.jpg">
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/reader.jpg">
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/reader-dark.gif">
  <img src="docs/screenshots/reader.gif" width="100%" alt="Aeris 双栏阅读。在样书封面和两封往来邮件之间切换时，选中行随玻璃边缘拉伸、分离，再与阅读窗贴合。">
</picture>

## 从收件箱到附件

左侧的玻璃高光随指针拉伸、融合，右侧按会话展示来信与回复。点开附件即可预览表格、图片和 PDF。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/screenshots/liquid-glass.png">
  <img src="docs/screenshots/liquid-glass.gif" width="100%" alt="左侧，水滴高光从筛选栏滑到「分享会当天的分工表」。右侧，在深色阅读窗里打开 CSV 附件，查看时间、事项和负责人。">
</picture>

- **整理来信**　搜索历史邮件、批量归档，或用[邮件规则](docs/automation.md)自动分类。
- **撰写邮件**　用模板起草，预约发送，或为普通邮件设置 [5 至 30 秒的撤销时间](docs/mail-tools.md#写信与投递)。
- **管理账户**　每个邮箱都有独立的通讯录、签名和偏好设置。可开启[双重验证](docs/security.md#开启双重验证)，远程退出其他设备。

## 快速体验

安装 [Node.js 24](https://nodejs.org/en/download) 后，运行本地演示。

```sh
git clone https://github.com/YumeGod/Aeris.git
cd Aeris
npm ci
npm run preview:all
```

进入[模拟邮箱](http://127.0.0.1:5174/)，直接点「登录」。在「分享会当天的分工表」里预览附件，或体验[模拟站长后台](http://127.0.0.1:5174/admin)。

演示使用模拟账户，不向外投递邮件。请勿输入真实密码。按 `Ctrl + C` 停止，重启后数据重置。

## 接入与部署

首次部署时，在项目目录运行 `npm ci` 和 `npm run setup`。按提示完成[安装向导](docs/installation.md)，再运行 `npm start`。

| 使用场景 | 配置指南 |
| --- | --- |
| 连接已有邮箱 | [Google 与 Microsoft OAuth](docs/oauth.md) · [IMAP / SMTP](docs/setup.md#配置登录入口) |
| 运营自己的域名邮箱 | [接入邮件服务器](docs/mailcow.md) · [开放注册与审核](docs/admin.md#注册策略) |
| 部署与维护 | [版本发布](docs/release.md) · [Docker Compose 与备份](docs/deployment.md) · [站长后台](docs/admin.md#正式启用) |

**数据存在哪里？** 邮件原件由邮箱服务商保存。Aeris 服务器[加密保存](docs/guide.md#账户和存储)外接邮箱凭据、通讯录、偏好、草稿和待发邮件（含附件）。草稿默认也同步到支持写入的原邮箱。请只在可信站点绑定邮箱。

---

<p align="center">
  <a href="docs/setup.md#开发和测试">开发与测试</a> · <a href="LICENSE">AGPL-3.0-only</a> · 第三方组件和素材遵循各自的许可条款
</p>
