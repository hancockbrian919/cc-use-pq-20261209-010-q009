import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openRegister } from '../operating/register.js';
import { findNotice, firstNotice as id } from '../operating/notices.js';
import { generatedDraft } from '../operating/capacity.js';
import { evaluate } from '../operating/dispatch.js';
import { debtOf, previewSettlement, compareStatements } from '../operating/settlement.js';
import { example } from '../tooling/sample.js';
import { meterView } from '../operating/views.js';

const notice = findNotice(id);

async function database(t) {
  const folder = await mkdtemp(join(tmpdir(), 'load-sqlite-'));
  const name = join(folder, 'ledger.sqlite3');
  t.after(async () => rm(folder, { recursive: true, force: true }));
  return name;
}

function draft(register, request = 'NEW-REQUEST', expected = 0) {
  const stations = generatedDraft(notice);
  const { stamp } = evaluate(notice, register.current(id), stations);
  return { request, stations, stamp, expected, note: '当值草案' };
}

function meter(register, params) {
  const file = register.current(id);
  const site = params.site ?? 'EAST';
  const allocation = file.dispatch.plan.stations.find(station => station.site === site);
  return {
    request: 'METER-' + site + '-' + params.revision, source: 'TEST-' + site,
    site, revision: params.revision, dispatch: file.dispatch.version, note: '重新确认计量数据',
    measured: file.dispatch.baselines[site].map((value, index) =>
      value - allocation.reduction[index] + (index ? 0 : 17)),
    ...params,
  };
}

test('两连接相同请求幂等，失败不消耗编号，重启保留状态', async t => {
  const path = await database(t);
  const fixed = () => new Date('2026-12-09T05:00:00.000Z');
  const left = openRegister(path, fixed);
  const right = openRegister(path);
  let first, input;
  try {
    input = draft(left);
    first = left.perform('draft', id, input);
    assert.equal(first.sequence, 1);
    assert.equal(first.value.version, 1);
    assert.equal(first.value.at, fixed().toISOString());
    const properties = Object.fromEntries(Object.entries(input).reverse());
    assert.deepEqual(right.perform('draft', id, properties), { ...first, repeated: true });
    assert.throws(() => right.perform('draft', id, { ...input, note: '写入另一条' }), { code: 'request-conflict' });
    assert.throws(() => right.perform('dispatch', id, { request: 'SEND-DRILL', expected: 0, note: '旧客户端' }), { code: 'stale' });
    assert.equal(left.current(id).dispatch, null);
    const sent = right.perform('dispatch', id, { request: 'SEND-DRILL', expected: 1, note: '已确认' });
    assert.equal(sent.sequence, 2);
    assert.equal(left.current(id).dispatch.version, 2);
    assert.deepEqual(left.stages(), { [id]: 'dispatched' });
  } finally {
    left.close();
    right.close();
  }
  const restarted = openRegister(path);
  try {
    assert.equal(restarted.current(id).sequence, 2);
    assert.deepEqual(restarted.perform('draft', id, input), { ...first, repeated: true });
    assert.equal(restarted.current('LX-018').sequence, 0);
  } finally {
    restarted.close();
  }
});

test('回执乱序与同版本冲突，计量归属不能跨站', () => {
  const register = openRegister(':memory:');
  try {
    example(register, { settled: false });
    const newest = meter(register, { revision: 3 });
    const arrived = register.perform('meter', id, newest);
    assert.equal(arrived.value.effect, 'effective');
    const late = meter(register, { revision: 2 });
    assert.equal(register.perform('meter', id, late).value.effect, 'historical');
    const rows = meterView(register.current(id)).stations;
    const station = rows.find(row => row.site === 'EAST');
    assert.deepEqual(station.history.map(row => row.revision), [3, 2, 1]);
    assert.equal(station.revision, 3);
    assert.equal(station.rows[0].missed, 17);
    const duplicate = register.perform('meter', id, { ...newest, request: 'METER-EXACT-RETRY' });
    assert.equal(duplicate.value.effect, 'duplicate');
    assert.throws(() => register.perform('meter', id, {
      ...newest, request: 'METER-CONFLICT', note: '同版不同内容',
    }), { code: 'meter-version' });
    assert.throws(() => register.perform('meter', id, meter(register, {
      site: 'WEST', revision: 2, source: 'TEST-EAST',
    })), { code: 'source' });
    assert.throws(() => register.perform('meter', id, {
      ...newest, request: 'METER-BAD-ONE', dispatch: 99,
    }), { code: 'dispatch-stale' });
    assert.equal(meterView(register.current(id)).stations[0].history.length, 3);
  } finally {
    register.close();
  }
});

test('账本拒绝不可识别结构，数据仍可读取其原始内容', async t => {
  const path = await database(t);
  const register = openRegister(path);
  example(register);
  register.close();
  const direct = new DatabaseSync(path);
  try {
    direct.exec('PRAGMA user_version=5');
  } finally {
    direct.close();
  }
  assert.throws(() => openRegister(path), /版本未识别/);
  const repair = new DatabaseSync(path);
  try {
    assert.equal(repair.prepare('SELECT count(*) AS count FROM case_file').get().count, 1);
    repair.exec('PRAGMA user_version=1');
  } finally {
    repair.close();
  }
  const restored = openRegister(path);
  try {
    assert.equal(restored.current(id).statements[0].number, 1);
    assert.deepEqual(debtOf(restored.current(id)), { changed: false, missing: [], number: 1 });
  } finally {
    restored.close();
  }
});

test('先结算后更正时保留旧款项，不允许凭老预览重开', () => {
  const register = openRegister(':memory:');
  try {
    example(register);
    const archived = register.current(id).statements[0];
    const initial = previewSettlement(register.current(id));
    assert.throws(() => register.perform('settle', id, {
      request: 'ORIGINAL', expected: initial.number, stamp: initial.stamp, note: '重复办理',
    }), { code: 'same-statement' });
    register.perform('meter', id, meter(register, { revision: 3 }));
    assert.equal(debtOf(register.current(id)).changed, true);
    assert.throws(() => register.perform('settle', id, {
      request: 'REVIEW-2', expected: initial.number, stamp: initial.stamp, note: '旧版依据',
    }), { code: 'settlement-stale' });
    const current = previewSettlement(register.current(id));
    const issued = register.perform('settle', id, {
      request: 'REVIEW-2', expected: current.number, stamp: current.stamp, note: '新实测核算',
    });
    assert.equal(issued.value.number, 2);
    assert.equal(issued.value.previous, 1);
    assert.deepEqual(register.current(id).statements[0], archived);
    const delta = compareStatements(register.current(id), 1, 2);
    const east = delta.stations.find(row => row.site === 'EAST');
    assert.equal(east.before.basis, 'M-1-EAST');
    assert.equal(east.after.basis, 'TEST-EAST');
    assert.equal(delta.netDifference, issued.value.net - archived.net);
    assert.equal(debtOf(register.current(id)).changed, false);
  } finally {
    register.close();
  }
});
