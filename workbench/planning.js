import { button, disclosure, el, field, number, paragraph, series, table, tasks, time } from './elements.js';

function previewTable(plan) {
  return table(['时段', '承诺减载', '不足', '演练费率'], plan.slots.map(row => [
    time(row.slot), number(row.promised, ' kW'), number(row.shortfall, ' kW'), row.rate + ' 分/kWh',
  ]), '分时计划');
}

export async function render({ read, write, report, probe, progress }) {
  const data = await read('capacity');
  const capacity = table(['站点', '时段', '基线', '可承诺上限', '相邻变化限额'], data.sites.flatMap(site =>
    site.rows.map(row => [
      site.title, time(row.slot), number(row.baseline, ' kW'), number(row.available, ' kW'), number(site.ramp, ' kW'),
    ])), '站点限额');
  const saved = el('div');
  const content = [
    el('h3', {}, '调度申报'),
    paragraph('可按站点填写减载。邀约要求每个时段达到 ' + data.target + ' kW。'),
    disclosure('查看站点限额', capacity), saved,
  ];
  if (data.draft) {
    saved.replaceChildren(paragraph('已保存草案 ' + data.draft.version + ' · ' + data.draft.note), previewTable(data.draft.plan));
  }
  if (progress.dispatch) {
    content.push(paragraph('调度已发出。实测站点与时段以已发版本为准。'));
    return { content };
  }
  const values = data.draft?.plan.stations ?? data.recommended;
  const fields = data.sites.map(site => field(site.title + ' 各时段减载（kW）', site.site,
    { value: values.find(row => row.site === site.site)?.reduction.join(' ') ?? '', required: null }));
  const output = el('section', { 'aria-label': '本次核对' });
  const form = tasks('核对减载', fields, async input => {
    try {
      const stations = data.sites.filter(site => input[site.site].trim())
        .map(site => ({ site: site.site, reduction: series(input[site.site], data.end - data.start) }));
      const proposed = await probe('evaluate', { stations });
      output.replaceChildren(
        paragraph(proposed.plan.feasible ? '所有时段达到目标' : '部分时段低于邀约目标', {
          'data-feasible': String(proposed.plan.feasible),
        }),
        previewTable(proposed.plan),
        tasks('保存草案', [field('草案说明', 'note', { maxlength: 160 })], values =>
          write('draft', { ...values, stations, stamp: proposed.stamp, expected: proposed.version },
            result => '草案 ' + result.version + ' 已保存')),
      );
    } catch (error) {
      report(error);
    }
  });
  const example = button('恢复示例', () => {
    for (const row of data.recommended) form.elements[row.site].value = row.reduction.join(' ');
    output.replaceChildren();
  });
  form.addEventListener('input', () => output.replaceChildren());
  content.push(form, example, output);
  if (data.draft?.plan.feasible) {
    content.push(tasks('发出调度', [field('发出说明', 'note', { maxlength: 160 })], values =>
      write('dispatch', { ...values, expected: progress.sequence }, result => '调度 ' + result.version + ' 已发出')));
  }
  return { content };
}
