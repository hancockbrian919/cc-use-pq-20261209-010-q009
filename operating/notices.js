import { identifier, integer, lookup, requireFact, total } from './contract.js';

export const quarters = 96;
export const firstNotice = 'LX-017';

export const plants = Object.freeze({
  EAST: { title: '东湾整流站', floor: 780, ramp: 75, quota: 245, group: '整流' },
  WEST: { title: '西岸运转站', floor: 590, ramp: 60, quota: 190, group: '整流' },
  ROLL: { title: '南区轧制站', floor: 340, ramp: 90, quota: 210, group: '轧制' },
});

const zones = ['近江片区', '南部片区', '西部片区'];
const kinds = ['午后削峰', '早班平衡', '交接窗口'];
const notices = new Map();

function curve(site, index) {
  const plant = plants[site];
  const base = plant.floor + 148 + index % 47;
  return Array.from({ length: quarters }, (_, step) => {
    const shift = step >= 28 && step < 72 ? 120 : 0;
    const cycle = (step * (site === 'WEST' ? 3 : 5) + index) % 31;
    return base + shift + cycle;
  });
}

function rates(index, offset, span) {
  return Array.from({ length: quarters }, (_, step) => {
    if (step < offset || step >= offset + span) return 0;
    return 26 + (index + step) % 11 + (step - offset >= 4 ? 9 : 0);
  });
}

function notice(index) {
  const offset = 32 + index % 31;
  const span = 4 + index % 5;
  const id = 'LX-' + String(index).padStart(3, '0');
  const byStation = Object.fromEntries(Object.keys(plants).map(site => [site, curve(site, index)]));
  const rate = rates(index, offset, span);
  const marks = byStation.EAST.map((_, hour) => {
    const spread = total(Object.values(byStation).map(series => series[hour]));
    return { quarter: hour, baseline: spread, rate: rate[hour] };
  });
  return {
    id, title: kinds[index % kinds.length] + ' ' + id,
    day: '2026-12-' + String(1 + index % 25).padStart(2, '0'),
    zone: zones[index % zones.length],
    start: offset, end: offset + span, target: 140 + (index % 5) * 20,
    revision: 1, byStation, rates: rate, marks,
  };
}

for (let index = 1; index <= 144; index++) {
  const item = notice(index);
  notices.set(item.id, item);
}

export function findNotice(value) {
  const id = identifier(value, '邀约');
  const notice = notices.get(id);
  requireFact(notice, 'notice', '邀约不存在', 404);
  return notice;
}

export function plantOf(site) {
  return lookup(plants, site, '站点');
}

export function timeLabel(slot) {
  integer(slot, 0, quarters, '时点');
  return String(Math.floor(slot / 4)).padStart(2, '0') + ':' + String(slot % 4 * 15).padStart(2, '0');
}

export function brief(item, status = 'open') {
  return {
    id: item.id, title: item.title, day: item.day, zone: item.zone, status,
    start: item.start, end: item.end, target: item.target,
  };
}

export function directory({ query = '', status = '', offset = 0, limit = 18 }, stages) {
  requireFact(typeof query === 'string' && query.length <= 60, 'query', '搜索条件太长');
  requireFact(['', 'open', 'draft', 'dispatched', 'settled'].includes(status), 'status', '未知进展');
  integer(offset, 0, 144, '列表位置');
  integer(limit, 1, 36, '列表长度');
  const needle = query.trim().toUpperCase();
  const rows = [];
  for (const value of notices.values()) {
    const stage = stages[value.id] ?? 'open';
    if (status && stage !== status) continue;
    if (needle && ![value.id, value.title, value.zone, value.day].some(word => word.toUpperCase().includes(needle))) continue;
    rows.push(brief(value, stage));
  }
  const ordered = rows.slice().sort((a, b) => b.day.localeCompare(a.day) || a.id.localeCompare(b.id));
  return { total: ordered.length, offset, limit, rows: ordered.slice(offset, offset + limit) };
}

export function detail(id) {
  const item = findNotice(id);
  return { ...brief(item), revision: item.revision, plants };
}
