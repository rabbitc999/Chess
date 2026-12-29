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
const PORT = Number(process.env.CHESS_PORT || 18080);
const BACKEND_PORT = 18081;
const NO_RUST = process.argv.includes('--no-rust');
const NO_OPEN = process.argv.includes('--no-open');

/** 静态资源的扩展名到 Content-Type 映射；未列出的类型按二进制流返回。 */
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

/** 统一日志前缀，便于和后端/子进程输出区分。 */
const log = (...a) => console.log('[象棋]', ...a);

/**
 * 同步执行构建/编译命令；Windows 下走 shell 以解析 .cmd/.bat，其他平台直接调用可执行文件。
 * @param cmd 命令名
 * @param args 参数数组
 * @param opts spawnSync 附加选项
 * @returns 子进程是否正常退出（status === 0）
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
 * 确保前端产物存在：已有 dist/app.js 直接跳过，否则调用 npm run build 构建。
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
 * 启动 Rust 后端：缺二进制时先 cargo build --release，然后拉起 serve 子进程并轮询 /health。
 * 编译失败或健康探测超时都不阻塞前端启动，页面会自动回退到浏览器内置引擎。
 * @returns 后端子进程；指定 --no-rust 时为 null
 */
async function startBackend() {
  if (NO_RUST) { log('已指定 --no-rust，跳过后端（使用浏览器内置引擎）'); return null; }
  const exe = path.join(ROOT, 'rust', 'target', 'release',
    process.platform === 'win32' ? 'xiangqi.exe' : 'xiangqi');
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
  // 等待 /health 就绪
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
 * 健康探测：带 600ms 超时的 fetch，任何异常都视为不健康。
 * @param url /health 地址
 * @returns 服务是否返回成功状态
 */
async function healthOk(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(600) });
    return res.ok;
  } catch { return false; }
}
/** 定时器版等待，供后端启动轮询使用。 */
const delay = ms => new Promise(r => setTimeout(r, ms));

/**
 * 启动静态文件服务器托管 index.html 与前端产物。
 * 先解码 URL 并解析为绝对路径，用前缀检查阻止 `..` 越界读取；读不到文件一律 404。
 * @returns 已 listen 的 http.Server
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
      log(`端口 ${PORT} 已被占用，请关闭占用程序或设置 CHESS_PORT 环境变量`);
    } else log('静态服务器错误:', e.message);
    process.exit(1);
  });
  // 仅绑定回环地址，并在打开浏览器前确认该端口返回的确实是本页面，避免被其他本地服务抢占
  server.listen(PORT, '127.0.0.1', async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1500) });
      const html = await res.text();
      if (!res.ok || !html.includes('<title>中国象棋</title>')) {
        log(`端口 ${PORT} 已被其他服务占用，请设置 CHESS_PORT 换一个端口`);
        process.exit(1);
      }
    } catch (e) {
      log(`无法验证本地页面（${e.message}），请设置 CHESS_PORT 换一个端口`);
      process.exit(1);
    }
    log(`页面已就绪：http://127.0.0.1:${PORT}`);
    log('按 Ctrl+C 停止（会同时关闭后端）');
    if (!NO_OPEN) openBrowser(`http://127.0.0.1:${PORT}`);
  });
  return server;
}

/**
 * 跨平台打开浏览器：Windows 用 `start`、macOS 用 `open`、其余用 `xdg-open`。
 * 进程 detatch 后 unref，避免阻塞本脚本；失败只提示，不影响服务运行。
 * @param url 要在浏览器中打开的页面地址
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
/** 收到 SIGINT/SIGTERM 时同时关闭后端子进程与静态服务器，再延迟退出。 */
function shutdown() {
  log('正在停止...');
  if (backend && !backend.killed) backend.kill();
  if (server) server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

log('=== 中国象棋 一键启动 ===');
await ensureFrontend();
backend = await startBackend();
server = startStaticServer();
