// ============================================================
//  个人博客服务端（GitHub 存储版）
//  - 数据（index/users/config/posts/uploads/feedback）通过 GitHub Contents / Git Data API
//    存储在 GITHUB_REPO（默认 leneve2025-pixel/Myblogdata）
//  - 环境变量：GITHUB_TOKEN（必填）、GITHUB_REPO、GITHUB_BRANCH
//  - 启动：node server.js（默认端口 3000）
// ============================================================

const express = require('express');
const session = require('express-session');
const bodyParser = require('body-parser');
const crypto = require('crypto');
const multer = require('multer');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

// ============================================================
//  用户配置区
// ============================================================
const CONFIG = {
    GITHUB_TOKEN: process.env.GITHUB_TOKEN || '',
    GITHUB_REPO: process.env.GITHUB_REPO || 'leneve2025-pixel/Myblogdata',
    GITHUB_BRANCH: process.env.GITHUB_BRANCH || 'main',
    GITHUB_DATA_PREFIX: process.env.GITHUB_DATA_PREFIX || '',
    SUPER_ADMIN: {
        username: process.env.SUPER_ADMIN_USER || 'xiaohai',
        password: process.env.SUPER_ADMIN_PASS || '114514'
    },
    SESSION_SECRET: process.env.SESSION_SECRET || 'myblog-github-secret-key',
    CACHE_TTL: 300
};

if (!CONFIG.GITHUB_TOKEN) {
    console.error('❌ 缺少 GITHUB_TOKEN：请在环境变量中设置有 repo 权限的 GitHub Token');
    process.exit(1);
}
const GH_OWNER = CONFIG.GITHUB_REPO.split('/')[0];
const GH_REPO = CONFIG.GITHUB_REPO.split('/')[1];
if (!GH_OWNER || !GH_REPO) {
    console.error('❌ GITHUB_REPO 格式应为 owner/repo，当前：' + CONFIG.GITHUB_REPO);
    process.exit(1);
}
const GH_BRANCH = CONFIG.GITHUB_BRANCH;
const GH_PREFIX = CONFIG.GITHUB_DATA_PREFIX ? CONFIG.GITHUB_DATA_PREFIX.replace(/^\/+|\/+$/g, '') + '/' : '';

// ============================================================
//  GitHub 存储层（不依赖 octokit，Node 18+ 内置 fetch）
// ============================================================
function ghUrlPath(rel) {
    return (GH_PREFIX + rel).split('/').map(encodeURIComponent).join('/');
}

async function ghFetch(apiPath, opts) {
    const o = opts || {};
    const res = await fetch('https://api.github.com' + apiPath, {
        method: o.method || 'GET',
        headers: {
            'Authorization': 'Bearer ' + CONFIG.GITHUB_TOKEN,
            'Accept': o.accept || 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'myblog-github-storage'
        },
        body: o.body ? JSON.stringify(o.body) : undefined
    });
    return res;
}

async function ghJson(apiPath, opts) {
    const res = await ghFetch(apiPath, opts);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok) {
        const err = new Error((data && data.message) || ('GitHub 请求失败 (' + res.status + ')'));
        err.status = res.status;
        throw err;
    }
    return data;
}

function isNotFound(err) {
    if (!err) return false;
    if (err.status === 404) return true;
    return /no such file|not exist|enoent|eof/i.test(String(err.message || ''));
}

// 读取文本（不存在返回 null）
async function readRemote(rel) {
    const buf = await readRemoteBuffer(rel);
    return buf ? buf.toString('utf8') : null;
}

async function readRemoteBuffer(rel) {
    const res = await ghFetch('/repos/' + GH_OWNER + '/' + GH_REPO + '/contents/' + ghUrlPath(rel) + '?ref=' + encodeURIComponent(GH_BRANCH), { accept: 'application/vnd.github.raw' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('GitHub 读取失败 (' + res.status + ')');
    return Buffer.from(await res.arrayBuffer());
}

// 写入（Git Data API：blob → tree → commit → 更新 ref；支持二进制与较大文件）
async function writeRemoteBuffer(rel, buffer, message) {
    const repoBase = '/repos/' + GH_OWNER + '/' + GH_REPO;
    const filePath = (GH_PREFIX + rel);
    const blob = await ghJson(repoBase + '/git/blobs', {
        method: 'POST',
        body: { content: Buffer.from(buffer).toString('base64'), encoding: 'base64' }
    });
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            const ref = await ghJson(repoBase + '/git/ref/heads/' + encodeURIComponent(GH_BRANCH));
            const commitSha = ref.object.sha;
            const commit = await ghJson(repoBase + '/git/commits/' + commitSha);
            const tree = await ghJson(repoBase + '/git/trees', {
                method: 'POST',
                body: {
                    base_tree: commit.tree.sha,
                    tree: [{ path: filePath, mode: '100644', type: 'blob', sha: blob.sha }]
                }
            });
            const newCommit = await ghJson(repoBase + '/git/commits', {
                method: 'POST',
                body: { message: message || ('更新 ' + filePath), tree: tree.sha, parents: [commitSha] }
            });
            await ghJson(repoBase + '/git/refs/heads/' + encodeURIComponent(GH_BRANCH), {
                method: 'PATCH',
                body: { sha: newCommit.sha, force: false }
            });
            return;
        } catch (err) {
            if (attempt === 3) throw err;
            await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
        }
    }
}

