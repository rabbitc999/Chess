import { build, context } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

// --watch 参数决定是否进入监听模式；每次构建都确保 dist 目录存在
const watch = process.argv.includes('--watch');
mkdirSync('dist', { recursive: true });

// esbuild 打包配置：把 TS 入口打成浏览器可直接加载的 IIFE 单文件
const options = {
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  outfile: 'dist/app.js',
  charset: 'utf8',
  logLevel: 'info',
};

// 把权重文件复制到 dist 供前端 import；缺失时前端回退到内置默认权重
try {
  copyFileSync('models/rl-weights.json', 'dist/rl-weights.json');
} catch {
  console.warn('[build] 未找到 models/rl-weights.json，使用内置默认权重');
}

// 监听模式复用 esbuild context 以便增量重建；普通模式一次性构建
if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[build] watching...');
} else {
  await build(options);
  console.log('[build] done -> dist/app.js');
}
