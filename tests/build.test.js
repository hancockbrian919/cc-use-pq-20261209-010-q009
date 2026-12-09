import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assemble } from '../tooling/assemble.js';

test('拆包与整包都生成可加载入口，指纹目录与输出吻合', async t => {
  const root = await mkdtemp(join(tmpdir(), 'drill-assemble-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'production');
  const split = await assemble('split', path);
  assert.equal(split.chunks.length, 5);
  assert.equal(split.chunks.filter(chunk => chunk.entry).length, 1);
  const entry = split.chunks.find(chunk => chunk.entry);
  assert.equal(entry.loads.length, 4);
  for (const chunk of split.chunks) {
    const bytes = await readFile(join(path, chunk.route));
    assert.equal(bytes.length, chunk.liveBytes);
    assert.ok(chunk.compressedBytes < chunk.liveBytes);
    if (!chunk.entry) assert.ok(entry.loads.includes(chunk.route.split('/').at(-1)));
  }
  const doc = await readFile(join(path, 'index.html'), 'utf8');
  assert.ok(doc.includes(entry.route));
  assert.deepEqual(JSON.parse(await readFile(join(path, 'footprint.json'), 'utf8')), split);
  const inline = await assemble('inline', path);
  assert.equal(inline.chunks.length, 1);
  assert.equal(inline.chunks[0].loads.length, 0);
  assert.ok(inline.chunks[0].liveBytes > entry.liveBytes);
  assert.notEqual(entry.route, inline.chunks[0].route);
  await assert.rejects(readFile(join(path, entry.route)), { code: 'ENOENT' });
  await assert.rejects(assemble('incorrect', path), /构建仅支持/);
});
