import { findNotice, firstNotice } from '../operating/notices.js';
import { evaluate } from '../operating/dispatch.js';
import { generatedDraft } from '../operating/capacity.js';
import { previewSettlement } from '../operating/settlement.js';

export function example(register, { id = firstNotice, missing = false, settled = true } = {}) {
  const notice = findNotice(id);
  const stations = generatedDraft(notice);
  const { stamp, version } = evaluate(notice, register.current(id), stations);
  register.perform('draft', id, {
    request: 'SEED-DRAFT-' + id, expected: version, stations, stamp, note: '示例草案',
  });
  const dispatch = register.perform('dispatch', id, {
    request: 'SEED-SEND-' + id, expected: version + 1, note: '示例演练调度',
  }).value;
  for (const { site, reduction } of dispatch.plan.stations) {
    if (missing && site === 'WEST') continue;
    const measured = dispatch.baselines[site].map((baseline, index) => baseline - reduction[index] + (index % 2 ? 8 : 0));
    register.perform('meter', id, {
      site, measured, request: 'SEED-METER-' + site + '-' + id, source: 'M-1-' + site,
      revision: 1, dispatch: dispatch.version, note: '示例时段实测',
    });
  }
  if (settled && !missing) {
    const check = previewSettlement(register.current(id));
    register.perform('settle', id, {
      request: 'SEED-BILL-' + id, note: '示例正式结算', stamp: check.stamp, expected: check.number,
    });
  }
}
