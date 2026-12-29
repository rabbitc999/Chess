#!/usr/bin/env node
// 统一一键启动：构建两个前端 -> 启动两个 Rust 后端 -> 静态服务器托管入口页 -> 打开浏览器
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
const NO_RUST = process.argv.includes('--no-rust');
const NO_OPEN = process.argv.includes('--no-open');

const GAMES = [
  { key: 'chess', label: '中国象棋', port: 18081, bin: 'xiangqi' },
  { key: 'gomoku', label: '五子棋', port: 18082, bin: 'gomoku' },
  { key: 'go', label: '围棋', port: 18083, bin: 'igo' },
];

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

const log = (...a) => console.log('[棋类]', ...a);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...opts,
  });
  return r.status === 0;
}

async function ensureFrontend(game) {
  const out = path.join(ROOT, game.key, 'dist', 'app.js');
  try {
    await stat(out);
    log(`${game.label}前端产物已就绪`);
    return true;
  } catch {
    log(`未找到 ${game.label}前端产物，正在构建 ...`);
    return run('npm', ['--prefix', game.key, 'run', 'build']);
  }
}

async function ensureBackendBinary(game) {
  const exe = path.join(ROOT, game.key, 'rust', 'target', 'release',
    process.platform === 'win32' ? `${game.bin}.exe` : game.bin);
  try {
    await stat(exe);
    return exe;
  } catch {
    log(`未找到 ${game.label}Rust 后端二进制，正在编译 ...`);
    const ok = run('cargo', ['build', '--release', '--manifest-path',
      path.join(ROOT, game.key, 'rust', 'Cargo.toml')]);
    if (!ok) {
      log(`${game.label}后端编译失败，该游戏将使用浏览器内置引擎`);
      return null;
    }
    return exe;
  }
}

async function healthOk(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(600) });
    return res.ok;
  } catch { return false; }
}
const delay = ms => new Promise(r => setTimeout(r, ms));

async function startBackend(game) {
  if (NO_RUST) return null;
  const exe = await ensureBackendBinary(game);
  if (!exe) return null;
  const args = ['serve', '--port', String(game.port)];
  const child = spawn(exe, args, {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', d => process.stdout.write(`[${game.label}后端] ${d}`));
  child.stderr.on('data', d => process.stderr.write(`[${game.label}后端] ${d}`));
  child.on('exit', code => log(`${game.label}后端已退出 (code=${code})`));
  for (let i = 0; i < 30; i++) {
    if (await healthOk(`http://127.0.0.1:${game.port}/health`)) {
      log(`${game.label}后端已就绪: http://127.0.0.1:${game.port}/health`);
      return child;
    }
    await delay(200);
  }
  log(`${game.label}后端启动超时，将使用浏览器内置引擎`);
  return child;
}

function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const file = path.resolve(ROOT, rel);
      if (!file.startsWith(ROOT + path.sep) && file !== ROOT) {
        res.writeHead(403); res.end('Forbidden'); return;
      }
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
      if (!res.ok || !html.includes('<title>中国象棋 / 五子棋 / 围棋</title>')) {
        log(`端口 ${PORT} 已被其他服务占用，请设置 CHESS_PORT 换一个端口`);
        process.exit(1);
      }
    } catch (e) {
      log(`无法验证本地页面（${e.message}），请设置 CHESS_PORT 换一个端口`);
      process.exit(1);
    }
    log(`页面已就绪：http://127.0.0.1:${PORT}`);
    log('按 Ctrl+C 停止（会同时关闭三个后端）');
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

const backends = [];
let server = null;
function shutdown() {
  log('正在停止...');
  for (const child of backends) if (child && !child.killed) child.kill();
  if (server) server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

log('=== 棋类对战 一键启动（中国象棋 + 五子棋 + 围棋）===');
for (const game of GAMES) if (!(await ensureFrontend(game))) log(`${game.label}前端构建失败，请检查依赖`);
if (NO_RUST) log('已指定 --no-rust，跳过后端（使用浏览器内置引擎）');
for (const game of GAMES) backends.push(await startBackend(game));
server = startStaticServer();