async function writeRemote(rel, content, message) {
    await writeRemoteBuffer(rel, Buffer.from(String(content), 'utf8'), message);
}

// 删除（不存在则忽略）
async function deleteRemote(rel) {
    const repoBase = '/repos/' + GH_OWNER + '/' + GH_REPO;
    const enc = ghUrlPath(rel);
    let info;
    try {
        info = await ghJson(repoBase + '/contents/' + enc + '?ref=' + encodeURIComponent(GH_BRANCH));
    } catch (err) {
        if (err.status === 404) return;
        throw err;
    }
    try {
        await ghJson(repoBase + '/contents/' + enc, {
            method: 'DELETE',
            body: { message: '删除 ' + (GH_PREFIX + rel), sha: info.sha, branch: GH_BRANCH }
        });
    } catch (err) {
        if (err.status === 404) return;
        throw err;
    }
}

// 列出目录下文件名（不存在返回 []）
async function listRemote(relDir) {
    const repoBase = '/repos/' + GH_OWNER + '/' + GH_REPO;
    let data;
    try {
        data = await ghJson(repoBase + '/contents/' + ghUrlPath(relDir) + '?ref=' + encodeURIComponent(GH_BRANCH));
    } catch (err) {
        if (err.status === 404) return [];
        throw err;
    }
    if (!Array.isArray(data)) return [];
    return data.filter(i => i.type === 'file').map(i => i.name);
}

// ============================================================
//  内存缓存
// ============================================================
const cache = {
    index: null, indexTime: 0,
    users: null, usersTime: 0,
    config: null, configTime: 0,
    posts: {}
};

function isCacheValid(type) {
    const now = Date.now();
    if (type === 'index') return cache.index && (now - cache.indexTime) < CONFIG.CACHE_TTL * 1000;
    if (type === 'users') return cache.users && (now - cache.usersTime) < CONFIG.CACHE_TTL * 1000;
    if (type === 'config') return cache.config && (now - cache.configTime) < CONFIG.CACHE_TTL * 1000;
    return false;
}

function getPostCache(postId) {
    const entry = cache.posts[postId];
    if (entry && (Date.now() - entry.time) < CONFIG.CACHE_TTL * 1000) return entry.data;
    return null;
}

function setPostCache(postId, data) {
    cache.posts[postId] = { data, time: Date.now() };
}

function clearPostCache(postId) {
    delete cache.posts[postId];
}

const INDEX_PATH = 'index.json';
const POSTS_DIR = 'posts';
const USERS_PATH = 'users.json';
const CONFIG_PATH = 'config.json';

// ---------- 辅助函数 ----------
function generateId(title, content) {
    return crypto.createHash('md5').update(title + content).digest('hex').slice(0, 8);
}

// 读取客户端 cookie（无需额外依赖）
function getCookie(req, name) {
    const header = req.headers.cookie;
    if (!header) return null;
    const pair = header.split(';').map(c => c.trim()).find(c => c.startsWith(name + '='));
    if (!pair) return null;
    try { return decodeURIComponent(pair.slice(name.length + 1)); } catch { return null; }
}

// ---------- 索引 ----------
async function getIndex() {
    if (isCacheValid('index')) return cache.index;
    const content = await readRemote(INDEX_PATH);
    if (!content) return { posts: [] };
    try {
        const parsed = JSON.parse(content);
        if (!parsed.posts) parsed.posts = [];
        cache.index = parsed;
        cache.indexTime = Date.now();
        return parsed;
    } catch {
        return { posts: [] };
    }
}

async function saveIndex(index) {
    await writeRemote(INDEX_PATH, JSON.stringify(index, null, 2));
    cache.index = index;
    cache.indexTime = Date.now();
}

// ---------- 用户 ----------
async function getUsers() {
    if (isCacheValid('users')) return cache.users;
    const content = await readRemote(USERS_PATH);
    if (!content) return { users: [] };
    try {
        const parsed = JSON.parse(content);
        if (!parsed.users) parsed.users = [];
        cache.users = parsed;
        cache.usersTime = Date.now();
        return parsed;
    } catch {
        return { users: [] };
    }
}

async function saveUsers(usersData) {
    await writeRemote(USERS_PATH, JSON.stringify(usersData, null, 2));
    cache.users = usersData;
    cache.usersTime = Date.now();
}

// ---------- 配置 ----------
async function getConfig() {
    if (isCacheValid('config')) return cache.config;
    const content = await readRemote(CONFIG_PATH);
    if (!content) {
        return { blogTitle: '我的博客', themeColor: '#1A73E8', wallpaper: '' };
    }
    try {
        const parsed = JSON.parse(content);
        if (!parsed.blogTitle) parsed.blogTitle = '我的博客';
        if (!parsed.themeColor) parsed.themeColor = '#1A73E8';
        if (!parsed.wallpaper) parsed.wallpaper = '';
        cache.config = parsed;
        cache.configTime = Date.now();
        return parsed;
    } catch {
        return { blogTitle: '我的博客', themeColor: '#1A73E8', wallpaper: '' };
    }
}

