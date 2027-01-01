# MyBlog — GitHub 存储版

个人博客，Express + GitHub 仓库存储，可直接部署到 Render。内置 MD3E 风格的**反馈 / 漏洞追踪平台**（`/feedback`）。

## 架构

- **后端**：Node.js / Express，`server.js`（零额外 SDK 依赖，Node 18+ 内置 fetch 调 GitHub API）
- **存储**：GitHub 数据仓库（默认 `leneve2025-pixel/Myblogdata`），不再依赖树莓派 SSH
  - `index.json` 文章索引 / `users.json` 用户 / `config.json` 站点配置 / `feedback.json` 反馈平台数据
  - `posts/` 文章与评论 / `uploads/` 上传图片（Git Data API 写 blob，支持较大文件）
- **前端**：单文件 `public/index.html`（MD3 深色主题）；反馈平台 `public/feedback.html` + `public/feedback-app.js`（MD3E 风格）
- 写入通过 Git Data API（blob → tree → commit → ref）完成，失败自动重试，避免 sha 冲突

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GITHUB_TOKEN` | 无（**必填**） | 有数据仓库 `Contents: Read and write` 权限的 GitHub Token |
| `GITHUB_REPO` | `leneve2025-pixel/Myblogdata` | 数据仓库 `owner/repo` |
| `GITHUB_BRANCH` | `main` | 数据分支 |
| `GITHUB_DATA_PREFIX` | 空 | 数据在仓库内的子目录（可选） |
| `SESSION_SECRET` | 内置 | 会话加密密钥，建议部署时改成随机串 |
| `SUPER_ADMIN_USER` / `SUPER_ADMIN_PASS` | `xiaohai` / `114514` | 初始超管（首次初始化生效，**上线后请改密码**） |
| `PORT` | `3000` | 监听端口 |

## 本地运行

```bash
npm install
set GITHUB_TOKEN=ghp_xxx   # PowerShell: $env:GITHUB_TOKEN="ghp_xxx"
npm start                  # http://localhost:3000
```

## 部署到 Render

1. Render → New → Web Service → 选择本仓库
2. Build Command：`npm install --omit=dev`，Start Command：`npm start`
3. Environment 添加 `GITHUB_TOKEN`（数据仓库 `Myblogdata` 的 Contents 读写权限）
4. `render.yaml` 已内置 `GITHUB_REPO=leneve2025-pixel/Myblogdata`、`GITHUB_BRANCH=main`

## 反馈平台（`/feedback`）

- 首页：统计 + 七类分类（AVE 想法 / BVE 严重问题 / CVE 非严重问题 / DVE 重大安全事故 / EVE 后端安全事故 / FVE 前端安全事故 / GVE 上游问题）
- 工单列表：状态 / 分类筛选、搜索、排序
- 工单详情：审核结论横幅、点赞、收藏、评论、上下篇
- 提交反馈：编号自动生成 `[类别]VE[YY]-[M]-[D]`，表单草稿本地缓存
- 角色：USER / 管理员切换；管理员可在「审核面板」改状态并发布官方「是否修复」结论（服务端校验管理员会话）
- 数据存于数据仓库 `feedback.json`

## 默认管理员

- 用户名：`xiaohai`，密码：`114514`（登录后请在后台修改）

## 注意

- 原树莓派 SSH 部署方式已移除（Render 无法直连树莓派）；`deploy.js` / `上传.bat` 为旧版树莓派脚本，可忽略。
- 图片上传经 GitHub 存储，单文件建议 ≤ 5MB。
