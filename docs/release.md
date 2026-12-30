# 版本发布

[Aeris](../README.md) · [文档目录](README.md) · [安装发布包](#安装发布包) · [发布新版本](#发布新版本) · [升级与回滚](deployment.md#升级与回滚)

**只有推送新的版本标签才会发布。** 站点由站长自行升级，发布流程不会连接生产服务器。

| 操作 | 结果 |
| --- | --- |
| 推送分支或提交合并请求 | 检查代码、构建、测试、依赖审计、浏览器交互、安装包和容器启动 |
| 在 Actions → Aeris 选择 Run workflow | 运行同一套检查，保留候选安装包、校验文件和镜像 `image.tar` 三天 |
| 推送 `v1.2.3-rc.1` | 检查通过后创建预发布版和同版本镜像 |
| 推送 `v1.2.3` | 检查通过后创建正式版和同版本镜像 |

下文版本号仅作示例。可用版本以 [GitHub Releases](https://github.com/YumeGod/Aeris/releases) 为准。

## 安装发布包

**Docker · Linux x86-64**　从发布说明复制包含 `@sha256:` 的 `AERIS_IMAGE`，按[部署指南](deployment.md#1-验证配置)启动。镜像按完整版本发布，如 `ghcr.io/yumegod/aeris:1.2.3`，不更新 `latest`。镜像访问权限取决于仓库的包设置。

**Node.js 24**　将同一版本的 `aeris-1.2.3.tar.gz` 和 `SHA256SUMS` 下载到空目录。请选择预构建包，GitHub 自动生成的源码压缩包仍需编译。

```sh
shasum -a 256 --check SHA256SUMS &&
  tar -xzf aeris-1.2.3.tar.gz &&
  cd aeris-1.2.3 &&
  npm ci --omit=dev --ignore-scripts
```

首次安装运行 `npm run setup`，按[向导](installation.md#2-设置站点)创建站点。已有站点沿用原配置、数据目录和主密钥。运行 `npm run config:check` 确认配置后，用 `npm start` 启动。

升级前备份并保留旧版本。回退时先停新实例，再切回原镜像摘要或旧版目录。数据库兼容性不明确时，先做[隔离恢复演练](deployment.md#隔离恢复演练)。

## 发布新版本

1. **定版本**　修复问题递增补丁号，兼容的新功能递增次版本号，不兼容的调整递增主版本号。可加 `-rc.1`，不使用 `+` 构建元数据。运行 `npm version 1.2.3 --no-git-tag-version`，将 `package.json` 和 `package-lock.json` 一起提交审核。
2. **演练**　确认目标提交已合入主分支、检查通过、工作区干净。首次发布建议先手动运行一次工作流，并限制 `v*` 标签的创建和修改权限。
3. **打标签**　在该提交上执行以下命令。最后一步会触发发布。

```sh
version=$(node scripts/release-version.mjs) &&
  npm run release:check -- "v$version" &&
  git tag -a "v$version" -m "Aeris $version" &&
  git push origin "refs/tags/v$version"
```

[工作流](../.github/workflows/ci.yml)复用验证过的安装包和镜像。只有发布任务用 `GITHUB_TOKEN` 写入 [GitHub Packages](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images) 和 [GitHub Release](https://cli.github.com/manual/gh_release_create)，自动附上变更说明、镜像摘要、安装包和校验文件。发布后确认目标用户有权拉取镜像。

<details>
<summary>本地验证与失败处理</summary>

- 本地已运行 `npm ci` 后，执行 `npm run release:pack` 和 `bash scripts/check-package.sh`，可在临时目录验证解压、安装和启动。输出在 `release/`。
- 标签与项目版本不符、远端标签被移动、同名 Release 或草稿已存在时，先核对版本和提交。不要移动已发布的标签。
- 镜像上传后若发布中断，在候选文件保留期内优先重跑失败的任务。仅当已有镜像与验证过的镜像一致时才会复用。若已有草稿，核对附件并人工处理草稿。镜像冲突时改用新版本。
- 遇到权限错误，请核对 Actions 的仓库写入权限及对应镜像包的写入权限。无需把生产站点密钥交给 Actions。

</details>