async function saveConfig(config) {
    await writeRemote(CONFIG_PATH, JSON.stringify(config, null, 2));
    cache.config = config;
    cache.configTime = Date.now();
}

// ---------- 文章文件 ----------
async function getPostContent(postId) {
    const cached = getPostCache(postId);
    if (cached) return cached;
    const content = await readRemote(`${POSTS_DIR}/${postId}.json`);
    if (!content) return null;
    const parsed = JSON.parse(content);
    if (!parsed.comments) parsed.comments = [];
    setPostCache(postId, parsed);
    return parsed;
}

async function savePostContent(postId, postData) {
    await writeRemote(`${POSTS_DIR}/${postId}.json`, JSON.stringify(postData, null, 2));
    setPostCache(postId, postData);
}

async function deletePostFile(postId) {
    await deleteRemote(`${POSTS_DIR}/${postId}.json`);
    clearPostCache(postId);
}

// ---------- 初始化 ----------
async function initStorage(retries = 3) {
    for (let i = 0; i < retries; i++) {
        try {
            let index = await getIndex();
            if (!index.posts) {
                index = { posts: [] };
                await saveIndex(index);
            }
            const usersData = await getUsers();
            if (!usersData.users) usersData.users = [];
            const superExists = usersData.users.find(u => u.username === CONFIG.SUPER_ADMIN.username);
            if (!superExists) {
                usersData.users.push({
                    username: CONFIG.SUPER_ADMIN.username,
                    password: CONFIG.SUPER_ADMIN.password,
                    role: 'super_admin',
                    displayName: CONFIG.SUPER_ADMIN.username
                });
                await saveUsers(usersData);
            }
            const config = await getConfig();
            await saveConfig(config);
            console.log(`✅ GitHub 存储初始化完成（${CONFIG.GITHUB_REPO}@${CONFIG.GITHUB_BRANCH}）`);
            return;
        } catch (err) {
            console.error(`❌ 初始化尝试 ${i + 1}/${retries} 失败:`, err.message);
            if (i < retries - 1) await new Promise(r => setTimeout(r, 3000));
        }
    }
}

setTimeout(() => {
    initStorage().catch(console.error);
}, 2000);

// ============================================================
//  中间件
// ============================================================
app.use(bodyParser.json({ limit: '10mb' }));

// 会话（Cookie 持久化）
app.set('trust proxy', 1);
app.use(session({
    secret: CONFIG.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: 'auto',
        maxAge: 7 * 24 * 60 * 60 * 1000
    }
}));

// 静态文件
app.use(express.static(path.join(__dirname, 'public')));

// 反馈平台页面
app.get('/feedback', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'feedback.html'));
});

// ---------- 图片上传 ----------
const storage = multer.memoryStorage();
const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('只允许图片格式'), false);
        }
    }
});

app.post('/api/upload', isAdmin, upload.single('image'), async (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: '未上传文件' });
        const ext = (path.extname(req.file.originalname) || '.png').toLowerCase();
        const name = Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + ext;
        await writeRemoteBuffer('uploads/' + name, req.file.buffer, '上传图片: ' + name);
        res.json({ success: true, url: '/uploads/' + name });
    } catch (err) {
        console.error('上传错误:', err.message);
        res.status(500).json({ error: '上传失败: ' + err.message });
    }
});

// 图片访问（通过 SFTP 读取返回）
app.get('/uploads/:name', async (req, res) => {
    try {
        const name = path.basename(req.params.name);
        if (!/^[a-zA-Z0-9._-]+$/.test(name)) return res.status(400).json({ error: '非法文件名' });
        const buf = await readRemoteBuffer('uploads/' + name);
        if (!buf) return res.status(404).json({ error: '图片不存在' });
        const ext = path.extname(name).toLowerCase();
        const mime = {
            '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
            '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
            '.ico': 'image/x-icon', '.avif': 'image/avif'
        }[ext] || 'application/octet-stream';
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(buf);
    } catch (err) {
        if (isNotFound(err)) return res.status(404).json({ error: '图片不存在' });
        console.error('读取图片错误:', err.message);
        res.status(500).json({ error: '读取图片失败' });
    }
});

// ============================================================
//  辅助函数
// ============================================================
async function findUserByUsername(username) {
    const usersData = await getUsers();
    return usersData.users.find(u => u.username === username);
}

async function isAdmin(req, res, next) {
    try {
        if (!req.session.username) return res.status(401).json({ error: '未登录' });
        const user = await findUserByUsername(req.session.username);
        if (!user || (user.role !== 'admin' && user.role !== 'super_admin')) {
            return res.status(403).json({ error: '权限不足' });
        }
        req.user = user;
        next();
    } catch (err) {
        res.status(500).json({ error: '服务器错误' });
    }
}

