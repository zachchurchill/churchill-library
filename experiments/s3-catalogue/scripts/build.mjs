import { build } from 'esbuild';
import { mkdir, copyFile, readdir, rm, readFile, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
await rm('dist', { recursive: true, force: true });
await mkdir('dist/web', { recursive: true });
await mkdir('dist/api', { recursive: true });
await build({ entryPoints: ['src/lambda.ts'], outfile: 'dist/api/index.mjs', bundle: true, platform: 'node', target: 'node24', format: 'esm', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
await build({ entryPoints: ['web/main.ts'], outfile: 'dist/web/app.js', bundle: true, platform: 'browser', target: 'es2022', format: 'esm', minify: true });
for (const file of await readdir('web')) {
  if (/\.(html|css|svg|ico)$/.test(file)) await copyFile(`web/${file}`, `dist/web/${file}`);
}
execFileSync('zip', ['-q', '-j', 'dist/api.zip', 'dist/api/index.mjs']);
let html = await readFile('dist/web/index.html', 'utf8');
for (const name of ['app.js', 'styles.css']) {
  const hash = createHash('sha256').update(await readFile(`dist/web/${name}`)).digest('hex').slice(0, 16);
  const hashed = name.replace('.', `-${hash}.`);
  await rename(`dist/web/${name}`, `dist/web/${hashed}`);
  html = html.replace(`/${name}`, `/${hashed}`);
}
await writeFile('dist/web/index.html', html);
