import assert from 'node:assert/strict';
import test from 'node:test';
import { openRegister } from '../operating/register.js';
import { findNotice, firstNotice as id } from '../operating/notices.js';
import { previewSettlement, selectStatement, compareStatements, debtOf } from '../operating/settlement.js';
import { timelineView, meterView } from '../operating/views.js';
import { example } from '../tooling/sample.js';

const notice = findNotice(id);

test('缺失计量明确保留空值，不能作为零履约出正式结算', () => {
  const register = openRegister(':memory:');
  try {
    example(register, { missing: true });
    const file = register.current(id);
    const draft = previewSettlement(file);
    assert.deepEqual(draft.missing, ['WEST']);
    const assigned = draft.lines.filter(line => line.site === 'WEST');
    assert.ok(assigned.every(line => line.actual === null && line.rewardQuarters === null));
    assert.ok(assigned.every(line => line.penaltyQuarters === null && line.eligible === null));
    assert.ok(draft.reward > 0);
    assert.throws(() => register.perform('settle', id, {
      request: 'PREMATURE', stamp: draft.stamp, expected: 0, note: '缺件不能确认',
    }), { code: 'unreported' });
    assert.equal(register.current(id).statements.length, 0);
    assert.throws(() => selectStatement(file, 1), { code: 'statement' });
    assert.equal(meterView(file).stations.find(row => row.site === 'WEST').history.length, 0);
  } finally {
    register.close();
  }
});

test('超额、反向和精准响应的计价按每小时承诺和冻结费率', () => {
  const register = openRegister(':memory:');
  try {
    example(register, { settled: false });
    const sent = register.current(id).dispatch;
    const baseline = sent.baselines.EAST;
    const promised = sent.plan.stations.find(row => row.site === 'EAST').reduction;
    const samples = baseline.map((point, index) => {
      if (index === 0) return point - promised[index] - 13;
      if (index === 1) return point + 12;
      return point - promised[index];
    });
    register.perform('meter', id, {
      request: 'REPLACE-MEASURE', site: 'EAST', revision: 2, source: 'R-EAST-2',
      dispatch: sent.version, measured: samples, note: '核清反向变化和超额期间',
    });
    const view = previewSettlement(register.current(id));
    const [first, second, third] = view.lines.filter(row => row.site === 'EAST');
    assert.equal(first.slot, notice.start);
    assert.equal(first.response, first.promised + 13);
    assert.equal(first.eligible, first.promised);
    assert.equal(first.rewardQuarters, first.promised * notice.rates[first.slot]);
    assert.equal(first.penaltyQuarters, 0);
    assert.equal(second.actual, second.baseline + 12);
    assert.equal(second.eligible, 0);
    assert.equal(second.penaltyQuarters, second.promised * notice.rates[second.slot]);
    assert.equal(third.missed, 0);
    const total = view.lines.reduce((sum, row) => sum + row.rewardQuarters - row.penaltyQuarters, 0);
    assert.equal(total, view.net);
    assert.throws(() => compareStatements(register.current(id), 1, 2), { code: 'statement' });
    const saved = register.perform('settle', id, {
      request: 'CERTIFY-1', expected: 0, stamp: view.stamp, note: '同意核算',
    }).value;
    assert.equal(saved.net, total);
    assert.equal(saved.basis, sent.version);
    assert.equal(saved.previous, null);
    assert.throws(() => compareStatements(register.current(id), 1, 1), { code: 'same' });
  } finally {
    register.close();
  }
});

test('曲线范围包括非邀约时点，但回执证据只覆盖实际签发的窗口', () => {
  const register = openRegister(':memory:');
  try {
    const before = timelineView(id, register.current(id));
    assert.equal(before.series.length, 96);
    assert.equal(before.series[0].rate, 0);
    assert.deepEqual(before.reports, []);
    example(register);
    const after = timelineView(id, register.current(id));
    assert.equal(after.stage, 'settled');
    assert.equal(after.reports.length, 3);
    assert.equal(after.reports[0].rows[0].slot, notice.start);
    assert.equal(after.reports[0].rows.at(-1).slot, notice.end - 1);
    assert.equal(after.reports[0].source, 'M-1-EAST');
    assert.deepEqual(after.series, before.series);
    assert.equal(debtOf(register.current(id)).changed, false);
  } finally {
    register.close();
  }
});
