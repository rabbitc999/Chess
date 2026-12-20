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
const PORT = Number(process.env.CHESS_PORT || 8080);
const BACKEND_PORT = 18081;
const NO_RUST = process.argv.includes('--no-rust');
const NO_OPEN = process.argv.includes('--no-open');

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

const log = (...a) => console.log('[象棋]', ...a);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...opts,
  });
  return r.status === 0;
}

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
  const weights = path.join(ROOT, 'models', 'rl-weights.json');
  const child = spawn(exe, ['serve', '--port', String(BACKEND_PORT), '--weights', weights], {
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

async function healthOk(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(600) });
    return res.ok;
  } catch { return false; }
}
const delay = ms => new Promise(r => setTimeout(r, ms));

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
  server.listen(PORT, () => {
    log(`页面已就绪：http://127.0.0.1:${PORT}`);
    log('按 Ctrl+C 停止（会同时关闭后端）');
    if (!NO_OPEN) openBrowser(`http://127.0.0.1:${PORT}`);
  });
  return server;
}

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
