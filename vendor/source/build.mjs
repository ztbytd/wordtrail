import { build } from 'esbuild';
import { statSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceRoot = fileURLToPath(new URL('.', import.meta.url));
const outputRoot = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const notices = ['vue','vant'].map(name => name+'\n'+readFileSync(path.join(path.dirname(require.resolve(name+'/package.json')), 'LICENSE'),'utf8')).join('\n\n');
await build({
  absWorkingDir: sourceRoot,
  entryPoints: ['components.mjs'],
  bundle: true,
  outfile: path.join(outputRoot, 'wt-components.js'),
  format: 'iife',
  globalName: 'WTUi',
  target: 'es2020',
  platform: 'browser',
  minify: true,
  treeShaking: true,
  legalComments: 'inline',
  banner: { js: '/*!\n'+notices.replaceAll('*/','* /')+'\n*/' },
  define: {
    'process.env.NODE_ENV': '"production"',
    __VUE_OPTIONS_API__: 'false',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false'
  },
  footer: { js: 'window.WTUi=WTUi;' }
});
const sizes = ['wt-components.js','wt-components.css'].map(name => ({path:path.join(outputRoot,name), bytes:statSync(path.join(outputRoot,name)).size}));
console.log(JSON.stringify({versions:{vue:'3.5.46',vant:'4.10.2',esbuild:'0.28.2'},sizes}));
for (const { path } of sizes) {
  const text = readFileSync(path,'utf8');
  if (/<\/script/i.test(text)) console.log('CAUTION closing script sequence in '+path);
}
