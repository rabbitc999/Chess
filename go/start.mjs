#!/usr/bin/env node
// 围棋独立一键启动：构建前端 -> 启动 Rust 后端 -> 静态服务器 -> 打开浏览器
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.GO_PORT || 8082);
const BACKEND_PORT = 18083;
const NO_RUST = process.argv.includes('--no-rust');
const NO_OPEN = process.argv.includes('--no-open');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};
const log = (...a) => console.log('[围棋]', ...a);

function run(cmd, args) {
  return spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;
}
const delay = ms => new Promise(r => setTimeout(r, ms));
async function healthOk(url) {
  try { return (await fetch(url, { signal: AbortSignal.timeout(600) })).ok; } catch { return false; }
}

async function ensureFrontend() {
  try { await stat(path.join(ROOT, 'dist', 'app.js')); log('前端产物已就绪'); return true; }
  catch { log('正在构建前端 ...'); return run('npm', ['run', 'build']); }
}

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
  const child = spawn(exe, ['serve', '--port', String(BACKEND_PORT), '--weights',
    path.join(ROOT, 'models', 'rl-weights.json')], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', d => process.stdout.write(`[后端] ${d}`));
  child.stderr.on('data', d => process.stderr.write(`[后端] ${d}`));
  for (let i = 0; i < 30; i++) {
    if (await healthOk(`http://127.0.0.1:${BACKEND_PORT}/health`)) { log('Rust 后端已就绪'); return child; }
    await delay(200);
  }
  return child;
}

function startStaticServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const file = path.resolve(ROOT, rel);
      if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403); res.end('Forbidden'); return; }
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    } catch { res.writeHead(404); res.end('404 Not Found'); }
  });
  server.on('error', e => { log(e.code === 'EADDRINUSE' ? `端口 ${PORT} 已被占用` : e.message); process.exit(1); });
  server.listen(PORT, () => {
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
