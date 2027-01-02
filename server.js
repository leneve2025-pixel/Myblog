// ============================================================
//  个人博客服务端（GitHub 存储版）
//  - 数据（index/users/config/posts/uploads）通过 GitHub Contents / Git Data API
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
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');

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
    // 数据存储模式：github（GitHub 数据仓库）或 local（电脑上的本地存储服务 storage-server.js）
    STORAGE_MODE: (process.env.STORAGE_MODE || 'github').toLowerCase(),
    LOCAL_STORAGE_URL: (process.env.LOCAL_STORAGE_URL || process.env.STORAGE_URL || '').replace(/\/+$/, ''),
    LOCAL_STORAGE_TOKEN: process.env.STORAGE_TOKEN || process.env.LOCAL_STORAGE_TOKEN || '',
    // 附件存储：github（默认，压缩包分片写入数据仓库）或 lanzou（压缩后上传蓝奏云，需 <100MB）
    FILE_STORAGE: (process.env.FILE_STORAGE || 'github').toLowerCase(),
    LANZOU_COOKIE: process.env.LANZOU_COOKIE || '',
    LANZOU_FOLDER_ID: process.env.LANZOU_FOLDER_ID || '-1',
    LANZOU_SHARE_DOMAIN: process.env.LANZOU_SHARE_DOMAIN || '',
    LANZOU_API_BASE: process.env.LANZOU_API_BASE || 'https://pc.woozooo.com',
    LANZOU_MAX_MB: Number(process.env.LANZOU_MAX_MB || 100),
    SUPER_ADMIN: {
        username: process.env.SUPER_ADMIN_USER || 'xiaohai',
        password: process.env.SUPER_ADMIN_PASS || '114514'
    },
    SESSION_SECRET: process.env.SESSION_SECRET || 'myblog-github-secret-key',
    GITHUB_OAUTH_CLIENT_ID: process.env.GITHUB_CLIENT_ID || '',
    GITHUB_OAUTH_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET || '',
    GITHUB_OAUTH_REDIRECT_URI: process.env.GITHUB_OAUTH_REDIRECT_URI || '',
    MICROSOFT_CLIENT_ID: process.env.MICROSOFT_CLIENT_ID || '',
    MICROSOFT_CLIENT_SECRET: process.env.MICROSOFT_CLIENT_SECRET || '',
    MICROSOFT_TENANT: process.env.MICROSOFT_TENANT || 'common',
    MICROSOFT_OAUTH_REDIRECT_URI: process.env.MICROSOFT_OAUTH_REDIRECT_URI || '',
    CACHE_TTL: 300
};

// 数据存储模式：github（默认）| local（电脑存储）
const STORAGE_MODE = CONFIG.STORAGE_MODE === 'local' ? 'local' : 'github';
let GH_OWNER = '';
let GH_REPO = '';
if (STORAGE_MODE === 'github') {
    if (!CONFIG.GITHUB_TOKEN) {
        console.error('❌ 缺少 GITHUB_TOKEN：请在环境变量中设置有 repo 权限的 GitHub Token（或设 STORAGE_MODE=local 使用电脑存储）');
        process.exit(1);
    }
    GH_OWNER = CONFIG.GITHUB_REPO.split('/')[0];
    GH_REPO = CONFIG.GITHUB_REPO.split('/')[1];
    if (!GH_OWNER || !GH_REPO) {
        console.error('❌ GITHUB_REPO 格式应为 owner/repo，当前：' + CONFIG.GITHUB_REPO);
        process.exit(1);
    }
} else if (!CONFIG.LOCAL_STORAGE_URL) {
    console.error('❌ STORAGE_MODE=local 时需要设置 LOCAL_STORAGE_URL（例如 http://bj.2.frp.one:36175）');
    process.exit(1);
}
const GH_BRANCH = CONFIG.GITHUB_BRANCH;
const FILE_STORAGE = CONFIG.FILE_STORAGE === 'lanzou' ? 'lanzou' : 'github';
const LANZOU_MAX_ARCHIVE_BYTES = Math.max(1, Math.floor(CONFIG.LANZOU_MAX_MB || 100)) * 1024 * 1024;
const UA_DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const GH_PREFIX = CONFIG.GITHUB_DATA_PREFIX ? CONFIG.GITHUB_DATA_PREFIX.replace(/^\/+|\/+$/g, '') + '/' : '';

// GitHub 登录（OAuth）配置
const GH_OAUTH_REDIRECT = CONFIG.GITHUB_OAUTH_REDIRECT_URI ||
    ((process.env.RENDER_EXTERNAL_URL || ('http://localhost:' + PORT)).replace(/\/$/, '') + '/api/auth/github/callback');
const GITHUB_OAUTH_ENABLED = Boolean(CONFIG.GITHUB_OAUTH_CLIENT_ID && CONFIG.GITHUB_OAUTH_CLIENT_SECRET);
const MS_OAUTH_REDIRECT = CONFIG.MICROSOFT_OAUTH_REDIRECT_URI ||
    ((process.env.RENDER_EXTERNAL_URL || ('http://localhost:' + PORT)).replace(/\/$/, '') + '/api/auth/microsoft/callback');
const MICROSOFT_OAUTH_ENABLED = Boolean(CONFIG.MICROSOFT_CLIENT_ID && CONFIG.MICROSOFT_CLIENT_SECRET);
function isSocialOnly(user) {
    return String((user && user.password) || '').indexOf('!github:') === 0 || String((user && user.password) || '').indexOf('!microsoft:') === 0;
}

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

// ============================================================
//  本地存储层（STORAGE_MODE=local，对接电脑上的 storage-server.js）
//  GET/PUT/DELETE {LOCAL_STORAGE_URL}/api/file/<rel>，GET /api/list?dir=
//  鉴权：Authorization: Bearer ${STORAGE_TOKEN}
//  LOCAL_STORAGE_HOST_HEADER：可选，覆盖请求里的 Host 头（frp 隧道域名被 HTTP 拦截时用）
// ============================================================
const LOCAL_HOST_HEADER = process.env.LOCAL_STORAGE_HOST_HEADER || '';
function localAuthHeaders(extra) {
    return Object.assign({
        'Authorization': 'Bearer ' + CONFIG.LOCAL_STORAGE_TOKEN,
        'X-Storage-Token': CONFIG.LOCAL_STORAGE_TOKEN
    }, extra || {});
}
function localError(message, status) {
    const err = new Error(message);
    err.status = status || 502;
    return err;
}
// 用 Node http/https 发请求（可自定义 Host 头；fetch 不允许改 Host）
function localRequest(method, pathname, opts) {
    const o = opts || {};
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(CONFIG.LOCAL_STORAGE_URL.replace(/\/+$/, '') + pathname); }
        catch (e) { return reject(localError('LOCAL_STORAGE_URL 无效', 500)); }
        const mod = u.protocol === 'https:' ? require('https') : require('http');
        const headers = localAuthHeaders(o.headers || {});
        if (LOCAL_HOST_HEADER) headers['Host'] = LOCAL_HOST_HEADER;
        const body = o.body || null;
        if (body) headers['Content-Length'] = body.length;
        const req = mod.request({
            protocol: u.protocol,
            hostname: u.hostname,
            port: u.port || (u.protocol === 'https:' ? 443 : 80),
            path: u.pathname + u.search,
            method,
            headers
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
            res.on('error', reject);
        });
        req.on('error', reject);
        if (o.timeoutMs) req.setTimeout(o.timeoutMs, () => req.destroy(new Error('本地存储请求超时')));
        if (body) req.write(body);
        req.end();
    });
}
function localFileUrl(rel) {
    return '/api/file/' + String(rel).split('/').map(encodeURIComponent).join('/');
}
async function localReadBuffer(rel) {
    const r = await localRequest('GET', localFileUrl(rel), { timeoutMs: 10 * 60 * 1000 });
    if (r.status === 404) return null;
    if (r.status < 200 || r.status >= 300) throw localError('本地存储读取失败 (' + r.status + ')', r.status);
    return r.body;
}
async function localWriteBuffer(rel, buffer) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const r = await localRequest('PUT', localFileUrl(rel), {
                headers: { 'Content-Type': 'application/octet-stream' },
                body: buffer,
                timeoutMs: 15 * 60 * 1000
            });
            if (r.status < 200 || r.status >= 300) throw localError('本地存储写入失败 (' + r.status + ')', r.status);
            return;
        } catch (err) {
            lastErr = err;
            if (attempt < 2) await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
        }
    }
    throw lastErr;
}
async function localDelete(rel) {
    const r = await localRequest('DELETE', localFileUrl(rel), { timeoutMs: 60 * 1000 });
    if (r.status === 404) return;
    if (r.status < 200 || r.status >= 300) throw localError('本地存储删除失败 (' + r.status + ')', r.status);
}
async function localList(dir) {
    const r = await localRequest('GET', '/api/list?dir=' + encodeURIComponent(dir || ''), { timeoutMs: 60 * 1000 });
    if (r.status === 404) return [];
    if (r.status < 200 || r.status >= 300) throw localError('本地存储列目录失败 (' + r.status + ')', r.status);
    let data = null;
    try { data = JSON.parse(r.body.toString('utf8')); } catch (e) {}
    return data && Array.isArray(data.files) ? data.files : [];
}

