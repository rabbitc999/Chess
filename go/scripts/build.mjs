import { build, context } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

/** 传 --watch 时进入监听模式，改动源码后自动重新打包 */
const watch = process.argv.includes('--watch');
mkdirSync('dist', { recursive: true });

/** esbuild 打包配置：把 TS 入口打成浏览器可直接加载的 IIFE */
const options = {
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  outfile: 'dist/app.js',
  charset: 'utf8',
  logLevel: 'info',
};

// 训练好的权重是运行时资源，需随前端产物一起复制；缺失时前端用内置默认权重
try {
  copyFileSync('models/rl-weights.json', 'dist/rl-weights.json');
} catch {
  console.warn('[build] 未找到 models/rl-weights.json，使用内置默认权重');
}

// 监听模式保持进程存活；一次性构建则直接打出 dist/app.js
if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[build] watching...');
} else {
  await build(options);
  console.log('[build] done -> dist/app.js');
}
