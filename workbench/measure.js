import { disclosure, el, field, number, paragraph, series, table, tasks, time } from './elements.js';

function stationCard(row, title, dispatch, write, report) {
  const records = table(['时段', '承诺', '基线', '实测', '认可减载'], row.rows.map(line => [
    time(line.slot), line.promised, line.baseline, number(line.actual), number(line.eligible),
  ]), title + '实测');
  const archive = row.history.length
    ? table(['版本', '凭据', '登记时间', '说明'], row.history.map(item =>
      [item.revision, item.source, item.at, item.note]), title + '来件沿革')
    : paragraph('尚无实测回执。');
  const form = tasks('收录' + title, [
    field('计量版本', 'revision', { type: 'number', min: 1, max: 9999, value: (row.revision ?? 0) + 1 }),
    field('计量凭据', 'source', { maxlength: 64, pattern: '[A-Z0-9][A-Z0-9\\-]{0,63}' }),
    field('各时段实测负荷（kW）', 'measured', { value: row.rows.map(line => line.actual ?? line.baseline - line.promised).join(' ') }),
    field('回执说明', 'note', { maxlength: 160 }),
  ], async values => {
    try {
      await write('meter', {
        ...values, revision: Number(values.revision), site: row.site, dispatch,
        measured: series(values.measured, row.rows.length),
      }, result => {
        const labels = { historical: '迟到版本已归档', duplicate: '已有同样的回执', effective: '计量已生效' };
        return title + ' · ' + labels[result.effect] + ' · 第 ' + result.receipt.revision + ' 版';
      });
    } catch (error) {
      report(error);
    }
  });
  return el('fieldset', { 'data-site': row.site }, el('legend', {}, title), records, disclosure('回执沿革', archive), form);
}

export async function render({ notice, progress, read, write, report }) {
  const content = [el('h3', {}, '站点实测')];
  if (!progress.dispatch) return { content: [...content, paragraph('调度发出后可收录各站点实测。')] };
  const { dispatch, stations } = await read('meters');
  for (const row of stations) content.push(stationCard(row, notice.plants[row.site].title, dispatch, write, report));
  return { content };
}
