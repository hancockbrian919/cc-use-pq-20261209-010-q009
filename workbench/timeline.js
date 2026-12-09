import { button, disclosure, el, field, number, paragraph, table, time } from './elements.js';

function bounded(index, low, high) {
  return Math.max(low, Math.min(high, index));
}

function draw(canvas, rows, selected, windowStart, windowEnd) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  const ctx = canvas.getContext('2d');
  ctx.scale(pixelRatio, pixelRatio);
  const horizontal = width - 32;
  const vertical = height - 42;
  const step = horizontal / (rows.length - 1);
  const x = slot => 16 + slot * step;
  const maximum = Math.max(...rows.map(item => item.baseline));
  const maxRate = Math.max(...rows.map(item => item.rate), 1);
  const y = value => 18 + (1 - value / maximum) * vertical;
  ctx.fillStyle = '#edf4f8';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#c9e7ec';
  ctx.fillRect(x(windowStart), 0, step * (windowEnd - windowStart), height - 21);
  for (const row of rows) {
    if (!row.rate) continue;
    const bar = row.rate / maxRate * vertical * .5;
    ctx.fillStyle = '#b28956';
    ctx.fillRect(x(row.quarter), height - 23 - bar, Math.max(step, 1), bar);
  }
  ctx.beginPath();
  ctx.strokeStyle = '#165572';
  ctx.lineWidth = 2;
  for (const row of rows) ctx.lineTo(x(row.quarter), y(row.baseline));
  ctx.stroke();
  ctx.strokeStyle = '#781e42';
  ctx.beginPath();
  ctx.moveTo(x(selected), 0);
  ctx.lineTo(x(selected), height - 19);
  ctx.stroke();
  ctx.fillStyle = '#243441';
  ctx.font = '12px system-ui';
  ctx.fillText('00:00', 8, height - 6);
  ctx.fillText('12:00', width / 2 - 17, height - 6);
  ctx.fillText('24:00', width - 42, height - 6);
}

function interaction(canvas, rows, start, end, range, display, initial) {
  const clamp = value => bounded(value, 0, rows.length - 1);
  function change(value) {
    const selected = clamp(value);
    range.value = String(selected);
    draw(canvas, rows, selected, start, end);
    display(selected);
  }
  const resize = new ResizeObserver(() => change(Number(range.value)));
  resize.observe(canvas);
  range.addEventListener('input', () => change(Number(range.value)));
  canvas.addEventListener('pointerdown', event => {
    const rect = canvas.getBoundingClientRect();
    const fraction = (event.clientX - rect.left - 16) / Math.max(rect.width - 32, 1);
    change(Math.round(fraction * (rows.length - 1)));
  });
  change(initial ?? start);
  return () => resize.disconnect();
}

export async function render({ read, notice, focusSlot, focusSite }) {
  const { series, start, end, reports, id } = await read('timeline');
  const caption = paragraph('蓝线为合成负荷，棕色为邀约费率，阴影为可办理时段。');
  const canvas = el('canvas', { 'aria-hidden': 'true' });
  const initial = Number.isInteger(focusSlot) && focusSlot >= 0 && focusSlot < series.length ? focusSlot : start;
  const slider = field('曲线时点', 'slot', { type: 'range', min: 0, max: series.length - 1, value: initial });
  const position = el('output', { 'aria-live': 'polite', 'data-chart': id });
  const evidence = el('div');
  const range = slider.querySelector('input');
  let focusApplied = false;

  function display(index) {
    const item = series[index];
    const inWindow = index >= start && index < end;
    position.textContent = time(index) + ' · 基线 ' + number(item.baseline, ' kW') +
      ' · ' + (inWindow ? item.rate + ' 分/kWh' : '邀约之外');
    position.dataset.selected = String(index);
    const matched = reports.flatMap(station => station.rows.filter(reading => reading.slot === index).map(reading => ({
      ...reading, site: station.site, title: notice.plants[station.site].title, source: station.source,
    })));
    if (matched.length) {
      const tableNode = table(['站点', '承诺', '实测', '认可', '凭据'], matched.map(reading => [
        reading.title,
        reading.promised,
        number(reading.actual),
        number(reading.eligible),
        reading.source ?? '待回执',
      ]), '所选时段实测依据');
      tableNode.classList.add('trace-evidence');
      tableNode.querySelectorAll('tbody tr').forEach((rowNode, rowIndex) => {
        const meta = matched[rowIndex];
        rowNode.dataset.evidenceSite = meta.site;
        if (focusSite && meta.site === focusSite && index === initial) {
          rowNode.classList.add('is-focus');
          if (!focusApplied) {
            focusApplied = true;
            requestAnimationFrame(() => rowNode.scrollIntoView({ block: 'nearest' }));
          }
        }
      });
      evidence.replaceChildren(tableNode);
    } else {
      evidence.replaceChildren(paragraph(inWindow ? '该时段尚无正式调度。' : '此时点不属于当前邀约。'));
    }
  }

  const rows = series.map(row => [time(row.quarter), number(row.baseline, ' kW'), row.rate || '—']);
  display(initial);
  const jump = button('回到邀约起点', () => {
    range.value = String(start);
    range.dispatchEvent(new Event('input'));
  });
  return {
    content: [
      el('h3', {}, '日内曲线'),
      el('figure', {}, canvas, el('figcaption', {}, caption)),
      el('div', { class: 'trace-controls' }, slider, position, jump),
      evidence,
      disclosure('日内数据表', table(['时点', '基线', '费率（分/kWh）'], rows, '日内数据')),
    ],
    connect: () => interaction(canvas, series, start, end, range, display, initial),
  };
}