// 上传到电脑存储：按 1MB 分片 PUT（每片独立文件、可重试），全部分片完成后调 /api/merge 合并
// 原因：Render 到家用隧道（frp）单请求响应超时约 5 分钟，整文件 PUT 大文件会 408
const LOCAL_PUT_CHUNK = 1024 * 1024;
function localPutChunk(filePath, start, len, rel) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(CONFIG.LOCAL_STORAGE_URL.replace(/\/+$/, '') + localFileUrl(rel)); }
        catch (e) { return reject(localError('LOCAL_STORAGE_URL 无效', 500)); }
        const mod = u.protocol === 'https:' ? require('https') : require('http');
        const headers = localAuthHeaders({ 'Content-Type': 'application/octet-stream', 'Content-Length': len });
        if (LOCAL_HOST_HEADER) headers['Host'] = LOCAL_HOST_HEADER;
        const req = mod.request({
            protocol: u.protocol, hostname: u.hostname,
            port: u.port || (u.protocol === 'https:' ? 443 : 80),
            path: u.pathname + u.search, method: 'PUT', headers
        }, (r) => {
            const cs = [];
            r.on('data', c => cs.push(c));
            r.on('end', () => {
                if (r.statusCode >= 200 && r.statusCode < 300) resolve();
                else reject(localError('本地存储写入失败 (' + r.statusCode + ')', r.statusCode || 502));
            });
            r.on('error', reject);
        });
        req.on('error', reject);
        req.setTimeout(180 * 1000, () => req.destroy(new Error('本地存储写入超时')));
        if (len <= 0) { req.end(); return; }
        const rs = fs.createReadStream(filePath, { start, end: start + len - 1 });
        rs.on('error', (err) => { try { req.destroy(); } catch (e) {} reject(err); });
        rs.pipe(req);
    });
}
async function localPutFileStream(rel, filePath, size) {
    // 小文件（≤1MB）直接一次 PUT
    if (size <= LOCAL_PUT_CHUNK) {
        await localPutChunk(filePath, 0, size, rel);
        return;
    }
    const parts = [];
    let offset = 0, idx = 0;
    try {
        while (offset < size) {
            const len = Math.min(LOCAL_PUT_CHUNK, size - offset);
            const partRel = rel + '.part' + String(idx).padStart(4, '0');
            let lastErr = null;
            for (let attempt = 0; attempt < 4; attempt++) {
                try { await localPutChunk(filePath, offset, len, partRel); lastErr = null; break; }
                catch (err) { lastErr = err; await new Promise(r => setTimeout(r, 600 * (attempt + 1))); }
            }
            if (lastErr) throw lastErr;
            parts.push(partRel);
            offset += len;
            idx++;
        }
        const r = await localRequest('POST', '/api/merge', {
            headers: { 'Content-Type': 'application/json' },
            body: Buffer.from(JSON.stringify({ dest: rel, parts })),
            timeoutMs: 180 * 1000
        });
        if (r.status < 200 || r.status >= 300) throw localError('本地存储合并失败 (' + r.status + ')', r.status || 502);
    } catch (err) {
        for (const p of parts) {
            try { await localRequest('DELETE', localFileUrl(p), { timeoutMs: 15000 }); } catch (e) {}
        }
        throw err;
    }
}

// 从电脑存储流式读取并直接写到 HTTP 响应（大文件不占内存）
function localStreamToResponse(rel, res) {
    return new Promise((resolve, reject) => {
        let u;
        try { u = new URL(CONFIG.LOCAL_STORAGE_URL.replace(/\/+$/, '') + localFileUrl(rel)); }
        catch (e) { return reject(localError('LOCAL_STORAGE_URL 无效', 500)); }
        const mod = u.protocol === 'https:' ? require('https') : require('http');
        const headers = localAuthHeaders();
        if (LOCAL_HOST_HEADER) headers['Host'] = LOCAL_HOST_HEADER;
        const req = mod.request({
            protocol: u.protocol, hostname: u.hostname,
            port: u.port || (u.protocol === 'https:' ? 443 : 80),
            path: u.pathname + u.search, method: 'GET', headers
        }, (r) => {
            if (r.statusCode !== 200) {
                r.resume();
                return reject(localError('本地存储读取失败 (' + r.statusCode + ')', r.statusCode === 404 ? 404 : 502));
            }
            r.pipe(res);
            r.on('end', resolve);
            r.on('error', reject);
        });
        req.on('error', reject);
        req.setTimeout(30 * 60 * 1000, () => req.destroy(new Error('本地存储读取超时')));
        req.end();
    });
}

// 读取文本（不存在返回 null）
async function readRemote(rel) {
    const buf = await readRemoteBuffer(rel);
    return buf ? buf.toString('utf8') : null;
}