async function isSuperAdmin(req, res, next) {
    try {
        if (!req.session.username) return res.status(401).json({ error: '未登录' });
        const user = await findUserByUsername(req.session.username);
        if (!user || user.role !== 'super_admin') {
            return res.status(403).json({ error: '需要超级管理员权限' });
        }
        req.user = user;
        next();
    } catch (err) {
        res.status(500).json({ error: '服务器错误' });
    }
}

// ============================================================
//  API 路由
// ============================================================

// ---------- 健康检查 ----------
app.get('/api/health', (req, res) => {
    res.json({ ok: true, storage: 'github', repo: CONFIG.GITHUB_REPO, branch: CONFIG.GITHUB_BRANCH });
});

// ---------- 认证 ----------
app.post('/api/auth/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        const user = await findUserByUsername(username);
        if (!user || user.password !== password) {
            return res.status(401).json({ error: '用户名或密码错误' });
        }
        req.session.username = username;
        res.json({
            success: true,
            user: {
                username: user.username,
                role: user.role,
                displayName: user.displayName || user.username
            }
        });
    } catch (err) {
        res.status(500).json({ error: '登录失败' });
    }
});

app.post('/api/auth/logout', (req, res) => {
    req.session.destroy();
    res.json({ success: true });
});

app.get('/api/auth/status', async (req, res) => {
    try {
        if (!req.session.username) return res.json({ isAdmin: false, user: null });
        const user = await findUserByUsername(req.session.username);
        if (!user) return res.json({ isAdmin: false, user: null });
        res.json({
            isAdmin: true,
            user: {
                username: user.username,
                role: user.role,
                displayName: user.displayName || user.username
            }
        });
    } catch (err) {
        res.status(500).json({ error: '服务器错误' });
    }
});

// ---------- 配置 ----------
app.get('/api/config', async (req, res) => {
    try {
        const config = await getConfig();
        res.json(config);
    } catch (err) {
        res.status(500).json({ error: '获取配置失败' });
    }
});

app.put('/api/config', isSuperAdmin, async (req, res) => {
    try {
        const { blogTitle, themeColor, wallpaper } = req.body;
        const config = await getConfig();
        if (blogTitle !== undefined) config.blogTitle = blogTitle.trim() || '我的博客';
        if (themeColor !== undefined) config.themeColor = themeColor;
        if (wallpaper !== undefined) config.wallpaper = wallpaper;
        await saveConfig(config);
        res.json({ success: true, config });
    } catch (err) {
        res.status(500).json({ error: '更新配置失败' });
    }
});

// ---------- 启动引导 ----------
app.get('/api/bootstrap', async (req, res) => {
    try {
        const [config, index, usersData] = await Promise.all([
            getConfig(),
            getIndex(),
            getUsers()
        ]);
        const userMap = {};
        (usersData.users || []).forEach(u => {
            userMap[u.username] = {
                displayName: u.displayName || u.username,
                avatar: u.avatar || ''
            };
        });
        const posts = (index.posts || []).map(p => {
            const user = userMap[p.author];
            return {
                ...p,
                authorDisplay: user ? user.displayName : (p.author || '未知'),
                authorAvatar: user ? user.avatar : ''
            };
        });
        let auth = { isAdmin: false, user: null };
        if (req.session && req.session.username) {
            const user = (usersData.users || []).find(u => u.username === req.session.username);
            if (user) {
                auth = {
                    isAdmin: true,
                    user: {
                        username: user.username,
                        role: user.role,
                        displayName: user.displayName || user.username
                    }
                };
            }
        }
        res.json({ config, posts, auth });
    } catch (err) {
        console.error('bootstrap 错误:', err.message);
        res.status(500).json({ error: '初始化失败: ' + err.message });
    }
});

// ---------- 用户管理 ----------
app.get('/api/users', isSuperAdmin, async (req, res) => {
    try {
        const usersData = await getUsers();
        const safeUsers = usersData.users.map(u => ({
            username: u.username,
            role: u.role,
            displayName: u.displayName || u.username,
            avatar: u.avatar || ''
        }));
        res.json({ users: safeUsers });
    } catch (err) {
        res.status(500).json({ error: '加载用户列表失败' });
    }
});

app.post('/api/users', isSuperAdmin, async (req, res) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) return res.status(400).json({ error: '用户名和密码不能为空' });
        const usersData = await getUsers();
        if (usersData.users.find(u => u.username === username)) {
            return res.status(400).json({ error: '用户名已存在' });
        }
        usersData.users.push({
            username,
            password,
            role: 'admin',
            displayName: username,
            avatar: ''
        });
        await saveUsers(usersData);
        res.json({ success: true, user: { username, role: 'admin', displayName: username } });
    } catch (err) {
        res.status(500).json({ error: '创建用户失败' });
    }
});

