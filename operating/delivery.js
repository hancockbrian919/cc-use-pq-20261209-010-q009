import { identifier, integer, list, requireFact, word } from './contract.js';
import { plantOf } from './notices.js';

export function acceptMeter(caseFile, payload, at) {
  const site = identifier(payload.site, '站点');
  plantOf(site);
  const assigned = caseFile.dispatch.plan.stations.find(row => row.site === site);
  requireFact(assigned, 'unassigned', '该站点没有正式调度承诺', 409);
  const source = identifier(payload.source, '计量凭据');
  const revision = integer(payload.revision, 1, 9999, '计量版本');
  const measured = list(payload.measured, '实测负荷', assigned.reduction.length,
    sample => integer(sample, 0, 20000, '实测负荷'));
  const note = word(payload.note, '回执说明');
  const receipts = caseFile.meters[site] ?? [];
  const supplied = Object.entries(caseFile.meters).flatMap(([key, records]) =>
    records.filter(record => record.source === source).map(record => key));
  requireFact(supplied.every(key => key === site), 'source', '同一计量凭据不能用于多个站点', 409);
  const prior = receipts.find(row => row.revision === revision);
  if (prior) {
    requireFact(prior.source === source && JSON.stringify(measured) === JSON.stringify(prior.measured) && prior.note === note,
      'meter-version', '同一版本已经收录另一份计量', 409);
    return { receipt: prior, effect: 'duplicate' };
  }
  const receipt = { site, revision, source, measured, note, at };
  receipts.push(receipt);
  receipts.sort((a, b) => a.revision - b.revision);
  caseFile.meters[site] = receipts;
  return { receipt, effect: receipts.at(-1) === receipt ? 'effective' : 'historical' };
}

export function delivered(dispatch, meters) {
  return dispatch.plan.stations.map(assignment => {
    const evidence = meters[assignment.site]?.at(-1);
    const refreshed = assignment.reduction.map((promised, index) => {
      const slot = dispatch.start + index;
      const baseline = dispatch.baselines[assignment.site][index];
      const actual = evidence?.measured[index] ?? null;
      const response = actual === null ? null : Math.max(0, baseline - actual);
      const eligible = response === null ? null : Math.min(promised, response);
      return {
        slot, promised, baseline, actual, response, eligible,
        missed: eligible === null ? null : promised - eligible,
      };
    });
    return {
      site: assignment.site,
      revision: evidence?.revision ?? null,
      source: evidence?.source ?? null,
      rows: refreshed,
    };
  });
}
