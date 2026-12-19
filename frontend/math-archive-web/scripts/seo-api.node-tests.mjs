import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

test('builds static pages without a catalog request or material artifacts', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const workspace = await mkdtemp(join(root, 'seo-test-'));
  try {
    const generator = join(workspace, 'scripts', 'generate-seo-pages.mjs');
    await mkdir(dirname(generator));
    await cp(new URL('./generate-seo-pages.mjs', import.meta.url), generator);
    await mkdir(join(workspace, 'dist'));
    await writeFile(join(workspace, 'dist', 'index.html'), '<head><title>MathArchive</title></head><div id="root"></div>');
    execFileSync(process.execPath, [generator], {
      cwd: workspace,
      env: { ...process.env, VITE_API_BASE_URL: 'http://127.0.0.1:1' }
    });
    assert.match(await readFile(join(workspace, 'dist', 'materials.html'), 'utf8'), /Навчальні матеріали/);
    await assert.rejects(readFile(join(workspace, 'dist', 'materials')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(workspace, 'dist', 'sitemap.xml')), { code: 'ENOENT' });
    const vercel = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'));
    assert.match(vercel.rewrites.find(rule => rule.source === '/sitemap.xml').destination, /\/api\/documents\/sitemap$/);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
