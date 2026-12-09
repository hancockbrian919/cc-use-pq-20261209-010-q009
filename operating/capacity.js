import { identifier, integer, list, object, requireFact, total, unique } from './contract.js';
import { plantOf } from './notices.js';

function headroom(notice, key, slot) {
  const plant = plantOf(key);
  return Math.min(plant.quota, notice.byStation[key][slot] - plant.floor);
}

export function timetable(notice) {
  return Object.keys(notice.byStation).map(site => {
    const plant = plantOf(site);
    const rows = notice.byStation[site].slice(notice.start, notice.end).map((baseline, index) => ({
      slot: notice.start + index,
      baseline,
      available: headroom(notice, site, notice.start + index),
    }));
    return { site, title: plant.title, ramp: plant.ramp, rows };
  });
}

function scheduleFor(notice, value) {
  object(value, '站点计划');
  const site = identifier(value.site, '站点');
  const plant = plantOf(site);
  const values = list(value.reduction, '减载时序', notice.end - notice.start, (number, index) =>
    integer(number, 0, headroom(notice, site, notice.start + index), plant.title + '时段减载'));
  let previous = 0;
  for (const next of [...values, 0]) {
    requireFact(Math.abs(next - previous) <= plant.ramp, 'ramp', plant.title + '相邻时段负荷变化超限');
    previous = next;
  }
  requireFact(values.some(Boolean), 'empty', '站点减载承诺不可全为零');
  return { site, reduction: values };
}

export function schedule(notice, values) {
  requireFact(Array.isArray(values) && values.length > 0 && values.length <= 3,
    'roster', '请选择一到三个站点');
  const stations = Array.from(values, value => scheduleFor(notice, value)).sort((a, b) => a.site.localeCompare(b.site));
  unique(stations.map(station => station.site), '站点计划');
  const slots = notice.rates.slice(notice.start, notice.end).map((rate, offset) => {
    const promised = total(stations.map(station => station.reduction[offset]));
    return { slot: notice.start + offset, rate, promised, shortfall: Math.max(0, notice.target - promised) };
  });
  return { stations, slots, feasible: slots.every(row => row.shortfall === 0) };
}

export function generatedDraft(notice, adjustment = 0) {
  integer(adjustment, -50, 0, '示例减载调整');
  const span = notice.end - notice.start;
  const target = Math.max(3, notice.target + adjustment * 3);
  const candidates = timetable(notice).map(({ site, ramp, rows }) => {
    const ceiling = Math.min(ramp, ...rows.map(row => row.available));
    const requested = Math.min(Math.ceil(target / 3), ceiling);
    return { site, ceiling, requested };
  });
  let gap = Math.max(0, target - total(candidates.map(row => row.requested)));
  for (const row of candidates) {
    const extra = Math.min(gap, row.ceiling - row.requested);
    row.requested += extra;
    gap -= extra;
  }
  return candidates.filter(row => row.requested > 0).map(row => ({
    site: row.site, reduction: Array(span).fill(row.requested),
  }));
}
