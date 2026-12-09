import test from 'node:test';
import assert from 'node:assert/strict';
import { schedule, timetable, generatedDraft } from '../operating/capacity.js';
import { directory, findNotice, detail, firstNotice, plantOf, timeLabel } from '../operating/notices.js';
import { freshCase, evaluate, saveDraft, activate } from '../operating/dispatch.js';

const notice = findNotice(firstNotice);
const at = '2026-12-09T12:00:00.000Z';

test('目录按实际合成资料分页，条件与序号共同约束结果', () => {
  const first = directory({ limit: 12 }, {});
  const next = directory({ limit: 12, offset: 12 }, {});
  assert.equal(first.total, 144);
  assert.equal(first.rows.length, 12);
  assert.equal(first.limit, 12);
  assert.equal(next.offset, 12);
  assert.notEqual(first.rows[0].id, next.rows[0].id);
  assert.ok(first.rows.every(row => !next.rows.some(nextRow => nextRow.id === row.id)));
  assert.ok(first.rows.every((row, index, rows) => index === 0 || rows[index - 1].day >= row.day));
  assert.deepEqual(directory({ query: ' lx-017 ' }, {}).rows.map(row => row.id), [firstNotice]);
  assert.equal(directory({ query: '近江' }, {}).total, 48);
  assert.equal(directory({ status: 'draft' }, { [firstNotice]: 'draft' }).total, 1);
  assert.equal(directory({ status: 'open' }, { [firstNotice]: 'draft' }).total, 143);
  assert.equal(directory({ offset: 143, limit: 36 }, {}).rows.length, 1);
  assert.equal(directory({ offset: 144 }, {}).rows.length, 0);
  assert.throws(() => directory({ offset: -1 }, {}), { code: 'number' });
  assert.throws(() => directory({ limit: 37 }, {}), { code: 'number' });
  assert.throws(() => directory({ status: 'misleading' }, {}), { code: 'status' });
  assert.throws(() => directory({ query: '甲'.repeat(61) }, {}), { code: 'query' });
  assert.throws(() => findNotice('LX-200'), { code: 'notice', status: 404 });
  assert.equal(detail(firstNotice).plants.ROLL.title, '南区轧制站');
  assert.equal(timeLabel(0), '00:00');
  assert.equal(timeLabel(71), '17:45');
  assert.equal(timeLabel(96), '24:00');
  assert.throws(() => timeLabel(97), { code: 'number' });
});

test('申报限制分别来自站点保底、额度和变动速度', () => {
  const basis = timetable(notice);
  assert.equal(basis.length, 3);
  for (const { site, rows, ramp } of basis) {
    const plant = plantOf(site);
    assert.equal(ramp, plant.ramp);
    assert.equal(rows.length, notice.end - notice.start);
    for (const row of rows) {
      assert.equal(row.baseline, notice.byStation[site][row.slot]);
      assert.equal(row.available, Math.min(row.baseline - plant.floor, plant.quota));
    }
  }
  const plant = plantOf('WEST');
  const width = notice.end - notice.start;
  const rampWrongAtStart = Array(width).fill(plant.ramp + 1);
  assert.throws(() => schedule(notice, [{ site: 'WEST', reduction: rampWrongAtStart }]), { code: 'ramp' });
  const rampWrongAtEnd = [0, ...Array(width - 2).fill(plant.ramp), plant.ramp + 1];
  assert.throws(() => schedule(notice, [{ site: 'WEST', reduction: rampWrongAtEnd }]), { code: 'ramp' });
  const quota = Array(width).fill(plant.quota + 1);
  assert.throws(() => schedule(notice, [{ site: 'WEST', reduction: quota }]), { code: 'number' });
  assert.throws(() => schedule(notice, [{ site: 'WEST', reduction: Array(width).fill(0) }]), { code: 'empty' });
  assert.throws(() => schedule(notice, [{ site: 'WEST', reduction: [10] }]), { code: 'length' });
  const sparse = Array(width);
  assert.throws(() => schedule(notice, [{ site: 'WEST', reduction: sparse }]), { code: 'number' });
});

test('满足总量也可能不够，缺口逐时保留，错误计划拒绝', () => {
  const values = generatedDraft(notice);
  const run = schedule(notice, values);
  assert.equal(run.feasible, true);
  const small = structuredClone(values);
  small[0].reduction[1] = 0;
  const checked = schedule(notice, small);
  assert.equal(checked.feasible, false);
  assert.equal(checked.slots[1].shortfall, 60);
  assert.equal(checked.slots[2].shortfall, 0);
  assert.equal(checked.slots[1].rate, notice.rates[notice.start + 1]);
  assert.equal(checked.slots.at(-1).slot, notice.end - 1);
  assert.deepEqual(run, schedule(notice, values.slice().reverse()));
  assert.throws(() => schedule(notice, []), { code: 'roster' });
  assert.throws(() => schedule(notice, [values[0], values[0]]), { code: 'duplicate' });
  assert.throws(() => schedule(notice, [{ site: 'OTHER', reduction: [1] }]), { code: 'missing' });
  assert.throws(() => schedule(notice, [{ site: 'ROLL', reduction: small[0].reduction.map((x, i) => i ? x : -1) }]), { code: 'number' });
});

test('短缺草案允许留档但无法签发，预览须来自当前序号', () => {
  const file = freshCase(firstNotice);
  const short = generatedDraft(notice, -30);
  const result = evaluate(notice, file, short);
  assert.equal(result.version, 0);
  assert.equal(result.plan.feasible, false);
  assert.equal(result.stamp.length, 64);
  assert.notEqual(result.stamp, evaluate(notice, file, generatedDraft(notice)).stamp);
  assert.throws(() => saveDraft(file, notice, { expected: 1, stations: short }, at), { code: 'stale' });
  assert.throws(() => saveDraft(file, notice, { expected: 0, stations: short, stamp: 'wrong' }, at), { code: 'draft-stale' });
  const saved = saveDraft(file, notice, { expected: 0, stations: short, stamp: result.stamp, note: '限制待确认' }, at);
  assert.equal(saved.version, 1);
  assert.equal(saved.plan.feasible, false);
  file.sequence = 1;
  assert.throws(() => activate(file, notice, { expected: 1, note: '核发' }, at), { code: 'target' });
  assert.equal(file.dispatch, null);
  const good = generatedDraft(notice);
  const second = evaluate(notice, file, good);
  const now = saveDraft(file, notice, { expected: 1, stations: good, stamp: second.stamp, note: '修正草案' }, at);
  assert.equal(now.version, 2);
  file.sequence = 2;
  const dispatch = activate(file, notice, { expected: 2, note: '对照后签发' }, at);
  assert.equal(dispatch.version, 3);
  assert.equal(dispatch.draft, 2);
  assert.equal(dispatch.noticeRevision, notice.revision);
  assert.deepEqual(dispatch.baselines.EAST, notice.byStation.EAST.slice(notice.start, notice.end));
  assert.throws(() => saveDraft(file, notice, { expected: 2 }, at), { code: 'already-dispatched' });
});
