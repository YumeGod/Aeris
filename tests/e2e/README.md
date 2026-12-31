# Aeris 界面回归检查

[Aeris](../../README.md) · [文档目录](../../docs/README.md) · [第一次运行](#第一次运行) · [出现差异时](#出现差异时)

每个场景都在独立的本机模拟邮箱中运行，使用随机端口和临时数据。无需启动站点、填写配置或提供真实邮箱。测试结束后清理临时数据。

## 第一次运行

在仓库根目录使用 Node.js 24。完整检查需要 Chromium、WebKit 和可用的 WebGL。

```sh
npm ci
npx playwright install chromium webkit
npm run test:ui
```

| 要检查的内容 | 命令 |
| --- | --- |
| Chromium 中的操作、按压和水滴融合 | `npm run test:e2e` |
| WebKit 中的相同场景 | `npm run test:ui -- --project=webkit` |
| 关闭 WebGL 后的基本操作 | `npm run test:ui -- --project=fallback` |
| 与已确认的画面逐项对比 | `npm run test:visual` |
| 全部浏览器项目 | `npm run test:ui` |
| 既有逻辑、动效算法和服务端测试 | `npm test` |

这些 npm 命令已指定 [Playwright 配置](../../config/playwright.config.mjs)。直接使用 Playwright 时，请写成 `npx playwright test -c config/playwright.config.mjs`，可在后面追加项目名或筛选条件。

## 这些检查保护什么

- [交互](interactions.spec.mjs)检查读信立即返回、收发详情、附件预览、写信与丢弃确认、连续关闭两层弹窗以及 320 像素宽的触控操作。
- [账户切换](accounts.spec.mjs)检查两个邮箱独立保留阅读和编辑状态。[收件箱](mailbox.spec.mjs)检查归档后用快捷键撤销，邮件、列表选中项与焦点能一起恢复。[写信](composer.spec.mjs)检查收件人确认、收起草稿和重新编辑。
- [动效](motion.spec.mjs)用真实指针跨过侧栏、邮件行和两组工具栏，读取 WebGL 实际使用的参数。检查两滴水同时可见、中心分开、仍有连接，以及离开后的回缩。按压目标为原尺寸的 98.2%，系统开启减少动态效果时应取消缩放。
- [写信工具栏与双栏换信](surfaces.spec.mjs)检查鼠标停留时键盘焦点带动的水滴、展开格式栏后的焦点顺序，以及换信时余波消散和选中行重新贴合。关闭 WebGL 后也执行相同操作。
- [视觉](visual.spec.mjs)以 `68fc222` 为初版基准。静态页面固定模拟日期并开启减少动态效果，另用正常动效单独比较「全部」和「未读」之间的连接轮廓。普通交互与动效测试使用真实时钟。测试使用原有着色器，不替换页面样式。

![筛选按钮的融合轮廓](baselines/filter-merge.png)

基准图采自 macOS 15、Apple Silicon 和锁文件指定的 Chromium，简体中文、上海时区，桌面 1220 × 810，手机 390 × 844。字体和显卡会影响像素结果。跨平台遇到差异时，先核对系统和浏览器版本，再在基准环境复查。

## 出现差异时

1. 在 `test-results/` 对照预期图、实际图和差异图，或用 `npx playwright show-trace <trace.zip 的路径>` 查看失败过程。
2. 如果改动只涉及内部重构，保留原图并排查原因。普通测试不会生成缺失的基准，也不会更新现有图片。
3. 对于已确认的设计调整，只更新相应场景。例如更新登录页后，检查 Git 中的图片差异，再运行完整检查。

```sh
npm run test:visual -- --grep '登录卡片' --update-snapshots=all
npm run test:ui
```

## 代码规范与自动检查

`npm run lint` 检查全仓库的 JS、TS 和 TSX。直接调用 ESLint 时，在根目录运行 `npx eslint -c config/eslint.config.mjs . --max-warnings=0`。

`npm run format:check` 检查工程配置、浏览器测试和发布脚本。修改现有文件时保持局部变更，避免整库格式化掩盖界面改动。新增文件可用 `npx prettier --write 文件路径` 格式化。

GitHub Actions 在 Ubuntu 上执行代码检查、构建、原有测试、部署验证和无 WebGL 的 Chromium 交互检查。更改界面、动效或渲染代码时，在支持 WebGL 的基准机上运行 `npm run test:ui`，同时检查实机观感。
