import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRegister } from '../operating/register.js';
import { riskBoard, setUrgeDeadline, setUrgePause, clearUrgePause } from '../operating/duty.js';
import { meterView } from '../operating/views.js';
import { seedRisk } from '../tooling/sample.js';
import { assemble } from '../tooling/assemble.js';
import { launch } from '../serve.js';

const T0 = '2026-12-09T10:00:00.000Z';

test('风险板只收已发出且缺当前有效回执的邀约，截止越近越优先', () => {
  const register = openRegister(':memory:');
  try {
    seedRisk(register, { id: 'LX-017', missing: ['WEST'] });
    seedRisk(register, { id: 'LX-018', missing: ['EAST'] });
    register.upsertDeadline('LX-018', { deadline: '2026-12-09T12:00:00.000Z', note: '班长急件', updatedAt: T0 });
    register.upsertDeadline('LX-017', { deadline: '2026-12-09T18:00:00.000Z', note: '常规催报', updatedAt: T0 });
    const board = riskBoard(register, new Date(T0));
    assert.deepEqual(board.rows.map(row => row.id), ['LX-018', 'LX-017']);
    assert.equal(board.rows[0].rank, 1);
    assert.equal(board.rows[0].dueSource, 'leader');
    assert.deepEqual(board.rows[0].missing.map(item => item.site), ['EAST']);
    assert.equal(board.summary.total, 2);
    assert.equal(board.summary.urgable, 2);
    // 没有约定截止的在险邀约按窗口结束时刻参与排序。
    seedRisk(register, { id: 'LX-019', missing: ['ROLL'] });
    const later = riskBoard(register, new Date(T0));
    assert.equal(later.rows.at(-1).id, 'LX-019');
    assert.equal(later.rows.at(-1).dueSource, 'window');
  } finally {
    register.close();
  }
});

test('站点交接暂停期间仍显示实际缺件，到期未补自动恢复催报排序', () => {
  const register = openRegister(':memory:');
  try {
    seedRisk(register, { id: 'LX-017', missing: ['WEST'] });
    seedRisk(register, { id: 'LX-018', missing: ['EAST'] });
    register.upsertDeadline('LX-018', { deadline: '2026-12-09T12:00:00.000Z', note: '急', updatedAt: T0 });
    register.upsertPause('LX-017', 'WEST', {
      until: '2026-12-09T11:00:00.000Z', reason: '交接单已签字', updatedAt: T0,
    });
    const during = riskBoard(register, new Date('2026-12-09T10:30:00.000Z'));
    assert.deepEqual(during.rows.map(row => row.id), ['LX-018', 'LX-017']);
    const pinned = during.rows[1];
    assert.equal(pinned.allPaused, true);
    assert.equal(pinned.urgableCount, 0);
    assert.equal(pinned.pausedCount, 1);
    assert.deepEqual(pinned.missing.map(item => item.site), ['WEST']);
    assert.equal(pinned.missing[0].pause.active, true);
    assert.match(pinned.missing[0].pause.reason, /交接/);
    assert.equal(during.summary.paused, 1);

    const after = riskBoard(register, new Date('2026-12-09T11:30:00.000Z'));
    const resumed = after.rows.find(row => row.id === 'LX-017');
    assert.equal(resumed.missing[0].pause.active, false);
    assert.equal(resumed.urgableCount, 1);
    // 截止 12:00 的 LX-018 仍比 LX-017（默认窗口时刻更远）优先。
    assert.deepEqual(after.rows.map(row => row.id), ['LX-018', 'LX-017']);
  } finally {
    register.close();
  }
});

test('催报截止与站点暂停的写入校验和持久化', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'load-duty-'));
  t.after(async () => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'duty.sqlite3');
  const register = openRegister(file, () => new Date(T0));
  try {
    seedRisk(register, { id: 'LX-017', missing: ['WEST'] });
    const at = '2026-12-09T10:00:00.000Z';
    const deadline = setUrgeDeadline(register, 'LX-017', { deadline: '2026-12-09T12:30:00Z', note: '班长盯办' }, at);
    assert.equal(deadline.deadline.at, '2026-12-09T12:30:00.000Z');
    const pause = setUrgePause(register, 'LX-017', {
      site: 'WEST', until: '2026-12-09T19:20:00+08:00', reason: '西岸交接说明',
    }, at);
    assert.equal(pause.pause.until, '2026-12-09T11:20:00.000Z');
    assert.throws(() => setUrgeDeadline(register, 'LX-017', { deadline: '2026-12-09T09:00:00Z' }, at),
      { code: 'deadline-time' });
    assert.throws(() => setUrgePause(register, 'LX-017', { site: 'EAST', until: '2026-12-09T11:00:00Z', reason: 'x' }, at),
      { code: 'pause-not-missing' });
    assert.throws(() => setUrgePause(register, 'LX-017', { site: 'WEST', until: '2026-12-09T09:00:00Z', reason: 'x' }, at),
      { code: 'pause-time' });
    assert.throws(() => setUrgePause(register, 'LX-017', { site: 'WEST', until: 'not-a-time', reason: 'x' }, at),
      { code: 'time' });
    assert.equal(clearUrgePause(register, 'LX-017', { site: 'WEST' }).removed, true);
    assert.equal(clearUrgePause(register, 'LX-017', { site: 'WEST' }).removed, false);
  } finally {
    register.close();
  }
  const reopened = openRegister(file);
  try {
    const settings = reopened.dutySettings();
    assert.equal(settings.deadlines['LX-017'].at, '2026-12-09T12:30:00.000Z');
    assert.equal(Object.keys(settings.pauses).length, 0);
  } finally {
    reopened.close();
  }
});