app.delete('/api/users/:username', isSuperAdmin, async (req, res) => {
    try {
        const target = req.params.username;
        if (target === req.user.username) return res.status(400).json({ error: '不能删除自己' });
        const usersData = await getUsers();
        const idx = usersData.users.findIndex(u => u.username === target);
        if (idx === -1) return res.status(404).json({ error: '用户不存在' });
        if (usersData.users[idx].role === 'super_admin') {
            return res.status(403).json({ error: '不能删除超级管理员' });
        }
        usersData.users.splice(idx, 1);
        await saveUsers(usersData);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: '删除失败' });
    }
});

// ---------- 显示名 ----------
app.put('/api/users/:username/displayname', async (req, res) => {
    try {
        if (!req.session.username) return res.status(401).json({ error: '未登录' });
        const currentUser = await findUserByUsername(req.session.username);
        if (!currentUser) return res.status(401).json({ error: '会话无效' });

        const targetUsername = req.params.username;
        const { displayName } = req.body;
        if (!displayName || displayName.trim() === '') {
            return res.status(400).json({ error: '显示名不能为空' });
        }

        if (currentUser.role !== 'super_admin' && currentUser.username !== targetUsername) {
            return res.status(403).json({ error: '只能修改自己的显示名' });
        }

        const usersData = await getUsers();
        const targetUser = usersData.users.find(u => u.username === targetUsername);
        if (!targetUser) return res.status(404).json({ error: '用户不存在' });

        targetUser.displayName = displayName.trim();
        await saveUsers(usersData);
        res.json({ success: true, displayName: targetUser.displayName });
    } catch (err) {
        res.status(500).json({ error: '修改显示名失败' });
    }
});

// ---------- 头像 ----------
app.put('/api/users/:username/avatar', async (req, res) => {
    try {
        if (!req.session.username) return res.status(401).json({ error: '未登录' });
        const currentUser = await findUserByUsername(req.session.username);
        if (!currentUser) return res.status(401).json({ error: '会话无效' });

        const targetUsername = req.params.username;
        const { avatar } = req.body;
        if (!avatar || avatar.trim() === '') {
            return res.status(400).json({ error: '头像 URL 不能为空' });
        }

        if (currentUser.role !== 'super_admin' && currentUser.username !== targetUsername) {
            return res.status(403).json({ error: '只能修改自己的头像' });
        }

        const usersData = await getUsers();
        const targetUser = usersData.users.find(u => u.username === targetUsername);
        if (!targetUser) return res.status(404).json({ error: '用户不存在' });

        targetUser.avatar = avatar.trim();
        await saveUsers(usersData);
        res.json({ success: true, avatar: targetUser.avatar });
    } catch (err) {
        console.error('修改头像错误:', err);
        res.status(500).json({ error: '修改头像失败' });
    }
});

// ---------- 密码 ----------
app.put('/api/users/:username/password', async (req, res) => {
    try {
        if (!req.session.username) return res.status(401).json({ error: '未登录' });
        const currentUser = await findUserByUsername(req.session.username);
        if (!currentUser) return res.status(401).json({ error: '会话无效' });

        const targetUsername = req.params.username;
        const { oldPassword, newPassword } = req.body;
        if (!newPassword || newPassword.length < 3) {
            return res.status(400).json({ error: '新密码长度至少3位' });
        }
        if (currentUser.role !== 'super_admin' && currentUser.username !== targetUsername) {
            return res.status(403).json({ error: '只能修改自己的密码' });
        }

        const usersData = await getUsers();
        const targetUser = usersData.users.find(u => u.username === targetUsername);
        if (!targetUser) return res.status(404).json({ error: '用户不存在' });

        if (currentUser.role !== 'super_admin' && currentUser.username === targetUsername) {
            if (targetUser.password !== oldPassword) {
                return res.status(401).json({ error: '旧密码错误' });
            }
        }

        targetUser.password = newPassword;
        await saveUsers(usersData);
        res.json({ success: true, message: '密码修改成功' });
    } catch (err) {
        res.status(500).json({ error: '修改密码失败' });
    }
});

// ---------- 文章 ----------
app.get('/api/posts', async (req, res) => {
    try {
        const index = await getIndex();
        const usersData = await getUsers();
        const userMap = {};
        usersData.users.forEach(u => {
            userMap[u.username] = {
                displayName: u.displayName || u.username,
                avatar: u.avatar || ''
            };
        });
        const postsWithDisplay = index.posts.map(p => {
            const user = userMap[p.author];
            return {
                ...p,
                authorDisplay: user ? user.displayName : (p.author || '未知'),
                authorAvatar: user ? user.avatar : ''
            };
        });
        res.json({ posts: postsWithDisplay });
    } catch (err) {
        console.error('获取文章列表错误:', err.message);
        res.status(500).json({ error: '获取文章列表失败' });
    }
});

