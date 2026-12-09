import { createHash } from 'node:crypto';
import { integer, requireFact, total, word } from './contract.js';
import { delivered } from './delivery.js';

export function previewSettlement(file) {
  const dispatch = file.dispatch;
  requireFact(dispatch, 'not-sent', '发出调度后才能核算', 409);
  const entries = delivered(dispatch, file.meters);
  const missing = entries.filter(entry => entry.source === null).map(entry => entry.site);
  const lines = entries.flatMap(entry => entry.rows.map((row, offset) => {
    const rate = dispatch.plan.slots[offset].rate;
    return {
      site: entry.site, source: entry.source, revision: entry.revision,
      ...row, rate,
      rewardQuarters: row.eligible === null ? null : row.eligible * rate,
      penaltyQuarters: row.missed === null ? null : row.missed * rate,
    };
  }));
  const reward = total(lines.map(line => line.rewardQuarters ?? 0));
  const penalty = total(lines.map(line => line.penaltyQuarters ?? 0));
  const revision = file.statements.length;
  const stamp = createHash('sha256').update(JSON.stringify({
    id: file.id, dispatch: dispatch.version, revision,
    meter: entries.map(row => [row.site, row.source, row.revision]), lines,
  })).digest('hex');
  return { number: revision, missing, lines, reward, penalty, net: reward - penalty, stamp };
}

export function stateOf(file) {
  if (!file) return 'open';
  if (file.statements.length) return 'settled';
  return file.dispatch ? 'dispatched' : 'draft';
}

export function debtOf(file) {
  if (!file.dispatch) return { changed: false, missing: [], number: 0 };
  const preview = previewSettlement(file);
  const latest = file.statements.at(-1);
  const seen = latest?.lines.filter(line => line.slot === file.dispatch.start);
  const current = preview.lines.filter(line => line.slot === file.dispatch.start);
  const changed = !!latest && current.some((line, index) =>
    line.revision !== seen[index].revision || line.source !== seen[index].source);
  return { changed, missing: preview.missing, number: preview.number };
}

export function postSettlement(file, input, at) {
  const plan = previewSettlement(file);
  requireFact(!plan.missing.length, 'unreported', '仍有站点未提交实测回执', 409);
  requireFact(integer(input.expected, 0, 9999, '最近结算编号') === plan.number && input.stamp === plan.stamp,
    'settlement-stale', '结算依据已改变，请重新复核', 409);
  requireFact(!file.statements.length || debtOf(file).changed,
    'same-statement', '目前计量依据已经结算', 409);
  const statement = {
    ...plan, number: plan.number + 1, previous: plan.number || null,
    basis: file.dispatch.version, note: word(input.note, '结算说明'), at,
  };
  file.statements.push(statement);
  return statement;
}

export function selectStatement(file, number) {
  integer(number, 1, 9999, '结算编号');
  const statement = file.statements.find(record => record.number === number);
  requireFact(statement, 'statement', '结算不存在', 404);
  return statement;
}

function byStation(statement) {
  const amounts = new Map();
  for (const row of statement.lines) {
    const old = amounts.get(row.site) ?? { reward: 0, penalty: 0, basis: row.source };
    old.reward += row.rewardQuarters;
    old.penalty += row.penaltyQuarters;
    amounts.set(row.site, old);
  }
  return amounts;
}

export function compareStatements(file, from, to) {
  const first = selectStatement(file, from);
  const second = selectStatement(file, to);
  requireFact(from !== to, 'same', '请选择两份不同结算');
  const before = byStation(first);
  const after = byStation(second);
  return {
    from, to,
    stations: [...before.keys()].map(site => ({
      site, before: before.get(site), after: after.get(site),
      nowNet: after.get(site).reward - after.get(site).penalty,
    })),
    netDifference: second.net - first.net,
  };
}