test('确实补齐才离开风险；迟到旧历史凭据只归档、不消风险', () => {
  const register = openRegister(':memory:');
  try {
    seedRisk(register, { id: 'LX-020', missing: ['ROLL'] });
    assert.ok(riskBoard(register).rows.some(row => row.id === 'LX-020'));
    const file = register.current('LX-020');
    const allocation = file.dispatch.plan.stations.find(station => station.site === 'ROLL');
    const measured = file.dispatch.baselines.ROLL.map((baseline, index) => baseline - allocation.reduction[index]);
    const current = register.perform('meter', 'LX-020', {
      request: 'CUR-ROLL-3', site: 'ROLL', revision: 3, source: 'CUR-ROLL-3',
      measured, dispatch: file.dispatch.version, note: '当前正式回执',
    });
    assert.equal(current.value.effect, 'effective');
    assert.ok(!riskBoard(register).rows.some(row => row.id === 'LX-020'), '最高有效版本补齐后必须离开轮播');
    const old = register.perform('meter', 'LX-020', {
      request: 'OLD-ROLL-1', site: 'ROLL', revision: 1, source: 'OLD-ROLL-1',
      measured, dispatch: file.dispatch.version, note: '补来的旧历史凭据',
    });
    assert.equal(old.value.effect, 'historical');
    assert.ok(!riskBoard(register).rows.some(row => row.id === 'LX-020'), '旧凭据不得改变已生效的补齐状态');
    const station = meterView(register.current('LX-020')).stations.find(row => row.site === 'ROLL');
    assert.equal(station.revision, 3);
    assert.deepEqual(station.history.map(row => row.revision), [3, 1]);
    assert.throws(() => setUrgeDeadline(register, 'LX-020', { deadline: '2026-12-09T20:00:00Z' }, new Date(T0).toISOString()),
      { code: 'risk-cleared' });
  } finally {
    register.close();
  }
});

async function httpSetup(t, seed = true) {
  const dir = await mkdtemp(join(tmpdir(), 'load-duty-http-'));
  t.after(async () => {
    await running.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const assets = join(dir, 'public');
  const file = join(dir, 'ledger.sqlite3');
  if (seed) {
    const register = openRegister(file);
    try {
      seedRisk(register, { id: 'LX-017', missing: ['WEST'] });
      seedRisk(register, { id: 'LX-018', missing: ['EAST'] });
      register.upsertDeadline('LX-018', { deadline: '2026-12-09T18:00:00.000Z', note: 'HTTP 急件', updatedAt: T0 });
    } finally {
      register.close();
    }
    await assemble('split', assets);
  }
  const running = await launch({ assets, file });
  return { dir, assets, url: running.url, running };
}

test('HTTP 值班板与催报设置接入同一真实账本，并发布投屏页面', async t => {
  const { url, assets } = await httpSetup(t);
  const board = await (await fetch(url + '/api/board')).json();
  assert.deepEqual(board.rows.map(row => row.id), ['LX-018', 'LX-017']);
  assert.equal(board.rows[1].missing[0].site, 'WEST');

  const deadlineResponse = await fetch(url + '/api/deadline?id=LX-017', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deadline: '2026-12-10T12:00:00.000Z', note: '屏幕约定' }),
  });
  assert.equal(deadlineResponse.status, 200);
  const paused = await fetch(url + '/api/pause?id=LX-017', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ site: 'WEST', until: '2026-12-10T13:00:00.000Z', reason: '交接说明可查' }),
  });
  assert.equal(paused.status, 200);
  const updated = await (await fetch(url + '/api/board')).json();
  const lx17 = updated.rows.find(row => row.id === 'LX-017');
  assert.equal(lx17.deadline.note, '屏幕约定');
  assert.equal(lx17.missing[0].pause.active, true);
  assert.equal(lx17.allPaused, true);

  const bad = await fetch(url + '/api/pause?id=LX-017', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ site: 'EAST', until: '2026-12-10T13:00:00Z', reason: 'x' }),
  });
  assert.equal(bad.status, 409);
  assert.equal((await bad.json()).code, 'pause-not-missing');
  const cleared = await fetch(url + '/api/pause-clear?id=LX-017', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ site: 'WEST' }),
  });
  assert.equal(cleared.status, 200);

  const page = await fetch(url + '/screen.html');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /值班屏/);
  const screenRoute = html.match(/\/chunks\/screen-[a-z0-9]+\.js/)[0];
  const chunk = await fetch(url + screenRoute);
  assert.equal(chunk.status, 200);
  assert.match(chunk.headers.get('content-type'), /javascript/);
  const css = await fetch(url + '/screen.css');
  assert.equal(css.status, 200);
  const alias = await fetch(url + '/duty.html');
  assert.equal(alias.status, 200);
  assert.match(await alias.text(), /SCREEN_ENTRY|screen-/);
  const desk = await fetch(url + '/');
  assert.match(await desk.text(), /\/screen\.html/);
  assert.ok(assets);
});