app.get('/api/posts/:id', async (req, res) => {
    try {
        const post = await getPostContent(req.params.id);
        if (!post) return res.status(404).json({ error: '文章不存在' });
        const usersData = await getUsers();
        const user = usersData.users.find(u => u.username === post.author);
        post.authorDisplay = user ? (user.displayName || user.username) : (post.author || '未知');
        post.authorAvatar = user ? (user.avatar || '') : '';
        post.views = (post.views || 0) + 1;
        // 阅读数异步落库：不阻塞文章打开
        savePostContent(req.params.id, post).catch(e => console.error('更新阅读数失败:', e.message));
        res.json({ post });
    } catch (err) {
        console.error('获取文章详情错误:', err.message);
        res.status(500).json({ error: '获取文章失败: ' + err.message });
    }
});

app.post('/api/posts', isAdmin, async (req, res) => {
    try {
        const { title, content, cover } = req.body;
        if (!title || !content) return res.status(400).json({ error: '标题和内容不能为空' });
        const id = generateId(title, content);
        const index = await getIndex();
        if (index.posts.find(p => p.id === id)) {
            return res.status(400).json({ error: '文章已存在' });
        }
        const newPost = {
            id, title, content,
            cover: cover || '',
            createdAt: Date.now(),
            views: 0,
            author: req.user.username,
            comments: []
        };
        await savePostContent(id, newPost);
        index.posts.push({
            id, title,
            author: req.user.username,
            createdAt: newPost.createdAt,
            cover: newPost.cover,
        });
        await saveIndex(index);
        const usersData = await getUsers();
        const user = usersData.users.find(u => u.username === req.user.username);
        newPost.authorDisplay = user ? (user.displayName || user.username) : req.user.username;
        newPost.authorAvatar = user ? (user.avatar || '') : '';

        const fullUrl = `${req.protocol}://${req.get('host')}/p/${id}`;
        res.json({ post: newPost, url: fullUrl });
    } catch (err) {
        console.error('发布文章错误:', err);
        res.status(500).json({ error: '发布失败' });
    }
});

app.delete('/api/posts/:id', isAdmin, async (req, res) => {
    try {
        const index = await getIndex();
        const idx = index.posts.findIndex(p => p.id === req.params.id);
        if (idx === -1) return res.status(404).json({ error: '文章不存在' });
        const postMeta = index.posts[idx];
        if (req.user.role !== 'super_admin' && postMeta.author !== req.user.username) {
            return res.status(403).json({ error: '只能删除自己的文章' });
        }
        index.posts.splice(idx, 1);
        await saveIndex(index);
        await deletePostFile(req.params.id);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: '删除失败' });
    }
});

app.delete('/api/posts', isSuperAdmin, async (req, res) => {
    try {
        await saveIndex({ posts: [] });
        try {
            const files = await listRemote(POSTS_DIR);
            for (const name of files) {
                if (name.endsWith('.json')) {
                    await deleteRemote(`${POSTS_DIR}/${name}`);
                }
            }
        } catch (e) {}
        res.json({ success: true, message: '所有文章已清空' });
    } catch (err) {
        res.status(500).json({ error: '清空文章失败' });
    }
});

// ---------- 评论 ----------
app.post('/api/posts/:id/comments', async (req, res) => {
    try {
        const postId = req.params.id;
        const { content, authorName } = req.body;
        if (!content || content.trim() === '') {
            return res.status(400).json({ error: '评论内容不能为空' });
        }
        const post = await getPostContent(postId);
        if (!post) return res.status(404).json({ error: '文章不存在' });

        const comment = {
            id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            content: content.trim().slice(0, 1000),
            createdAt: Date.now()
        };

        if (req.session && req.session.username) {
            const usersData = await getUsers();
            const user = usersData.users.find(u => u.username === req.session.username);
            comment.author = req.session.username;
            comment.authorDisplay = user ? (user.displayName || user.username) : req.session.username;
            comment.isGuest = false;
        } else {
            let guestName = ((authorName || '').toString().trim().slice(0, 24)) || getCookie(req, 'guest_name') || 'X';
            if (!guestName) guestName = 'X';
            res.cookie('guest_name', guestName, {
                maxAge: 365 * 24 * 60 * 60 * 1000,
                httpOnly: false,
                sameSite: 'lax'
            });
            comment.author = 'guest';
            comment.authorDisplay = guestName;
            comment.isGuest = true;
        }

        if (!post.comments) post.comments = [];
        post.comments.push(comment);
        await savePostContent(postId, post);
        res.json({ success: true, comment });
    } catch (err) {
        console.error('添加评论错误:', err);
        res.status(500).json({ error: '添加评论失败' });
    }
});

app.delete('/api/posts/:postId/comments/:commentId', isAdmin, async (req, res) => {
    try {
        const { postId, commentId } = req.params;
        const post = await getPostContent(postId);
        if (!post) return res.status(404).json({ error: '文章不存在' });

        const idx = post.comments.findIndex(c => c.id === commentId);
        if (idx === -1) return res.status(404).json({ error: '评论不存在' });

        const comment = post.comments[idx];
        if (req.user.role !== 'super_admin' && comment.author !== req.user.username) {
            return res.status(403).json({ error: '无权删除此评论' });
        }

        post.comments.splice(idx, 1);
        await savePostContent(postId, post);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: '删除评论失败' });
    }
});

// ---------- 文章页 ----------
app.get('/p/:id', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});