async function readRemoteBuffer(rel) {
    if (STORAGE_MODE === 'local') return localReadBuffer(rel);
    const res = await ghFetch('/repos/' + GH_OWNER + '/' + GH_REPO + '/contents/' + ghUrlPath(rel) + '?ref=' + encodeURIComponent(GH_BRANCH), { accept: 'application/vnd.github.raw' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('GitHub 读取失败 (' + res.status + ')');
    return Buffer.from(await res.arrayBuffer());
}

// 写入（Git Data API：blob → tree → commit → 更新 ref；支持二进制与较大文件）
async function writeRemoteBuffer(rel, buffer, message) {
    if (STORAGE_MODE === 'local') return localWriteBuffer(rel, buffer);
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

// 批量写入（一次提交多个文件，减少提交次数；用于大压缩包分片）
async function writeManyRemoteBuffers(files, message) {
    if (STORAGE_MODE === 'local') {
        for (const f of files) await localWriteBuffer(f.rel, f.buffer);
        return;
    }
    const repoBase = '/repos/' + GH_OWNER + '/' + GH_REPO;
    const entries = [];
    for (const f of files) {
        const blob = await ghJson(repoBase + '/git/blobs', {
            method: 'POST',
            body: { content: Buffer.from(f.buffer).toString('base64'), encoding: 'base64' }
        });
        entries.push({ path: GH_PREFIX + f.rel, mode: '100644', type: 'blob', sha: blob.sha });
    }
    for (let attempt = 0; attempt < 4; attempt++) {
        try {
            const ref = await ghJson(repoBase + '/git/ref/heads/' + encodeURIComponent(GH_BRANCH));
            const commitSha = ref.object.sha;
            const commit = await ghJson(repoBase + '/git/commits/' + commitSha);
            const tree = await ghJson(repoBase + '/git/trees', {
                method: 'POST',
                body: { base_tree: commit.tree.sha, tree: entries }
            });
            const newCommit = await ghJson(repoBase + '/git/commits', {
                method: 'POST',
                body: { message: message || '写入文件', tree: tree.sha, parents: [commitSha] }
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
    if (STORAGE_MODE === 'local') return localDelete(rel);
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
    if (STORAGE_MODE === 'local') return localList(relDir);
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

// ---------- 登录态持久 Cookie（重启/部署不掉登录） ----------
function signAuthCookie(username) {
    const payload = Buffer.from(JSON.stringify({ u: String(username), exp: Date.now() + 7 * 24 * 3600 * 1000 })).toString('base64url');
    const sig = crypto.createHmac('sha256', String(CONFIG.SESSION_SECRET)).update(payload).digest('base64url');
    return payload + '.' + sig;
}
function verifyAuthCookie(token) {
    try {
        if (!token || typeof token !== 'string') return '';
        const idx = token.lastIndexOf('.');
        if (idx <= 0) return '';
        const payload = token.slice(0, idx);
        const sig = token.slice(idx + 1);
        const expect = crypto.createHmac('sha256', String(CONFIG.SESSION_SECRET)).update(payload).digest('base64url');
        const a = Buffer.from(sig), b = Buffer.from(expect);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return '';
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (!data || !data.u || !data.exp || Date.now() > data.exp) return '';
        return String(data.u);
    } catch (e) { return ''; }
}
function setAuthCookie(res, username) {
    const parts = ['myblog_auth=' + signAuthCookie(username), 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=' + (7 * 24 * 3600)];
    if (process.env.RENDER || process.env.NODE_ENV === 'production') parts.push('Secure');
    res.append('Set-Cookie', parts.join('; '));
}
function clearAuthCookie(res) {
    res.append('Set-Cookie', 'myblog_auth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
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

// ---------- 梯子路径：文章文件 MD5 最后 5 位 ----------
// 说明：阅读数 / 评论会随访问变化，计算时剔除这类动态字段，保证同一篇文章的梯子路径稳定
function postLadder(post) {
    const stable = {
        id: post.id || '',
        title: post.title || '',
        content: post.content || '',
        cover: post.cover || '',
        createdAt: post.createdAt || 0,
        author: post.author || ''
    };
    return crypto.createHash('md5').update(JSON.stringify(stable), 'utf8').digest('hex').slice(-5);
}

async function findPostIdByLadder(code) {
    if (!/^[0-9a-f]{5}$/.test(String(code || ''))) return null;
    const index = await getIndex();
    for (const p of (index.posts || [])) {
        try {
            const post = await getPostContent(p.id);
            if (post && postLadder(post) === code) return p.id;
        } catch (e) { /* 跳过异常文章 */ }
    }
    return null;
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
            console.log(STORAGE_MODE === 'local' ? `✅ 本地存储初始化完成（${CONFIG.LOCAL_STORAGE_URL}）` : `✅ GitHub 存储初始化完成（${CONFIG.GITHUB_REPO}@${CONFIG.GITHUB_BRANCH}）`);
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

// 部署/重启后内存会话丢失：从签名 Cookie 恢复登录态
app.use((req, res, next) => {
    try {
        if (req.session && !req.session.username) {
            const u = verifyAuthCookie(getCookie(req, 'myblog_auth'));
            if (u) req.session.username = u;
        }
    } catch (e) {}
    next();
});

// 静态文件
app.use(express.static(path.join(__dirname, 'public')));

// 反馈平台已迁移至独立的 XPAX 反馈站，旧入口做 302 跳转
app.get('/feedback', (req, res) => {
    res.redirect(302, 'https://xpax.onrender.com');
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
//  蓝奏云存储（FILE_STORAGE=lanzou）
//  附件先自动压缩为 7z；压缩包需小于 100MB（蓝奏云免费版单文件上限），
//  然后通过蓝奏云网页接口（非官方）上传，下载时 302 跳转到蓝奏云分享页。
//  需要环境变量 LANZOU_COOKIE：登录蓝奏云后浏览器里的 Cookie，形如
//    ylogin=...; phpdisk_info=...; PHPSESSID=...
//  可选：LANZOU_FOLDER_ID（默认 -1 根目录）、LANZOU_SHARE_DOMAIN（分享页域名，默认 https://www.lanzouo.com）
//  注意：接口为网页端非官方接口，可能随蓝奏云改版失效；Cookie 过期后需重新获取。
// ============================================================
function lanzouBase() {
    return String(CONFIG.LANZOU_API_BASE || 'https://pc.woozooo.com').replace(/\/+$/, '');
}

function lanzouError(message, status) {
    const err = new Error(message);
    err.status = status || 502;
    return err;
}

function lanzouHeaders(extra) {
    return Object.assign({
        'Cookie': CONFIG.LANZOU_COOKIE,
        'User-Agent': UA_DESKTOP,
        'Referer': 'https://pc.woozooo.com/mydisk.php',
        'Accept': 'application/json, text/javascript, */*; q=0.01',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'X-Requested-With': 'XMLHttpRequest'
    }, extra || {});
}

async function lanzouApiPost(pathname, fields) {
    const res = await fetch(lanzouBase() + pathname, {
        method: 'POST',
        headers: lanzouHeaders({ 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }),
        body: new URLSearchParams(fields).toString(),
        signal: AbortSignal.timeout(60 * 1000)
    });
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch (e) {}
    if (!data) throw lanzouError('蓝奏云接口返回异常（HTTP ' + res.status + '）：' + text.replace(/\s+/g, ' ').slice(0, 140));
    return data;
}

// 流式 multipart 上传到 /fileup.php（task=1），返回蓝奏云文件 id
function lanzouUploadRaw(filePath, fileName, folderId) {
    return new Promise((resolve, reject) => {
        const target = new URL(lanzouBase() + '/html5up.php');
        const boundary = '----myblog' + crypto.randomBytes(12).toString('hex');
        const safeName = String(fileName).replace(/["\r\n\\]/g, '_');
        const fields = [
            ['task', '1'],
            ['vie', '2'],
            ['ve', '2'],
            ['folder_id_bb_n', String(folderId)]
        ];
        let head = '';
        for (const [k, v] of fields) {
            head += '--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' + v + '\r\n';
        }
        head += '--' + boundary + '\r\nContent-Disposition: form-data; name="upload_file"; filename="' + safeName + '"\r\nContent-Type: application/octet-stream\r\n\r\n';
        const tail = '\r\n--' + boundary + '--\r\n';
        const headBuf = Buffer.from(head, 'utf8');
        const tailBuf = Buffer.from(tail, 'utf8');
        const fileSize = fs.statSync(filePath).size;
        const total = headBuf.length + fileSize + tailBuf.length;
        const mod = target.protocol === 'http:' ? require('http') : require('https');
        const req = mod.request(target, {
            method: 'POST',
            headers: lanzouHeaders({
                'Content-Type': 'multipart/form-data; boundary=' + boundary,
                'Content-Length': total
            })
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let data = null;
                try { data = JSON.parse(text); } catch (e) {}
                if (!data) return reject(lanzouError('蓝奏云上传返回异常（HTTP ' + res.statusCode + '）：' + text.replace(/\s+/g, ' ').slice(0, 140)));
                if (Number(data.zt) !== 1) {
                    if (Number(data.zt) === 9) return reject(lanzouError('蓝奏云上传失败：登录状态已失效（LANZOU_COOKIE 过期），请重新获取 Cookie', 401));
                    const info = typeof data.info === 'string' ? data.info : (typeof data.text === 'string' ? data.text : JSON.stringify(data.info || data.text || data).slice(0, 160));
                    return reject(lanzouError('蓝奏云上传失败：' + info));
                }
                const first = Array.isArray(data.text) ? data.text[0] : null;
                const id = first && (first.id || first.file_id || first.f_id);
                if (!id) return reject(lanzouError('蓝奏云未返回文件 ID：' + text.slice(0, 140)));
                resolve({ id: String(id) });
            });
        });
        req.setTimeout(20 * 60 * 1000, () => req.destroy(new Error('蓝奏云上传超时')));
        req.on('error', reject);
        const bodyStream = require('stream').Readable.from((async function* () {
            yield headBuf;
            for await (const chunk of fs.createReadStream(filePath)) yield chunk;
            yield tailBuf;
        })());
        require('stream/promises').pipeline(bodyStream, req).catch(reject);
    });
}

// 取蓝奏云分享页地址（失败时退回配置的分享域名 + 文件 id）
async function lanzouShareUrlOf(fileId) {
    let shareUrl = '';
    try {
        const data = await lanzouApiPost('/doupload.php', { task: '22', file_id: String(fileId) });
        const info = (data && (data.info || data)) || {};
        const dom = info.is_newd || info.dom || '';
        const fid = info.f_id || info.id || '';
        if (dom && fid) shareUrl = String(dom).replace(/\/+$/, '') + '/' + fid;
    } catch (e) { /* 回退 */ }
    if (!shareUrl) {
        const dom = String(CONFIG.LANZOU_SHARE_DOMAIN || 'https://www.lanzouo.com').replace(/\/+$/, '');
        shareUrl = dom + '/' + fileId;
    }
    return shareUrl;
}

// ---------- 附件上传：单个文件最大 100MB；自动压缩为 7z（LZMA2 最高压缩率），下载得到压缩包 ----------
const FILES_META_PATH = 'uploads/files.json';
const ARCHIVE_DIR = 'uploads/files/';
const MAX_FILE_BYTES = 100 * 1024 * 1024;          // 单文件最大 100MB
const ARCHIVE_CHUNK_BYTES = 40 * 1024 * 1024;      // 分片大小 40MB（GitHub 单文件上限 100MB）

// ---------- 上传进度（内存，供上传期间发布文章后读者查看） ----------
const uploadProgress = new Map(); // id -> { id, name, size, loaded, status, resolvedId, updatedAt }
const uploadProgressTimer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of uploadProgress) {
        if (now - (v.updatedAt || 0) > 2 * 60 * 60 * 1000) uploadProgress.delete(k);
    }
}, 10 * 60 * 1000);
if (uploadProgressTimer.unref) uploadProgressTimer.unref();

function hashFileSha256(filePath) {
    return new Promise((resolve, reject) => {
        const h = crypto.createHash('sha256');
        const rs = fs.createReadStream(filePath);
        rs.on('data', d => h.update(d));
        rs.on('end', () => resolve(h.digest('hex')));
        rs.on('error', reject);
    });
}

// 大文件直接落盘到临时目录，避免内存爆掉
const fileDiskStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, os.tmpdir()),
    filename: (req, file, cb) => cb(null, 'myblog-up-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8))
});
const fileUpload = multer({ storage: fileDiskStorage, limits: { files: 1 } }); // 不限文件大小

function get7zaPath() {
    try { return require('7zip-bin').path7za; } catch (e) { return '7za'; }
}

// Render 等环境里 node_modules 中的 7za 可能没有可执行权限（EACCES）：
// 非 Windows 下先检查，不行则复制到临时目录并 chmod +x 后运行
let cached7zaPath = null;
async function ensure7za() {
    if (cached7zaPath) return cached7zaPath;
    const src = get7zaPath();
    if (process.platform === 'win32') { cached7zaPath = src; return src; }
    try {
        await fs.promises.access(src, fs.constants.X_OK);
        cached7zaPath = src;
        return src;
    } catch (e) { /* 没有执行权限，继续处理 */ }
    const dst = path.join(os.tmpdir(), 'myblog-7za');
    try {
        await fs.promises.access(dst, fs.constants.X_OK);
        cached7zaPath = dst;
        return dst;
    } catch (e) { /* 还没复制过 */ }
    await fs.promises.copyFile(src, dst);
    await fs.promises.chmod(dst, 0o755);
    cached7zaPath = dst;
    return dst;
}

function run7za(args) {
    return ensure7za().then(bin => new Promise((resolve, reject) => {
        let child;
        try {
            child = spawn(bin, args, { windowsHide: true });
        } catch (e) { return reject(e); }
        let err = '';
        child.stderr.on('data', d => { err += d.toString(); });
        child.on('error', reject);
        child.on('close', code => {
            if (code === 0) resolve();
            else reject(new Error(err.trim().slice(0, 200) || ('7z 退出码 ' + code)));
        });
    }));
}

async function getFilesMeta() {
    try {
        const raw = await readRemote(FILES_META_PATH);
        if (!raw) return {};
        const obj = JSON.parse(raw);
        return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (e) { return {}; }
}

async function saveFilesMeta(meta) {
    await writeRemote(FILES_META_PATH, JSON.stringify(meta, null, 2));
}

// multer/busboy 默认按 latin1 解析文件名，这里尽量还原成 UTF-8（中文名不乱码）
function fixUploadName(name) {
    const raw = String(name || '');
    try {
        const utf8 = Buffer.from(raw, 'latin1').toString('utf8');
        if (!utf8.includes('\uFFFD')) return utf8;
    } catch (e) {}
    return raw;
}

function safeArchiveName(name) {
    const clean = String(name || 'file')
        .replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
    return clean || 'file';
}

// 上传进度上报（管理员上传时由前端定时调用）
app.post('/api/files/progress', isAdmin, (req, res) => {
    const b = req.body || {};
    const id = String(b.id || '');
    if (!/^[a-z0-9]{6,24}$/.test(id)) return res.status(400).json({ error: '非法 ID' });
    const prev = uploadProgress.get(id) || {};
    uploadProgress.set(id, {
        id,
        name: String(b.name || prev.name || '').slice(0, 160),
        size: Number(b.size || prev.size || 0),
        loaded: Math.max(Number(b.loaded || 0), prev.loaded || 0),
        status: b.status === 'failed' ? 'failed' : (prev.status === 'done' ? 'done' : 'uploading'),
        resolvedId: prev.resolvedId || '',
        updatedAt: Date.now()
    });
    res.json({ ok: true });
});

// 查询附件状态（公开，读者在文章里看上传进度条用）
app.get('/api/files/status', async (req, res) => {
    try {
        const ids = String(req.query.ids || '').split(',').map(x => x.trim()).filter(x => /^[a-z0-9]{6,24}$/.test(x)).slice(0, 40);
        if (!ids.length) return res.json({ files: {} });
        const meta = await getFilesMeta();
        const out = {};
        for (const id of ids) {
            const p = uploadProgress.get(id);
            const m = meta[id];
            if (m && m.aliasOf) {
                const real = meta[m.aliasOf];
                out[id] = real ? { status: 'done', name: real.name, size: real.size, url: '/api/files/' + real.id } : { status: 'missing' };
            } else if (m) {
                out[id] = { status: 'done', name: m.name, size: m.size, url: '/api/files/' + m.id };
            } else if (p && p.status === 'done' && p.resolvedId) {
                const real = meta[p.resolvedId];
                out[id] = real ? { status: 'done', name: real.name, size: real.size, url: '/api/files/' + real.id } : { status: 'missing' };
            } else if (p) {
                out[id] = { status: p.status === 'failed' ? 'failed' : 'uploading', name: p.name || '', size: p.size || 0, loaded: p.loaded || 0 };
            } else {
                out[id] = { status: 'missing' };
            }
        }
        res.json({ files: out });
    } catch (err) {
        res.status(500).json({ error: '查询附件状态失败' });
    }
});

// 上传附件：不压缩、不限大小；内容相同（SHA-256 一致）不重复存储，直接复用已有附件
// 前端可在上传开始前生成 clientId：上传期间先发布文章，读者也能通过进度接口看到进度条
app.post('/api/files', isAdmin, (req, res, next) => {
    fileUpload.single('file')(req, res, (err) => {
        if (err) return res.status(400).json({ error: '上传失败: ' + err.message });
        next();
    });
}, async (req, res) => {
    const inFile = req.file && req.file.path;
    let id = '';
    try {
        if (!req.file) return res.status(400).json({ error: '未上传文件' });
        const origName = fixUploadName(req.file.originalname || 'file').slice(0, 160);
        const size = req.file.size;
        const cid = String((req.body && req.body.clientId) || '');
        id = /^[a-z0-9]{6,24}$/.test(cid) ? cid : (Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
        const ua0 = uploadProgress.get(id) || {};
        uploadProgress.set(id, Object.assign({}, ua0, { id, name: origName, size, loaded: size, status: 'uploading', updatedAt: Date.now() }));

        const meta0 = await getFilesMeta();
        if (meta0[id] && meta0[id].format === 'original') {
            // clientId 撞到已有附件：换新 id
            id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        }

        // 1) 校验内容：SHA-256 相同 → 不存第二份，记录一个 alias 复用已有附件
        const hash = await hashFileSha256(inFile);
        let dup = null;
        for (const k of Object.keys(meta0)) {
            const m = meta0[k];
            if (m && m.format === 'original' && !m.aliasOf && m.hash === hash && m.size === size) { dup = m; break; }
        }
        if (dup) {
            if (!meta0[id]) {
                meta0[id] = { id, aliasOf: dup.id, name: origName, size, format: 'alias', hash, createdAt: Date.now(), uploader: req.user && req.user.username };
                await saveFilesMeta(meta0);
            }
            uploadProgress.set(id, { id, name: origName, size, loaded: size, status: 'done', resolvedId: dup.id, updatedAt: Date.now() });
            return res.json({ success: true, deduped: true, file: dup, url: '/api/files/' + dup.id });
        }

        // 2) 没有相同文件：写入存储（电脑本地流式写入 / GitHub 分片）
        let chunks = 0;
        if (STORAGE_MODE === 'local') {
            await localPutFileStream(ARCHIVE_DIR + id, inFile, size);
        } else {
            const parts = [];
            const fh = await fs.promises.open(inFile, 'r');
            try {
                let off = 0, idx = 0;
                while (off < size) {
                    const len = Math.min(ARCHIVE_CHUNK_BYTES, size - off);
                    const buf = Buffer.alloc(len);
                    await fh.read(buf, 0, len, off);
                    parts.push({ rel: ARCHIVE_DIR + id + '.part' + String(idx).padStart(3, '0'), buffer: buf });
                    off += len;
                    idx++;
                }
            } finally { await fh.close(); }
            if (!parts.length) throw new Error('文件为空');
            chunks = parts.length;
            await writeManyRemoteBuffers(parts, '上传附件: ' + origName + '（' + size + 'B / ' + chunks + ' 片）');
        }
        const entry = {
            id,
            name: origName,
            archiveName: origName,
            size,
            mime: req.file.mimetype || 'application/octet-stream',
            chunks,
            format: 'original',
            storage: STORAGE_MODE,
            hash,
            createdAt: Date.now(),
            uploader: req.user && req.user.username
        };
        const meta = await getFilesMeta();
        meta[id] = entry;
        await saveFilesMeta(meta);
        uploadProgress.set(id, { id, name: origName, size, loaded: size, status: 'done', resolvedId: id, updatedAt: Date.now() });
        res.json({ success: true, file: entry, url: '/api/files/' + id });
    } catch (err) {
        console.error('附件上传错误:', err.message);
        if (id) {
            const ua = uploadProgress.get(id) || {};
            uploadProgress.set(id, Object.assign({}, ua, { id, status: 'failed', updatedAt: Date.now() }));
        }
        res.status(err && err.status ? err.status : 500).json({ error: '上传失败: ' + err.message });
    } finally {
        try { if (inFile) await fs.promises.unlink(inFile); } catch (e) {}
    }
});

// 下载附件：始终返回压缩包（.7z），分片按顺序拼接，浏览器按附件下载
app.get('/api/files/:id', async (req, res) => {
    try {
        const id = String(req.params.id || '');
        if (!/^[a-z0-9]{6,20}$/.test(id)) return res.status(400).json({ error: '非法附件 ID' });
        const meta = await getFilesMeta();
        const entry = meta[id];
        if (!entry) return res.status(404).json({ error: '附件不存在' });
        if (entry.aliasOf) {
            const real = meta[entry.aliasOf];
            if (!real) return res.status(404).json({ error: '附件不存在' });
            return res.redirect(302, '/api/files/' + real.id + (req.query.dl === '0' ? '?dl=0' : ''));
        }
        if (entry.storage === 'lanzou') {
            const target = entry.shareUrl || (entry.lanzouId ? ('https://www.lanzouo.com/' + entry.lanzouId) : '');
            if (!target) return res.status(404).json({ error: '附件链接不存在' });
            res.setHeader('Cache-Control', 'no-store');
            return res.redirect(302, target);
        }
        if (entry.format === 'original') {
            const dispName = entry.name || 'file';
            res.setHeader('Content-Type', entry.mime || 'application/octet-stream');
            res.setHeader('Cache-Control', 'public, max-age=86400');
            if (req.query.dl !== '0') {
                res.setHeader('Content-Disposition', "attachment; filename=\"file\"; filename*=UTF-8''" + encodeURIComponent(dispName));
            }
            if (entry.size) res.setHeader('Content-Length', entry.size);
            const nChunks = Number(entry.chunks) || 0;
            if (nChunks >= 1) {
                for (let i = 0; i < nChunks; i++) {
                    const buf = await readRemoteBuffer(ARCHIVE_DIR + id + '.part' + String(i).padStart(3, '0'));
                    if (!buf) { res.destroy(); return; }
                    await new Promise(resolve => { if (res.write(buf)) resolve(); else res.once('drain', resolve); });
                }
                res.end();
                return;
            }
            if (entry.storage === 'local' || STORAGE_MODE === 'local') {
                await localStreamToResponse(ARCHIVE_DIR + id, res);
                return;
            }
            const original = await readRemoteBuffer(ARCHIVE_DIR + id);
            if (!original) { res.removeHeader('Content-Length'); res.removeHeader('Content-Disposition'); return res.status(404).json({ error: '附件不存在' }); }
            res.end(original);
            return;
        }
        const archiveName = entry.archiveName || (safeArchiveName(entry.name) + '.7z');
        const chunks = Number(entry.chunks) || 0;
        res.setHeader('Content-Type', 'application/x-7z-compressed');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        if (req.query.dl !== '0') {
            res.setHeader('Content-Disposition', "attachment; filename=\"file.7z\"; filename*=UTF-8''" + encodeURIComponent(archiveName));
        }
        if (chunks >= 1) {
            if (entry.archiveSize) res.setHeader('Content-Length', entry.archiveSize);
            for (let i = 0; i < chunks; i++) {
                const buf = await readRemoteBuffer(ARCHIVE_DIR + id + '.part' + String(i).padStart(3, '0'));
                if (!buf) { res.destroy(); return; }
                await new Promise(resolve => { if (res.write(buf)) resolve(); else res.once('drain', resolve); });
            }
            res.end();
            return;
        }
        // 兼容早期单文件存储（uploads/files/<id>.7z）
        const buf = await readRemoteBuffer(ARCHIVE_DIR + id + '.7z');
        if (!buf) return res.status(404).json({ error: '附件不存在' });
        res.setHeader('Content-Length', buf.length);
        res.send(buf);
    } catch (err) {
        if (res.headersSent) { res.destroy(); return; }
        if (isNotFound(err) || (err && err.status === 404)) {
            try { res.removeHeader('Content-Length'); res.removeHeader('Content-Disposition'); res.removeHeader('Content-Type'); } catch (e) {}
            return res.status(404).json({ error: '附件不存在' });
        }
        console.error('读取附件错误:', err.message);
        res.status(500).json({ error: '读取附件失败' });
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
app.get('/api/health', async (req, res) => {
    if (STORAGE_MODE === 'local') {
        let reachable = false;
        try {
            const r = await localRequest('GET', '/health', { timeoutMs: 5000 });
            reachable = r.status === 200;
        } catch (e) {}
        return res.json({ ok: true, storage: 'local', localUrl: CONFIG.LOCAL_STORAGE_URL, localReachable: reachable, fileStorage: FILE_STORAGE });
    }
    res.json({ ok: true, storage: 'github', repo: CONFIG.GITHUB_REPO, branch: CONFIG.GITHUB_BRANCH, fileStorage: FILE_STORAGE });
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
        setAuthCookie(res, username);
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

// ---------- 用户注册（普通用户，role=user） ----------
app.post('/api/auth/register', async (req, res) => {
    try {
        const body = req.body || {};
        const username = String(body.username || '').trim();
        const password = String(body.password || '');
        const displayName = String(body.displayName || '').trim();
        if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
            return res.status(400).json({ error: '用户名需为 3-20 位字母、数字或下划线' });
        }
        if (password.length < 6 || password.length > 64) {
            return res.status(400).json({ error: '密码长度需为 6-64 位' });
        }
        if (displayName && displayName.length > 20) {
            return res.status(400).json({ error: '显示名不能超过 20 个字符' });
        }
        const usersData = await getUsers();
        if (!usersData.users) usersData.users = [];
        if (usersData.users.some(u => String(u.username).toLowerCase() === username.toLowerCase())) {
            return res.status(400).json({ error: '用户名已被占用' });
        }
        let role = 'user';
        let inviteRec = null;
        const inviteRaw = normalizeInvite(body.invite);
        if (inviteRaw) {
            if (!Array.isArray(usersData.invites)) usersData.invites = [];
            inviteRec = usersData.invites.find(i => normalizeInvite(i.code) === inviteRaw);
            if (!inviteRec || inviteRec.revoked) return res.status(400).json({ error: '邀请码无效或已失效' });
            if (inviteRec.usedAt) return res.status(400).json({ error: '邀请码已被使用' });
            role = 'admin';
        }
        const user = {
            username: username,
            password: password,
            role: role,
            displayName: displayName || username,
            avatar: '',
            createdAt: Date.now()
        };
        usersData.users.push(user);
        if (inviteRec) {
            inviteRec.usedAt = new Date().toISOString();
            inviteRec.usedBy = username;
        }
        await saveUsers(usersData);
        req.session.username = username;
        setAuthCookie(res, username);
        await new Promise((resolve) => req.session.save(() => resolve()));
        res.json({ success: true, user: { username: user.username, role: user.role, displayName: user.displayName } });
    } catch (err) {
        console.error('注册错误:', err.message);
        res.status(500).json({ error: '注册失败，请稍后重试' });
    }
});

app.post('/api/auth/logout', (req, res) => {
    clearAuthCookie(res);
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
                displayName: user.displayName || user.username,
                avatar: user.avatar || '',
                github: user.github || '',
                githubBound: Boolean(user.githubId),
                githubOnly: String(user.password || '').indexOf('!github:') === 0,
                microsoft: user.microsoft || '',
                microsoftBound: Boolean(user.microsoftId),
                microsoftOnly: String(user.password || '').indexOf('!microsoft:') === 0
            }
        });
    } catch (err) {
        res.status(500).json({ error: '服务器错误' });
    }
});

// ---------- GitHub 登录（OAuth，与 XPAX 反馈站共用同一个 GitHub OAuth App） ----------
function ghOauthSign(obj) {
    const data = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', CONFIG.SESSION_SECRET).update('oauth:' + data).digest('base64url');
    return data + '.' + sig;
}

function ghOauthVerify(token) {
    if (!token || typeof token !== 'string') return null;
    const i = token.lastIndexOf('.');
    if (i <= 0) return null;
    const data = token.slice(0, i), sig = token.slice(i + 1);
    const want = crypto.createHmac('sha256', CONFIG.SESSION_SECRET).update('oauth:' + data).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(want);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try {
        const o = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
        if (o && o.exp && Date.now() > o.exp) return null;
        return o;
    } catch (e) { return null; }
}

app.get('/api/auth/github/start', (req, res) => {
    if (!GITHUB_OAUTH_ENABLED) return res.redirect('/?oauth_error=not_configured');
    const intent = req.query.intent === 'bind' ? 'bind' : 'login';
    const payload = { n: crypto.randomBytes(8).toString('hex'), exp: Date.now() + 10 * 60 * 1000, i: intent };
    if (intent === 'bind') {
        if (!req.session || !req.session.username) return res.redirect('/?oauth_error=login_required');
        payload.u = req.session.username;
    }
    const state = ghOauthSign(payload);
    const params = new URLSearchParams({
        client_id: CONFIG.GITHUB_OAUTH_CLIENT_ID,
        redirect_uri: GH_OAUTH_REDIRECT,
        scope: 'read:user',
        state,
        allow_signup: 'true'
    });
    res.redirect('https://github.com/login/oauth/authorize?' + params.toString());
});

app.get('/api/auth/github/callback', async (req, res) => {
    const back = '/?oauth_error=';
    try {
        if (!GITHUB_OAUTH_ENABLED) return res.redirect(back + 'not_configured');
        if (req.query.error) return res.redirect(back + String(req.query.error));
        const st = ghOauthVerify(req.query.state);
        if (!st) return res.redirect(back + 'state');
        const code = String(req.query.code || '');
        if (!code) return res.redirect(back + 'nocode');
        const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': 'myblog-github-oauth' },
            body: JSON.stringify({
                client_id: CONFIG.GITHUB_OAUTH_CLIENT_ID,
                client_secret: CONFIG.GITHUB_OAUTH_CLIENT_SECRET,
                code,
                redirect_uri: GH_OAUTH_REDIRECT
            })
        });
        const tokenData = await tokenRes.json().catch(() => null);
        if (!tokenData || !tokenData.access_token) return res.redirect(back + 'exchange');
        const ghRes = await fetch('https://api.github.com/user', {
            headers: { 'Authorization': 'Bearer ' + tokenData.access_token, 'Accept': 'application/vnd.github+json', 'User-Agent': 'myblog-github-oauth' }
        });
        const gh = await ghRes.json().catch(() => null);
        if (!ghRes.ok || !gh || !gh.id) return res.redirect(back + 'profile');
        const gid = 'gh:' + gh.id;
        const login = String(gh.login || ('github' + gh.id)).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 39) || ('github' + gh.id);
        const displayName = String(gh.name || gh.login || login).slice(0, 40);
        const avatar = String(gh.avatar_url || '');
        const usersData = await getUsers();
        if (!usersData.users) usersData.users = [];
        const stateMode = (st && st.i) || 'login';
        if (stateMode === 'bind') {
            // 绑定到当前已登录的现有账号
            const boundUser = usersData.users.find(u => u.username === st.u);
            if (!boundUser) return res.redirect(back + 'user');
            const other = usersData.users.find(u => u.githubId === gid && u.username !== boundUser.username);
            if (other) return res.redirect(back + 'already_bound');
            boundUser.githubId = gid;
            boundUser.github = gh.login || login;
            if (avatar && !boundUser.avatar) boundUser.avatar = avatar;
            await saveUsers(usersData);
            return res.redirect('/?github=bind_ok');
        }
        // 登录：仅按已绑定的 githubId 匹配，不按用户名自动关联，避免同名 GitHub 账号接管本地账号
        let user = usersData.users.find(u => u.githubId === gid);
        if (user) {
            if (!user.github) user.github = gh.login || login;
            if (!user.displayName) user.displayName = displayName;
            if (avatar && !user.avatar) user.avatar = avatar;
        } else {
            let uname = login;
            let n = 1;
            while (usersData.users.some(u => String(u.username).toLowerCase() === uname.toLowerCase())) uname = login + '-' + (++n);
            user = {
                username: uname,
                password: '!github:' + crypto.randomBytes(16).toString('hex'),
                role: 'user',
                displayName,
                avatar,
                githubId: gid,
                github: gh.login || login,
                createdAt: Date.now()
            };
            usersData.users.push(user);
        }
        await saveUsers(usersData);
        req.session.username = user.username;
        setAuthCookie(res, user.username);
        await new Promise((resolve) => req.session.save(() => resolve()));
        res.redirect('/?github=ok');
    } catch (err) {
        console.error('GitHub 登录回调错误:', err.message);
        res.redirect(back + 'exchange');
    }
});

app.post('/api/auth/github/unbind', async (req, res) => {
    try {
        if (!req.session || !req.session.username) return res.status(401).json({ error: '未登录' });
        const usersData = await getUsers();
        const user = usersData.users.find(u => u.username === req.session.username);
        if (!user) return res.status(404).json({ error: '用户不存在' });
        if (String(user.password || '').indexOf('!github:') === 0) {
            return res.status(400).json({ error: '该账号仅通过 GitHub 登录，不能解绑' });
        }
        delete user.githubId;
        delete user.github;
        await saveUsers(usersData);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: '解绑失败' });
    }
});


// ---------- Microsoft 登录（Microsoft 身份平台 v2.0 + Microsoft Graph） ----------
function msAuthorizeUrl(state) {
    const params = new URLSearchParams({
        client_id: CONFIG.MICROSOFT_CLIENT_ID,
        response_type: 'code',
        redirect_uri: MS_OAUTH_REDIRECT,
        response_mode: 'query',
        scope: 'openid profile email User.Read',
        state
    });
    return 'https://login.microsoftonline.com/' + encodeURIComponent(CONFIG.MICROSOFT_TENANT || 'common') + '/oauth2/v2.0/authorize?' + params.toString();
}

app.get('/api/auth/microsoft/start', (req, res) => {
    if (!MICROSOFT_OAUTH_ENABLED) return res.redirect('/?oauth_error=not_configured');
    const intent = req.query.intent === 'bind' ? 'bind' : 'login';
    const payload = { n: crypto.randomBytes(8).toString('hex'), exp: Date.now() + 10 * 60 * 1000, i: intent };
    if (intent === 'bind') {
        if (!req.session || !req.session.username) return res.redirect('/?oauth_error=login_required');
        payload.u = req.session.username;
    }
    res.redirect(msAuthorizeUrl(ghOauthSign(payload)));
});

app.get('/api/auth/microsoft/callback', async (req, res) => {
    const back = '/?oauth_error=';
    try {
        if (!MICROSOFT_OAUTH_ENABLED) return res.redirect(back + 'not_configured');
        if (req.query.error) return res.redirect(back + String(req.query.error));
        const st = ghOauthVerify(req.query.state);
        if (!st) return res.redirect(back + 'state');
        const code = String(req.query.code || '');
        if (!code) return res.redirect(back + 'nocode');
        const tenant = encodeURIComponent(CONFIG.MICROSOFT_TENANT || 'common');
        const tokenRes = await fetch('https://login.microsoftonline.com/' + tenant + '/oauth2/v2.0/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
            body: new URLSearchParams({
                client_id: CONFIG.MICROSOFT_CLIENT_ID,
                client_secret: CONFIG.MICROSOFT_CLIENT_SECRET,
                grant_type: 'authorization_code',
                code,
                redirect_uri: MS_OAUTH_REDIRECT,
                scope: 'openid profile email User.Read'
            }).toString()
        });
        const tokenData = await tokenRes.json().catch(() => null);
        if (!tokenData || !tokenData.access_token) return res.redirect(back + 'exchange');
        const meRes = await fetch('https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName', {
            headers: { 'Authorization': 'Bearer ' + tokenData.access_token, 'Accept': 'application/json' }
        });
        const me = await meRes.json().catch(() => null);
        if (!meRes.ok || !me || !me.id) return res.redirect(back + 'profile');
        const msId = 'ms:' + me.id;
        const email = String(me.mail || me.userPrincipalName || '').slice(0, 120);
        const displayName = String(me.displayName || (email ? email.split('@')[0] : '') || 'Microsoft 用户').slice(0, 40);
        let baseLogin = String((email.split('@')[0] || '') || ('microsoft' + String(me.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 6))).replace(/[^A-Za-z0-9_-]/g, '');
        if (!baseLogin) baseLogin = 'microsoft';
        baseLogin = baseLogin.slice(0, 30);
        // 头像：Graph /me/photo（失败忽略）
        let photo = '';
        try {
            const pr = await fetch('https://graph.microsoft.com/v1.0/me/photo/$value', {
                headers: { 'Authorization': 'Bearer ' + tokenData.access_token }
            });
            if (pr.ok) {
                const type = String(pr.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
                const buf = Buffer.from(await pr.arrayBuffer());
                if (/^image\//.test(type) && buf.length && buf.length < 200 * 1024) {
                    photo = 'data:' + type + ';base64,' + buf.toString('base64');
                }
            }
        } catch (e) { /* ignore photo errors */ }

        const usersData = await getUsers();
        if (!usersData.users) usersData.users = [];
        const stateMode = (st && st.i) || 'login';
        if (stateMode === 'bind') {
            const boundUser = usersData.users.find(u => u.username === st.u);
            if (!boundUser) return res.redirect(back + 'user');
            const other = usersData.users.find(u => u.microsoftId === msId && u.username !== boundUser.username);
            if (other) return res.redirect(back + 'already_bound');
            boundUser.microsoftId = msId;
            boundUser.microsoft = email || displayName;
            if (photo) {
                boundUser.microsoftPhoto = photo;
                if (!boundUser.avatar) boundUser.avatar = '/api/avatars/' + encodeURIComponent(boundUser.username);
            }
            if (!boundUser.displayName) boundUser.displayName = displayName;
            await saveUsers(usersData);
            return res.redirect('/?microsoft=bind_ok');
        }
        let user = usersData.users.find(u => u.microsoftId === msId);
        if (user) {
            user.microsoft = email || displayName;
            if (!user.displayName) user.displayName = displayName;
            if (photo) {
                user.microsoftPhoto = photo;
                if (!user.avatar || String(user.avatar).indexOf('/api/avatars/') === 0) {
                    user.avatar = '/api/avatars/' + encodeURIComponent(user.username);
                }
            }
        } else {
            let uname = baseLogin;
            let n = 1;
            while (usersData.users.some(u => String(u.username).toLowerCase() === uname.toLowerCase())) uname = baseLogin + '-' + (++n);
            user = {
                username: uname,
                password: '!microsoft:' + crypto.randomBytes(16).toString('hex'),
                role: 'user',
                displayName,
                avatar: photo ? ('/api/avatars/' + encodeURIComponent(uname)) : '',
                microsoftId: msId,
                microsoft: email || displayName,
                microsoftPhoto: photo || '',
                createdAt: Date.now()
            };
            usersData.users.push(user);
        }
        await saveUsers(usersData);
        req.session.username = user.username;
        setAuthCookie(res, user.username);
        await new Promise((resolve) => req.session.save(() => resolve()));
        res.redirect('/?microsoft=ok');
    } catch (err) {
        console.error('Microsoft 登录回调错误:', err.message);
        res.redirect(back + 'exchange');
    }
});

app.post('/api/auth/microsoft/unbind', async (req, res) => {
    try {
        if (!req.session || !req.session.username) return res.status(401).json({ error: '未登录' });
        const usersData = await getUsers();
        const user = usersData.users.find(u => u.username === req.session.username);
        if (!user) return res.status(404).json({ error: '用户不存在' });
        if (String(user.password || '').indexOf('!microsoft:') === 0) {
            return res.status(400).json({ error: '该账号仅通过 Microsoft 登录，不能解绑' });
        }
        delete user.microsoftId;
        delete user.microsoft;
        await saveUsers(usersData);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: '解绑失败' });
    }
});

// Microsoft Graph 头像（以 data URL 存于用户记录，这里转成二进制输出）
app.get('/api/avatars/:username', async (req, res) => {
    try {
        const usersData = await getUsers();
        const user = (usersData.users || []).find(u => u.username === req.params.username);
        const raw = user && typeof user.microsoftPhoto === 'string' ? user.microsoftPhoto : '';
        const m = /^data:([^;]+);base64,(.+)$/.exec(raw);
        if (!m) return res.status(404).json({ error: '头像不存在' });
        const buf = Buffer.from(m[2], 'base64');
        res.setHeader('Content-Type', m[1]);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.end(buf);
    } catch (err) {
        res.status(500).json({ error: '读取头像失败' });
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
                        displayName: user.displayName || user.username,
                        avatar: user.avatar || '',
                        github: user.github || '',
                        githubBound: Boolean(user.githubId),
                        githubOnly: String(user.password || '').indexOf('!github:') === 0,
                        microsoft: user.microsoft || '',
                        microsoftBound: Boolean(user.microsoftId),
                        microsoftOnly: String(user.password || '').indexOf('!microsoft:') === 0
                    }
                };
            }
        }
        res.json({ config, posts, auth, githubAuth: { enabled: GITHUB_OAUTH_ENABLED }, microsoftAuth: { enabled: MICROSOFT_OAUTH_ENABLED }, fileStorage: FILE_STORAGE, lanzouMaxMB: CONFIG.LANZOU_MAX_MB });
    } catch (err) {
        console.error('bootstrap 错误:', err.message);
        res.status(500).json({ error: '初始化失败: ' + err.message });
    }
});

