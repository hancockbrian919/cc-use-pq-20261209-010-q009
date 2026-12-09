import { rollup } from 'rollup';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { brotliCompressSync } from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));

async function bundleEntry(input, scratch, mode, chunkPrefix) {
  const graph = await rollup({ input });
  try {
    const { output } = await graph.write({
      dir: join(scratch, 'chunks'),
      format: 'es',
      inlineDynamicImports: mode === 'inline' || chunkPrefix === 'screen',
      chunkFileNames: '[name]-[hash].js',
      entryFileNames: chunkPrefix === 'screen' ? 'screen-[hash].js' : '[name]-[hash].js',
    });
    return output.filter(entry => entry.type === 'chunk');
  } finally {
    await graph.close();
  }
}

export async function assemble(mode = 'split', destination = join(root, 'dist')) {
  if (!['split', 'inline'].includes(mode)) throw new Error('构建仅支持 split 或 inline');
  const out = resolve(destination);
  await mkdir(dirname(out), { recursive: true });
  const scratch = await mkdtemp(join(dirname(out), '.response-assets-'));
  try {
    const shellChunks = await bundleEntry(join(root, 'workbench/shell.js'), scratch, mode, 'shell');
    const chunks = shellChunks.map(entry => ({
      id: entry.name,
      route: '/chunks/' + entry.fileName,
      entry: entry.isEntry,
      liveBytes: Buffer.byteLength(entry.code),
      compressedBytes: brotliCompressSync(entry.code).length,
      loads: entry.dynamicImports,
    }));
    const template = await readFile(join(root, 'workbench/index.html'), 'utf8');
    await writeFile(join(scratch, 'index.html'), template.replace('/APP_ENTRY', chunks.find(chunk => chunk.entry).route));
    await copyFile(join(root, 'workbench/desk.css'), join(scratch, 'desk.css'));

    // 值班投屏是独立入口：不进入日常工作台的入口图，保证窄屏冷开脚本体积不被投屏代码拖累。
    const screenChunks = await bundleEntry(join(root, 'workbench/screen.js'), scratch, mode, 'screen');
    const screenEntry = screenChunks.find(entry => entry.isEntry);
    const screenTemplate = await readFile(join(root, 'workbench/screen.html'), 'utf8');
    await writeFile(join(scratch, 'screen.html'),
      screenTemplate.replace('/SCREEN_ENTRY', '/chunks/' + screenEntry.fileName));
    await copyFile(join(root, 'workbench/screen.css'), join(scratch, 'screen.css'));

    const manifest = { mode, chunks };
    await writeFile(join(scratch, 'footprint.json'), JSON.stringify(manifest) + '\n');
    await rm(out, { recursive: true, force: true });
    await rename(scratch, out);
    return manifest;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2] ?? 'split';
  const destination = process.argv[3] ?? join(root, mode === 'inline' ? 'reports/inline' : 'dist');
  console.log(JSON.stringify(await assemble(mode, destination), null, 2));
}
