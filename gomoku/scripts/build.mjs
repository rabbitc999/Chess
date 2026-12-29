import { build, context } from 'esbuild';
import { mkdirSync } from 'node:fs';

// --watch 参数决定是否进入监听模式；每次构建都确保 dist 目录存在
const watch = process.argv.includes('--watch');
mkdirSync('dist', { recursive: true });

// esbuild 打包配置：把 TS 入口打成浏览器可直接加载的 IIFE 单文件（朴素启发式，无权重文件）
const options = {
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  outfile: 'dist/app.js',
  charset: 'utf8',
  logLevel: 'info',
};

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[build] watching...');
} else {
  await build(options);
  console.log('[build] done -> dist/app.js');
}