// ============================================================
//  反馈平台 API（数据存于数据仓库 feedback.json）
// ============================================================
const FB_PATH = 'feedback.json';
const FB_CAT_CODES = ['AVE', 'BVE', 'CVE', 'DVE', 'EVE', 'FVE', 'GVE'];
const FB_CAT_NAMES = {
    AVE: '想法', BVE: '严重问题', CVE: '非严重问题', DVE: '重大安全事故',
    EVE: '后端安全事故', FVE: '前端安全事故', GVE: '上游问题'
};
const FB_STATUSES = ['待审核', '已确认', '处理中', '已修复', '已关闭', '无法复现', '重复反馈', '不予处理'];
const FB_PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

let fbChain = Promise.resolve();
function readFeedbackData() {
    return readRemote(FB_PATH).then(raw => {
        let data = { reports: [], comments: [] };
        if (raw) {
            try {
                const parsed = JSON.parse(raw);
                data = { reports: parsed.reports || [], comments: parsed.comments || [] };
            } catch (e) { data = { reports: [], comments: [] }; }
        }
        return data;
    });
}
function mutateFeedback(fn) {
    const run = fbChain.then(async () => {
        const data = await readFeedbackData();
        const result = fn(data);
        data.updatedAt = new Date().toISOString();
        await writeRemote(FB_PATH, JSON.stringify(data, null, 2), '反馈平台数据更新');
        return result;
    });
    fbChain = run.catch(() => {});
    return run;
}
function fbStr(v, max) {
    const s = typeof v === 'string' ? v.trim() : (v === undefined || v === null ? '' : String(v).trim());
    return max && s.length > max ? s.slice(0, max) : s;
}
function fbNextSeq(reports, code) {
    const d = new Date();
    const prefix = code + String(d.getFullYear()).slice(2) + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    let n = 1;
    for (const r of reports) {
        const id = String(r['编号'] || '');
        if (id.indexOf(prefix) === 0) {
            const rest = id.slice(prefix.length);
            if (/^-\d+$/.test(rest)) {
                const k = parseInt(rest.slice(1), 10);
                if (k >= n) n = k + 1;
            } else {
                n = Math.max(n, 2);
            }
        }
    }
    return prefix + (n > 1 ? '-' + n : '');
}
function fbStats(data) {
    let fixed = 0, votes = 0;
    for (const r of data.reports) {
        const st = r['状态'];
        if (st === '已修复' || st === '已关闭') fixed++;
        votes += Number(r['票数']) || 0;
    }
    return { total: data.reports.length, fixed, votes };
}
function fbCreate(data, body) {
    const title = fbStr(body['标题'], 80);
    const reporter = fbStr(body['报告人'], 30);
    const desc = fbStr(body['详细描述'], 2000);
    if (!title || !reporter || !desc) {
        const err = new Error('标题、报告人和详细描述为必填项'); err.statusCode = 400; throw err;
    }
    const catRaw = fbStr(body['分类'], 40);
    const code = (catRaw.match(/^[A-G]VE/) || ['AVE'])[0].slice(0, 3);
    const category = FB_CAT_CODES.indexOf(code) >= 0 ? code + ' ' + FB_CAT_NAMES[code] : 'AVE 想法';
    const prio = FB_PRIORITIES.indexOf(fbStr(body['优先级'])) >= 0 ? fbStr(body['优先级']) : 'P3';
    const isSecurity = ['DVE', 'EVE', 'FVE', 'GVE'].indexOf(code) >= 0;
    const isPublic = body['是否公开'] === undefined ? !isSecurity : Boolean(body['是否公开']);
    const contact = fbStr(body['联系方式'], 120);
    const report = {
        _id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        '标题': title,
        '编号': fbNextSeq(data.reports, code),
        '分类': category,
        '状态': '待审核',
        '优先级': prio,
        '报告人': reporter,
        '详细描述': desc,
        '复现步骤': fbStr(body['复现步骤'], 1000),
        '期望结果': fbStr(body['期望结果'], 1000),
        '环境信息': fbStr(body['环境信息'], 200),
        '联系方式': /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact) ? contact : '',
        '是否公开': isPublic,
        '票数': 0, '浏览量': 0, '收藏数': 0, '精华': false, '置顶': false,
        '提交时间': new Date().toISOString()
    };
    data.reports.push(report);
    return report;
}
function fbPatch(data, id, body) {
    const report = data.reports.find(r => r._id === id);
    if (!report) { const err = new Error('工单不存在'); err.statusCode = 404; throw err; }
    if (body && body.set && typeof body.set === 'object') {
        if ('状态' in body.set && FB_STATUSES.indexOf(body.set['状态']) >= 0) report['状态'] = body.set['状态'];
        if ('优先级' in body.set && FB_PRIORITIES.indexOf(body.set['优先级']) >= 0) report['优先级'] = body.set['优先级'];
        if ('精华' in body.set) report['精华'] = Boolean(body.set['精华']);
        if ('置顶' in body.set) report['置顶'] = Boolean(body.set['置顶']);
    }
    if (body && body.inc && typeof body.inc === 'object') {
        for (const key of ['票数', '浏览量', '收藏数']) {
            if (!(key in body.inc)) continue;
            const delta = Number(body.inc[key]);
            if (!isFinite(delta) || Math.abs(delta) > 1000) continue;
            report[key] = Math.max(0, (Number(report[key]) || 0) + Math.trunc(delta));
        }
    }
    return report;
}
function fbAddComment(data, reportId, body, official) {
    const report = data.reports.find(r => r._id === reportId);
    if (!report) { const err = new Error('工单不存在'); err.statusCode = 404; throw err; }
    const content = fbStr(body['内容'], 500);
    if (!content) { const err = new Error('评论内容不能为空'); err.statusCode = 400; throw err; }
    const comment = {
        _id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        '工单编号': report['编号'],
        '作者': fbStr(body['作者'], 30) || (official ? 'Nyanlight 管理员' : '匿名星友'),
        '内容': content,
        '是否官方': Boolean(official),
        '提交时间': new Date().toISOString()
    };
    data.comments.push(comment);
    return comment;
}

