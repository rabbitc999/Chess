#!/usr/bin/env node
// 围棋独立一键启动：构建前端 -> 启动 Rust 后端 -> 静态服务器 -> 打开浏览器
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.GO_PORT || 18084);
const BACKEND_PORT = 18083;
const NO_RUST = process.argv.includes('--no-rust');
const NO_OPEN = process.argv.includes('--no-open');

/** 静态服务器的 MIME 映射；显式声明 utf-8 避免中文页面乱码 */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};
/** 统一日志前缀，便于区分前端、后端与启动器自身的输出 */
const log = (...a) => console.log('[围棋]', ...a);

/**
 * 同步执行子进程并把输出透传到当前终端。
 * Windows 下必须走 shell 才能正确解析 npm/cargo 等命令。
 * @param cmd 可执行命令
 * @param args 参数数组
 * @returns 子进程是否成功退出
 */
function run(cmd, args) {
  return spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;
}
/** Promise 化的延时，用于轮询等待后端就绪 */
const delay = ms => new Promise(r => setTimeout(r, ms));
/**
 * 探测后端健康接口，超时或网络异常一律视为不可用。
 * @param url 健康检查地址
 * @returns 服务是否返回成功状态
 */
async function healthOk(url) {
  try { return (await fetch(url, { signal: AbortSignal.timeout(600) })).ok; } catch { return false; }
}

/**
 * 确保前端产物存在，缺失时自动执行一次构建。
 * @returns 前端是否就绪
 */
async function ensureFrontend() {
  try { await stat(path.join(ROOT, 'dist', 'app.js')); log('前端产物已就绪'); return true; }
  catch { log('正在构建前端 ...'); return run('npm', ['run', 'build']); }
}

/**
 * 按需编译并启动 Rust 后端；编译失败或 --no-rust 时返回 null，前端会回退到内置引擎。
 * 启动后轮询 /health 最多 6 秒，避免前端在后端尚未监听时发起请求。
 * @returns 后端子进程句柄，或 null
 */
async function startBackend() {
  if (NO_RUST) { log('已指定 --no-rust，跳过后端'); return null; }
  const exe = path.join(ROOT, 'rust', 'target', 'release',
    process.platform === 'win32' ? 'igo.exe' : 'igo');
  try { await stat(exe); }
  catch {
    log('正在编译 Rust 后端 ...');
    if (!run('cargo', ['build', '--release', '--manifest-path', path.join(ROOT, 'rust', 'Cargo.toml')])) {
      log('后端编译失败，将使用浏览器内置引擎'); return null;
    }
  }
  const child = spawn(exe, ['serve', '--port', String(BACKEND_PORT)], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => process.stdout.write(`[后端] ${d}`));
  child.stderr.on('data', d => process.stderr.write(`[后端] ${d}`));
  for (let i = 0; i < 30; i++) {
    if (await healthOk(`http://127.0.0.1:${BACKEND_PORT}/health`)) { log('Rust 后端已就绪'); return child; }
    await delay(200);
  }
  return child;
}

/**
 * 启动静态文件服务器托管 index.html 与 dist 产物。
 * 用 path.resolve + startsWith 校验阻止 ../ 路径穿越读取工作区外的文件。
 * @returns HTTP 服务器实例
 */
function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const file = path.resolve(ROOT, rel);
      // 防目录穿越：解析后的绝对路径必须仍位于项目根目录内
      if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403); res.end('Forbidden'); return; }
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch { res.writeHead(404); res.end('404 Not Found'); }
  });
  server.on('error', e => { log(e.code === 'EADDRINUSE' ? `端口 ${PORT} 已被占用` : e.message); process.exit(1); });
  // 仅绑定回环地址，并在打开浏览器前确认该端口返回的确实是本页面，避免被其他本地服务抢占
  server.listen(PORT, '127.0.0.1', async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1500) });
      const html = await res.text();
      if (!res.ok || !html.includes('<title>围棋</title>')) {
        log(`端口 ${PORT} 已被其他服务占用，请设置 GO_PORT 换一个端口`);
        process.exit(1);
      }
    } catch (e) {
      log(`无法验证本地页面（${e.message}），请设置 GO_PORT 换一个端口`);
      process.exit(1);
    }
    log(`页面已就绪：http://127.0.0.1:${PORT}`);
    if (!NO_OPEN) {
      const args = process.platform === 'win32' ? ['/c', 'start', '""', `http://127.0.0.1:${PORT}`]
        : process.platform === 'darwin' ? [`http://127.0.0.1:${PORT}`] : ['xdg-open', `http://127.0.0.1:${PORT}`];
      spawn(process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open',
        args, { stdio: 'ignore', detached: true }).unref();
    }
  });
  return server;
}

let backend = null;
let server = null;
/** 收到 SIGINT/SIGTERM 时先关后端与静态服务器，再延时退出以便连接收尾 */
function shutdown() {
  log('正在停止...');
  if (backend && !backend.killed) backend.kill();
  if (server) server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

log('=== 围棋 一键启动 ===');
await ensureFrontend();
backend = await startBackend();
server = startStaticServer();
