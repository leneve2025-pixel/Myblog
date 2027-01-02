# xiaohaiblog.dpdns.org — GitHub 存储版

个人博客，Express + GitHub 仓库存储，可直接部署到 Render。反馈平台已迁移至独立的 [XPAX 反馈站](https://xpax.onrender.com)，旧入口 `/feedback` 会 302 跳转过去。

## 架构

- **后端**：Node.js / Express，`server.js`（零额外 SDK 依赖，Node 18+ 内置 fetch 调 GitHub API）
- **存储**：GitHub 数据仓库（默认 `leneve2025-pixel/Myblogdata`），不再依赖树莓派 SSH
  - `index.json` 文章索引 / `users.json` 用户 / `config.json` 站点配置
  - `posts/` 文章与评论 / `uploads/` 上传图片（Git Data API 写 blob，支持较大文件）
- **前端**：单文件 `public/index.html`（MD3 深色主题）
- 写入通过 Git Data API（blob → tree → commit → ref）完成，失败自动重试，避免 sha 冲突

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `GITHUB_TOKEN` | 无（**必填**） | 有数据仓库 `Contents: Read and write` 权限的 GitHub Token |
| `GITHUB_REPO` | `leneve2025-pixel/Myblogdata` | 数据仓库 `owner/repo` |
| `GITHUB_BRANCH` | `main` | 数据分支 |
| `GITHUB_DATA_PREFIX` | 空 | 数据在仓库内的子目录（可选） |
| `FILE_STORAGE` | `github` | 附件存储：`github`（压缩包分片写入数据仓库）或 `lanzou`（压缩后上传蓝奏云，需 <100MB） |
| `LANZOU_COOKIE` | 空 | `FILE_STORAGE=lanzou` 时必填：登录蓝奏云后的浏览器 Cookie（含 `ylogin`、`phpdisk_info`、`PHPSESSID`） |
| `LANZOU_FOLDER_ID` | `-1` | 蓝奏云目标文件夹 id（`-1` 为根目录） |
| `LANZOU_SHARE_DOMAIN` | `https://www.lanzouo.com` | 取不到分享域名时的回退域名 |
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

## 文章梯子路径

点击文章卡片时，前端先向服务端请求 `GET /api/posts/:id/ladder`，服务端计算文章文件（剔除阅读数、评论等动态字段）的 **MD5 后 5 位** 并返回，前端再用 `/p/<后5位>` 作为「梯子路径」打开文章：

- 地址栏显示形如 `/p/3fa9c`，可直接分享，服务端会把 5 位梯子码解析回对应文章
- 旧的 `/p/<文章id>` 链接仍然可用
- 阅读数与评论不会改变梯子码；修改文章标题或正文后梯子码会随之变化

## 反馈平台

反馈已迁移到独立的 **XPAX 反馈站**：https://xpax.onrender.com （独立仓库 `leneve2025-pixel/nyanlight-feedback`）。

- 首页「反馈」导航与页脚「反馈平台」入口均指向 XPAX 反馈站
- 旧路径 `/feedback` 302 跳转到 XPAX 反馈站

## 绑定 GitHub（现有账号）

登录任意现有账号（用户名 / 密码登录或 GitHub 登录后）→ 管理后台 →「GitHub 账号绑定」：

- 点「绑定 GitHub」授权后，当前账号会记录 GitHub 身份（`githubId`、`github`）；之后直接点「使用 GitHub 登录」就会进入这个现有账号
- 一个 GitHub 只能绑定一个账号；可随时「解绑 GitHub」
- GitHub 登录只按已绑定的 GitHub 身份匹配，不会按同名用户名自动关联

## GitHub 登录

登录区支持「使用 GitHub 登录」（与 XPAX 反馈站共用同一个 GitHub OAuth App）：

- 首次 GitHub 登录会自动在 `users.json` 创建普通用户（`role: user`，用户名取 GitHub login，显示名取 GitHub 名称，头像取 GitHub 头像）
- 若 GitHub login 与已有用户名一致，会自动绑定该账号并登录
- 环境变量：`GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET`（对应 GitHub OAuth App），可选 `GITHUB_OAUTH_REDIRECT_URI`（默认 `<站点地址>/api/auth/github/callback`）
- GitHub OAuth App 的 Redirect URI 需包含 `https://xiaohaiblog.dpdns.org/api/auth/github/callback`（自定义域名）；`GITHUB_OAUTH_REDIRECT_URI` 默认指向该回调

## 文章删除管理页（多选）

文章删除管理页是顶级页面，直接访问 `/delete`（或点顶部导航「删除文章」、管理后台「我的文章」下方入口）：独立页面列出全部文章，支持单篇勾选、全选 / 取消全选，点「删除所选」批量调用 `POST /api/posts/batch-delete`（超级管理员可删全部，普通管理员仅能删自己的文章，无权限的条目会置灰）。

## 用户注册 / 管理员邀请码

登录页提供「注册一个」入口：`POST /api/auth/register`（`username` 3-20 位字母数字下划线、`password` 6-64 位、可选 `displayName`、可选 `invite`），注册后自动登录。不填邀请码为普通 `user`（可评论）；填写管理员邀请码则为 `admin`（可发布文章）。

管理员邀请码由超级管理员在后台「管理员邀请码」生成：5×5 共 25 位（每 5 位一组），字符集剔除 `A` `D` `F` `0` `1`，一次性使用、用完失效，未使用的可撤销；接口为 `GET/POST /api/admin/invites` 与 `DELETE /api/admin/invites/:code`。

## 默认管理员

- 用户名：`xiaohai`，密码：`114514`（登录后请在后台修改）

## 注意

- 原树莓派 SSH 部署方式已移除（Render 无法直连树莓派）；`deploy.js` / `上传.bat` 为旧版树莓派脚本，可忽略。
- 图片上传经 GitHub 存储，单文件建议 ≤ 5MB。

## 附件上传（自动压缩 + 蓝奏云存储）

- 上传附件后服务端自动用 **7z（LZMA2，`-mx=9` 极限压缩）** 压缩，单个原始文件最大 **100MB**。
- `FILE_STORAGE=github`（默认）：压缩包按 40MB 分片写入数据仓库，下载 `GET /api/files/:id` 时拼接返回 `.7z`。
- `FILE_STORAGE=lanzou`：压缩包必须小于 **100MB**（蓝奏云免费版单文件上限），超过会直接返回 413 并提示压缩后体积；不超过则通过蓝奏云网页接口上传到蓝奏云，`GET /api/files/:id` 会 302 跳到蓝奏云分享页，读者在蓝奏云页面下载。
- 蓝奏云接入用的是网页端非官方接口，需要 `LANZOU_COOKIE`（登录后浏览器 Cookie）；接口或 Cookie 失效时上传会返回明确的失败原因，改回 `FILE_STORAGE=github` 即可退回分片方案。
- 本地联调可用 `LANZOU_API_BASE` 指向模拟服务；`LANZOU_MAX_MB` 可改上限（默认 100）。

## 本地草稿

「发布」页与管理后台的「快捷发布」表单都支持本地草稿：标题 / 封面 / 正文自动保存到浏览器 `localStorage`（发布页 `blog_draft`、后台快捷发布 `blog_admin_draft`，含保存时间），输入防抖 250ms，并在页面刷新、关闭或切后台（`beforeunload` / `pagehide` / `visibilitychange`）时立即落盘。下次进入对应页面会弹出「发现未发布的草稿（发布页 / 管理后台快捷发布）」，可点「使用草稿」继续编辑、「删除草稿」清空，或「暂不使用」先放着；发布成功后对应草稿自动清除。

## Microsoft 登录

博客支持 GitHub 与 Microsoft 两种第三方登录（登录卡片「使用 Microsoft 登录」），以及用户名密码注册 / 登录。登录后可在管理后台「Microsoft 账号绑定」中把 Microsoft 账号绑定到现有账号。

配置（Render 环境变量）：

- `MICROSOFT_CLIENT_ID`：Azure / Entra 应用注册的「应用程序(客户端) ID」
- `MICROSOFT_CLIENT_SECRET`：客户端密码「值」
- `MICROSOFT_TENANT`：默认 `common`（同时支持个人与工作/学校账号）
- 重定向 URI 填 `https://xiaohaiblog.dpdns.org/api/auth/microsoft/callback`（应用注册 → 身份验证 → 添加 Web 平台 URI）