async function feedbackIsAdmin(req) {
    if (!req.session || !req.session.username) return false;
    try {
        const user = await findUserByUsername(req.session.username);
        return !!(user && (user.role === 'admin' || user.role === 'super_admin'));
    } catch (e) { return false; }
}

// 反馈平台管理员密码（Cookie 会话；默认与超管初始密码一致，可用 ADMIN_PASSWORD / FEEDBACK_ADMIN_PASSWORD 覆盖）
const FB_ADMIN_PASSWORD = process.env.FEEDBACK_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || '114514';
const FB_ADMIN_COOKIE = 'fb_admin';
function fbAdminToken() {
    return crypto.createHmac('sha256', FB_ADMIN_PASSWORD).update('myblog-feedback-admin-v1').digest('hex');
}
function fbParseCookies(req) {
    const out = {};
    String(req.headers.cookie || '').split(';').forEach(part => {
        const i = part.indexOf('=');
        if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch (e) {} }
    });
    return out;
}
function fbIsAdminCookie(req) {
    const token = fbParseCookies(req)[FB_ADMIN_COOKIE];
    return Boolean(token) && token === fbAdminToken();
}
function fbAdminCookieHeader(clear) {
    return FB_ADMIN_COOKIE + '=' + (clear ? '' : fbAdminToken()) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (clear ? 0 : 7 * 24 * 3600);
}
async function fbIsAdminRequest(req) {
    return fbIsAdminCookie(req) || (await feedbackIsAdmin(req));
}

app.post('/api/feedback/admin/login', (req, res) => {
    const pwd = String((req.body || {}).password || '');
    if (!pwd || pwd !== FB_ADMIN_PASSWORD) return res.status(401).json({ error: '管理员密码错误' });
    res.setHeader('Set-Cookie', fbAdminCookieHeader(false));
    res.json({ ok: true });
});
app.post('/api/feedback/admin/logout', (req, res) => {
    res.setHeader('Set-Cookie', fbAdminCookieHeader(true));
    res.json({ ok: true });
});
app.get('/api/feedback/admin/status', async (req, res) => {
    res.json({ admin: await fbIsAdminRequest(req) });
});
app.get('/api/feedback/bootstrap', async (req, res) => {
    try {
        const data = await readFeedbackData();
        res.json({ reports: data.reports, comments: data.comments, stats: fbStats(data) });
    } catch (e) { res.status(500).json({ error: '加载反馈失败: ' + e.message }); }
});

app.get('/api/feedback/stats', async (req, res) => {
    try {
        const data = await readFeedbackData();
        res.json(fbStats(data));
    } catch (e) { res.status(500).json({ error: '加载统计失败: ' + e.message }); }
});

app.post('/api/feedback/reports', async (req, res) => {
    try {
        const report = await mutateFeedback(d => fbCreate(d, req.body || {}));
        res.status(201).json({ report });
    } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

app.patch('/api/feedback/reports/:id', async (req, res) => {
    try {
        const body = req.body || {};
        if (body.set && Object.keys(body.set).length > 0) {
            const admin = await fbIsAdminRequest(req);
            if (!admin) return res.status(403).json({ error: '需要管理员登录才能审核工单' });
        }
        const report = await mutateFeedback(d => fbPatch(d, req.params.id, body));
        res.json({ report });
    } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

app.post('/api/feedback/reports/:id/comments', async (req, res) => {
    try {
        const official = await fbIsAdminRequest(req);
        const comment = await mutateFeedback(d => fbAddComment(d, req.params.id, req.body || {}, official));
        res.status(201).json({ comment });
    } catch (e) { res.status(e.statusCode || 500).json({ error: e.message }); }
});

// ---------- 启动 ----------
app.listen(PORT, () => {
    console.log(`博客服务已启动: http://localhost:${PORT}`);
    console.log(`数据存储: GitHub(${CONFIG.GITHUB_REPO}@${CONFIG.GITHUB_BRANCH})`);
});
