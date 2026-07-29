import { build } from 'esbuild';
import path from 'node:path';

const projectRoot = process.cwd();

await build({
  absWorkingDir: projectRoot,
  entryPoints: [path.join(projectRoot, 'renderer', 'app.tsx')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome124'],
  outfile: path.join(projectRoot, 'renderer', 'app.js'),
  jsx: 'automatic',
  legalComments: 'none',
  sourcemap: false,
  minify: false,
});
