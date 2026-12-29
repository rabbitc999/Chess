#!/usr/bin/env node
// 一键启动：构建前端 -> 启动 Rust 后端 -> 静态服务器托管页面 -> 打开浏览器
// 用法：node start.mjs           完整启动（推荐）
//       node start.mjs --no-rust 只用浏览器内置引擎（不启动后端）
//       node start.mjs --no-open 不自动打开浏览器
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.GOMOKU_PORT || 8081);
const BACKEND_PORT = 18082;
const NO_RUST = process.argv.includes('--no-rust');
const NO_OPEN = process.argv.includes('--no-open');

// 静态服务器的扩展名 -> MIME 映射，保证浏览器正确解析 HTML/JS/JSON 等资源
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/** 统一日志前缀，便于在终端区分五子棋自身的输出 */
const log = (...a) => console.log('[五子棋]', ...a);

/**
 * 同步执行一条命令（继承 stdio），Windows 下走 shell。
 * @param cmd 可执行命令
 * @param args 参数数组
 * @param opts 额外 spawnSync 选项
 * @returns 命令是否成功退出（status === 0）
 */
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...opts,
  });
  return r.status === 0;
}

/**
 * 确保前端产物 dist/app.js 存在，缺失则调用 npm run build 构建。
 * @returns 前端是否就绪
 */
async function ensureFrontend() {
  try {
    await stat(path.join(ROOT, 'dist', 'app.js'));
    log('前端产物已就绪 (dist/app.js)');
    return true;
  } catch {
    log('未找到前端产物，正在构建 npm run build ...');
    return run('npm', ['run', 'build']);
  }
}

/**
 * 启动 Rust 后端：二进制缺失时先 cargo 编译，再 spawn serve 子进程并轮询 /health。
 * --no-rust 时跳过；启动超时则返回子进程对象，前端会自动回退内置引擎。
 * @returns 后端子进程；未启动返回 null
 */
async function startBackend() {
  if (NO_RUST) { log('已指定 --no-rust，跳过后端（使用浏览器内置引擎）'); return null; }
  const exe = path.join(ROOT, 'rust', 'target', 'release',
    process.platform === 'win32' ? 'gomoku.exe' : 'gomoku');
  try {
    await stat(exe);
  } catch {
    log('未找到 Rust 后端二进制，正在编译 cargo build --release ...');
    if (!run('cargo', ['build', '--release', '--manifest-path',
      path.join(ROOT, 'rust', 'Cargo.toml')])) {
      log('后端编译失败，将使用浏览器内置引擎');
      return null;
    }
  }
  const child = spawn(exe, ['serve', '--port', String(BACKEND_PORT)], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.stdout.write(`[后端] ${d}`));
  child.stderr.on('data', d => process.stderr.write(`[后端] ${d}`));
  child.on('exit', code => log(`Rust 后端已退出 (code=${code})`));
  for (let i = 0; i < 30; i++) {
    if (await healthOk(`http://127.0.0.1:${BACKEND_PORT}/health`)) {
      log(`Rust 后端已就绪: http://127.0.0.1:${BACKEND_PORT}/health`);
      return child;
    }
    await delay(200);
  }
  log('后端启动超时，前端将自动回退到内置引擎');
  return child;
}

/**
 * 探测后端健康接口，600ms 超时；网络异常视为不可用。
 * @param url 健康检查地址
 * @returns 后端是否返回成功响应
 */
async function healthOk(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(600) });
    return res.ok;
  } catch { return false; }
}
/** 返回一个在 ms 毫秒后 resolve 的 Promise，用于轮询间隔等待 */
const delay = ms => new Promise(r => setTimeout(r, ms));

/**
 * 启动静态文件服务器托管前端页面，并做路径穿越防护（拒绝 ROOT 之外的文件）。
 * 监听失败（如端口占用）会打印提示并退出。
 * @returns http.Server 实例
 */
function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const file = path.resolve(ROOT, rel);
      if (!file.startsWith(ROOT)) { res.writeHead(403); res.end('Forbidden'); return; }
      const data = await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    }
  });
  server.on('error', e => {
    if (e.code === 'EADDRINUSE') {
      log(`端口 ${PORT} 已被占用，请关闭占用程序或设置 GOMOKU_PORT 环境变量`);
    } else log('静态服务器错误:', e.message);
    process.exit(1);
  });
  // 仅绑定回环地址，并在打开浏览器前确认该端口返回的确实是本页面
  server.listen(PORT, '127.0.0.1', async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1500) });
      const html = await res.text();
      if (!res.ok || !html.includes('<title>五子棋</title>')) {
        log(`端口 ${PORT} 已被其他服务占用，请设置 GOMOKU_PORT 换一个端口`);
        process.exit(1);
      }
    } catch (e) {
      log(`无法验证本地页面（${e.message}），请设置 GOMOKU_PORT 换一个端口`);
      process.exit(1);
    }
    log(`页面已就绪：http://127.0.0.1:${PORT}`);
    log('按 Ctrl+C 停止（会同时关闭后端）');
    if (!NO_OPEN) openBrowser(`http://127.0.0.1:${PORT}`);
  });
  return server;
}

/**
 * 按平台调用系统命令打开浏览器（Windows start / macOS open / Linux xdg-open）。
 * 以 detached 方式启动并 unref，避免阻塞主进程退出。
 * @param url 要打开的页面地址
 */
function openBrowser(url) {
  const p = process.platform;
  let cmd, args;
  if (p === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '""', url]; }
  else if (p === 'darwin') { cmd = 'open'; args = [url]; }
  else { cmd = 'xdg-open'; args = [url]; }
  const c = spawn(cmd, args, { stdio: 'ignore', detached: true });
  c.on('error', () => log('无法自动打开浏览器，请手动访问', url));
  c.unref();
}

let backend = null;
let server = null;
/**
 * 优雅退出：先关闭后端子进程与静态服务器，300ms 后强制退出进程。
 * 绑定到 SIGINT/SIGTERM，保证 Ctrl+C 时一并关掉后端。
 */
function shutdown() {
  log('正在停止...');
  if (backend && !backend.killed) backend.kill();
  if (server) server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

log('=== 五子棋 一键启动 ===');
await ensureFrontend();
backend = await startBackend();
server = startStaticServer();
