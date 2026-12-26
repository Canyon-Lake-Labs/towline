import { build } from 'esbuild';
await build({ entryPoints: ['src/ui/app.mjs'], bundle: true, format: 'iife', target: 'chrome140', outfile: 'src/ui/app.js', legalComments: 'eof', charset: 'utf8' });
