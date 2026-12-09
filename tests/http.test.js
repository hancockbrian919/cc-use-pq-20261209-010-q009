import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from '../serve.js';
import { generatedDraft } from '../operating/capacity.js';
import { findNotice, firstNotice as id } from '../operating/notices.js';

const notice = findNotice(id);

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'response-http-'));
  const assets = join(dir, 'public');
  await mkdir(assets);
  await mkdir(join(assets, 'chunks'));
  const running = await launch({ assets, file: join(dir, 'test.sqlite3') });
  t.after(async () => {
    await running.stop();
    await rm(dir, { recursive: true, force: true });
  });

  async function request(route, query, settings) {
    const params = new URLSearchParams(query);
    const response = await fetch(running.url + '/api/' + route + '?' + params, settings);
    return { code: response.status, data: await response.json(), cache: response.headers.get('cache-control') };
  }

  return {
    assets, url: running.url,
    get: (route, query) => request(route, { id, ...query }),
    post: (route, data, query) => request(route, { id, ...query }, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }),
  };
}

test('两个经办同看初版，真实请求只签发一笔且隔离其他邀约', async t => {
  const api = await setup(t);
  const query = await api.get('notices', { limit: 2, status: 'open' });
  assert.equal(query.data.total, 144);
  assert.equal(query.data.rows.length, 2);
  assert.equal(query.cache, 'no-store');
  const stations = generatedDraft(notice);
  const prepared = await api.post('evaluate', { stations });
  assert.deepEqual(prepared.data.plan.stations, stations.slice().sort((a,b) => a.site.localeCompare(b.site)));
  const { stamp, version } = prepared.data;
  const first = await api.post('draft', { stations, stamp, expected: version, request: 'NEW-DRAFT', note: '准备合成材料' });
  assert.equal(first.code, 201);
  const concurrent = await Promise.all(['SEND-A','SEND-B'].map(request =>
    api.post('dispatch', { expected: 1, request, note: '值班确认' })));
  assert.deepEqual(concurrent.map(row => row.code).sort(), [201, 409]);
  assert.equal(concurrent.find(row => row.code === 409).data.code, 'stale');
  const actual = concurrent.find(row => row.code === 201).data.value;
  assert.equal(actual.version, 2);
  assert.equal((await api.get('notices', { status: 'dispatched' })).data.total, 1);
  assert.equal((await api.get('case', { id: 'LX-018' })).data.progress.sequence, 0);
  const meter = await api.get('meters');
  assert.equal(meter.data.dispatch, actual.version);
  assert.deepEqual(meter.data.stations.map(row => row.revision), [null, null, null]);
  assert.equal((await api.get('settlement')).data.missing.length, 3);
  const noStatement = await api.get('statement', { number: 1 });
  assert.equal(noStatement.code, 404);
});

test('无回执、实测变化和正式更新沿同一业务链改变浏览器数据', async t => {
  const api = await setup(t);
  const stations = generatedDraft(notice);
  const { data: preview } = await api.post('evaluate', { stations });
  await api.post('draft', { stations, stamp: preview.stamp, expected: 0, request: 'DRAFT-INIT', note: '用于演练' });
  const { data: sent } = await api.post('dispatch', { expected: 1, request: 'SEND-INIT', note: '确认合成调度' });
  const { data: missing } = await api.get('settlement');
  assert.equal(missing.missing.length, 3);
  for (const { site, reduction } of stations) {
    const accepted = await api.post('meter', {
      request: 'REPORT-' + site, site, revision: 1, dispatch: 2, source: 'SOURCE-' + site,
      measured: sent.value.baselines[site].map((value, index) => value - reduction[index]),
      note: '来自本站实测',
    });
    assert.equal(accepted.code, 201);
  }
  const { data: ready } = await api.get('settlement');
  assert.equal(ready.penalty, 0);
  assert.ok(ready.net > 0);
  assert.deepEqual(ready.missing, []);
  assert.notEqual(ready.stamp, missing.stamp);
  const { data: done } = await api.post('settle', {
    stamp: ready.stamp, expected: 0, request: 'CONFIRM-1', note: '复核完成',
  });
  const original = await api.get('statement', { number: 1 });
  assert.deepEqual(original.data, done.value);
  const timeline = await api.get('timeline');
  assert.equal(timeline.data.stage, 'settled');
  assert.deepEqual(timeline.data.reports.map(report => report.source), ['SOURCE-EAST','SOURCE-ROLL','SOURCE-WEST']);
});

test('畸形输入和静态入口有可辨结果', async t => {
  const { url, get, assets } = await setup(t);
  const client = async (body, headers) => {
    const response = await fetch(url + '/api/evaluate', { method: 'POST', headers, body });
    return { status: response.status, action: (await response.json()).code };
  };
  const json = { 'Content-Type': 'application/json' };
  assert.deepEqual(await client('data', {}), { status: 415, action: 'media' });
  assert.deepEqual(await client('{', json), { status: 400, action: 'json' });
  assert.deepEqual(await client('[]', json), { status: 400, action: 'json' });
  assert.deepEqual(await client(' '.repeat(100000), json), { status: 413, action: 'payload' });
  assert.equal((await get('notices', { limit: '1e1' })).data.code, 'query');
  assert.equal((await get('case', { id: 'UNKNOWN' })).data.code, 'notice');
  assert.equal((await get('unavailable')).data.code, 'route');
  const name = 'shell-abc.js';
  await writeFile(join(assets, 'index.html'), '<main>负荷响应</main>');
  await writeFile(join(assets, 'chunks', name), 'export default 1');
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.match(await page.text(), /负荷响应/);
  const chunk = await fetch(url + '/chunks/' + name, { method: 'HEAD' });
  assert.equal(chunk.status, 200);
  assert.match(chunk.headers.get('cache-control'), /immutable/);
  assert.equal(Number(chunk.headers.get('content-length')), 16);
  assert.equal(await chunk.text(), '');
  assert.equal((await fetch(url + '/chunks/missing.js')).status, 404);
});
