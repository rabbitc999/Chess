import { build, context } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';

const watch = process.argv.includes('--watch');
mkdirSync('dist', { recursive: true });

const options = {
  entryPoints: ['src/main.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  outfile: 'dist/app.js',
  charset: 'utf8',
  logLevel: 'info',
};

try {
  copyFileSync('models/rl-weights.json', 'dist/rl-weights.json');
} catch {
  console.warn('[build] 未找到 models/rl-weights.json，使用内置默认权重');
}

if (watch) {
  const ctx = await context(options);
  await ctx.watch();
  console.log('[build] watching...');
} else {
  await build(options);
  console.log('[build] done -> dist/app.js');
}
