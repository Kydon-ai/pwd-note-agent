import { build } from 'esbuild';

await build({
  entryPoints: ['renderer/app.tsx'],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome124'],
  outfile: 'renderer/app.js',
  jsx: 'automatic',
  legalComments: 'none',
  sourcemap: false,
  minify: false,
});
