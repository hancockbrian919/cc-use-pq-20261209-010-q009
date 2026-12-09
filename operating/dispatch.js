import { createHash } from 'node:crypto';
import { requireFact, integer, word } from './contract.js';
import { schedule } from './capacity.js';
import { acceptMeter } from './delivery.js';
import { debtOf, postSettlement } from './settlement.js';

export function freshCase(id) {
  return { id, sequence: 0, draft: null, dispatch: null, meters: {}, statements: [] };
}

export function evaluate(notice, file, value) {
  const plan = schedule(notice, value);
  const stamp = createHash('sha256').update(JSON.stringify({
    id: notice.id, revision: notice.revision, version: file.sequence, plan,
  })).digest('hex');
  return { stamp, plan, version: file.sequence, revision: notice.revision };
}

export function requireVersion(file, submitted) {
  requireFact(integer(submitted, 0, 999999, '当前操作版本') === file.sequence,
    'stale', '另一位经办已更新演练，请刷新', 409);
}

export function saveDraft(file, notice, payload, at) {
  requireVersion(file, payload.expected);
  requireFact(!file.dispatch, 'already-dispatched', '正式调度已发出', 409);
  const current = evaluate(notice, file, payload.stations);
  requireFact(current.stamp === payload.stamp, 'draft-stale', '计划与预览的依据不一致', 409);
  file.draft = {
    plan: current.plan, id: notice.id, noticeRevision: notice.revision,
    note: word(payload.note, '计划说明'), version: file.sequence + 1, at,
  };
  return file.draft;
}

export function activate(file, notice, payload, at) {
  requireVersion(file, payload.expected);
  requireFact(!file.dispatch && file.draft, 'no-draft', '没有可确认的调度草案', 409);
  requireFact(file.draft.plan.feasible, 'target', '草案有未达到邀约目标的时段', 409);
  requireFact(file.draft.noticeRevision === notice.revision, 'notice-revision', '邀约依据已经变化', 409);
  const plan = file.draft.plan;
  const baselines = Object.fromEntries(plan.stations.map(station =>
    [station.site, notice.byStation[station.site].slice(notice.start, notice.end)]));
  file.dispatch = {
    plan, version: file.sequence + 1, draft: file.draft.version, noticeRevision: notice.revision,
    note: word(payload.note, '发出说明'), at, start: notice.start, end: notice.end, baselines,
  };
  return file.dispatch;
}

export function takeMeter(file, notice, payload, at) {
  requireFact(file.dispatch, 'not-sent', '发出调度后才可收录计量', 409);
  requireFact(payload.dispatch === file.dispatch.version, 'dispatch-stale', '回执引用的调度已过期', 409);
  return acceptMeter(file, payload, at);
}

export const actions = Object.freeze({
  draft: saveDraft,
  dispatch: activate,
  meter: takeMeter,
  settle: (file, _notice, payload, at) => postSettlement(file, payload, at),
});

export function summary(file) {
  const debt = debtOf(file);
  return {
    id: file.id, sequence: file.sequence, draft: file.draft?.version ?? null,
    dispatch: file.dispatch?.version ?? null,
    statements: file.statements.map(({ number, at, net, basis }) => ({ number, at, net, basis })),
    ...debt,
  };
}