// ---------- 管理员邀请码（5×5 共 25 位，字符集剔除 A / D / F / 0 / 1，一次性使用） ----------
const INVITE_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('').filter(c => 'ADF01'.indexOf(c) === -1).join('');
function generateInviteCode() {
    const bytes = crypto.randomBytes(25);
    let out = '';
    for (let i = 0; i < 25; i++) out += INVITE_CHARS[bytes[i] % INVITE_CHARS.length];
    return out.match(/.{5}/g).join('-');
}
function normalizeInvite(input) {
    return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

app.get('/api/admin/invites', isSuperAdmin, async (req, res) => {
    try {
        const usersData = await getUsers();
        const invites = (usersData.invites || []).slice()
            .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
            .map(i => ({
                code: i.code,
                status: i.revoked ? 'revoked' : (i.usedAt ? 'used' : 'unused'),
                createdAt: i.createdAt || '',
                usedAt: i.usedAt || null,
                usedBy: i.usedBy || '',
                createdBy: i.createdBy || ''
            }));
        res.json({ invites });
    } catch (err) {
        res.status(500).json({ error: '加载邀请码失败' });
    }
});

app.post('/api/admin/invites', isSuperAdmin, async (req, res) => {
    try {
        const count = Math.min(5, Math.max(1, Number(req.body && req.body.count) || 1));
        const usersData = await getUsers();
        if (!Array.isArray(usersData.invites)) usersData.invites = [];
        const made = [];
        for (let i = 0; i < count; i++) {
            let code;
            do { code = generateInviteCode(); } while (usersData.invites.some(x => normalizeInvite(x.code) === normalizeInvite(code)));
            const inv = { code, createdBy: req.user.username, createdAt: new Date().toISOString(), usedAt: null, usedBy: null, revoked: false };
            usersData.invites.push(inv);
            made.push({ code: inv.code, status: 'unused', createdAt: inv.createdAt });
        }
        await saveUsers(usersData);
        res.json({ success: true, invites: made });
    } catch (err) {
        console.error('生成邀请码失败:', err.message);
        res.status(500).json({ error: '生成邀请码失败' });
    }
});

app.delete('/api/admin/invites/:code', isSuperAdmin, async (req, res) => {
    try {
        const flat = normalizeInvite(req.params.code);
        const usersData = await getUsers();
        const inv = (usersData.invites || []).find(i => normalizeInvite(i.code) === flat);
        if (!inv) return res.status(404).json({ error: '邀请码不存在' });
        if (inv.usedAt) return res.status(400).json({ error: '已使用的邀请码不能撤销' });
        inv.revoked = true;
        await saveUsers(usersData);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: '撤销失败' });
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

// 梯子路径：返回文章文件 MD5 的后 5 位
app.get('/api/posts/:id/ladder', async (req, res) => {
    try {
        const post = await getPostContent(req.params.id);
        if (!post) return res.status(404).json({ error: '文章不存在' });
        const ladder = postLadder(post);
        res.json({ id: post.id || req.params.id, ladder, path: '/p/' + ladder });
    } catch (err) {
        console.error('获取梯子路径错误:', err.message);
        res.status(500).json({ error: '获取梯子路径失败' });
    }
});

app.get('/api/posts/:id', async (req, res) => {
    try {
        let key = req.params.id;
        let post = await getPostContent(key);
        // 支持用梯子路径（MD5 后 5 位）访问文章
        if (!post && /^[0-9a-f]{5}$/.test(key)) {
            const realId = await findPostIdByLadder(key);
            if (realId) { key = realId; post = await getPostContent(realId); }
        }
        if (!post) return res.status(404).json({ error: '文章不存在' });
        if (!post.id) post.id = key;
        const usersData = await getUsers();
        const user = usersData.users.find(u => u.username === post.author);
        post.authorDisplay = user ? (user.displayName || user.username) : (post.author || '未知');
        post.authorAvatar = user ? (user.avatar || '') : '';
        post.views = (post.views || 0) + 1;
        // 阅读数异步落库：不阻塞文章打开
        savePostContent(key, post).catch(e => console.error('更新阅读数失败:', e.message));
        res.json({ post, ladder: postLadder(post) });
    } catch (err) {
        console.error('获取文章详情错误:', err.message);
        res.status(500).json({ error: '获取文章失败: ' + err.message });
    }
});

app.post('/api/posts', isAdmin, async (req, res) => {
    try {
        const { title, content, cover } = req.body;
        if (!title || !content) return res.status(400).json({ error: '标题和内容不能为空' });
        let files = [];
        if (Array.isArray(req.body.files) && req.body.files.length) {
            const meta = await getFilesMeta();
            files = req.body.files.slice(0, 10).map(x => {
                const id = String(x && x.id ? x.id : x);
                let m = meta[id];
                if (m && m.aliasOf) m = meta[m.aliasOf] || m;
                if (!m) {
                    // 上传尚未结束：先存占位附件，读者会看到上传进度条，完成后变成下载链接
                    if (x && typeof x === 'object' && x.name) {
                        return { id, name: String(x.name).slice(0, 160), archiveName: String(x.name).slice(0, 160), size: Number(x.size) || 0, format: 'original', status: 'uploading' };
                    }
                    return null;
                }
                return { id: m.id, name: m.name, archiveName: m.archiveName || m.name, size: m.size, archiveSize: m.archiveSize, format: m.format || 'original', mime: m.mime, status: 'done' };
            }).filter(Boolean);
        }
        const id = generateId(title, content);
        const index = await getIndex();
        if (index.posts.find(p => p.id === id)) {
            return res.status(400).json({ error: '文章已存在' });
        }
        const newPost = {
            id, title, content,
            cover: cover || '',
            files,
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

        const fullUrl = `${req.protocol}://${req.get('host')}/p/${postLadder(newPost)}`;
        res.json({ post: newPost, url: fullUrl });
    } catch (err) {
        console.error('发布文章错误:', err);
        res.status(500).json({ error: '发布失败' });
    }
});

// 批量删除文章（文章删除管理页，支持多选）
app.post('/api/posts/batch-delete', isAdmin, async (req, res) => {
    try {
        const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.filter(x => typeof x === 'string' && x) : [];
        if (!ids.length) return res.status(400).json({ error: '请先勾选要删除的文章' });
        const index = await getIndex();
        const deleted = [];
        const skipped = [];
        for (const id of ids) {
            const idx = index.posts.findIndex(p => p.id === id);
            if (idx === -1) { skipped.push({ id, reason: '文章不存在' }); continue; }
            const meta = index.posts[idx];
            if (req.user.role !== 'super_admin' && meta.author !== req.user.username) {
                skipped.push({ id, title: meta.title, reason: '只能删除自己的文章' });
                continue;
            }
            index.posts.splice(idx, 1);
            deleted.push(id);
        }
        if (deleted.length) {
            await saveIndex(index);
            for (const id of deleted) {
                try { await deletePostFile(id); } catch (e) { console.error('删除文章文件失败:', id, e.message); }
            }
        }
        res.json({ success: true, deleted: deleted.length, deletedIds: deleted, skipped });
    } catch (err) {
        console.error('批量删除文章错误:', err.message);
        res.status(500).json({ error: '批量删除失败: ' + err.message });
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
app.get('/delete', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/p/:id', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});


// ---------- SEO：robots.txt / sitemap.xml / IndexNow 校验文件 ----------
const INDEXNOW_KEY = process.env.INDEXNOW_KEY || '8f3c2a6e9b1d4f70a5c8e2d6b9f1a3c7';
function siteOrigin(req) {
    const h = String(req.headers['x-forwarded-host'] || req.headers.host || 'myblog-vbpo.onrender.com').split(',')[0].trim();
    return 'https://' + h;
}
app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send('User-agent: *\nAllow: /\n\nSitemap: ' + siteOrigin(req) + '/sitemap.xml\n');
});
app.get('/sitemap.xml', (req, res) => {
    res.type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>' + siteOrigin(req) + '/</loc><changefreq>daily</changefreq><priority>1.0</priority></url>\n</urlset>\n');
});
app.get('/' + INDEXNOW_KEY + '.txt', (req, res) => {
    res.type('text/plain').send(INDEXNOW_KEY);
});

// ---------- 启动 ----------
app.listen(PORT, () => {
    console.log(`博客服务已启动: http://localhost:${PORT}`);
    console.log(STORAGE_MODE === 'local' ? `数据存储: 电脑本地(${CONFIG.LOCAL_STORAGE_URL})` : `数据存储: GitHub(${CONFIG.GITHUB_REPO}@${CONFIG.GITHUB_BRANCH})`);
});
