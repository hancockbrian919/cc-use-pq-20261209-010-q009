import { identifier, requireFact, word } from './contract.js';
import { findNotice, plantOf, timeLabel } from './notices.js';
import { previewSettlement } from './settlement.js';

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?$/;

// 接受 ISO 时刻或 <input type="datetime-local"> 的本地墙钟值，统一存为 ISO 瞬时。
export function parseInstant(value, label) {
  requireFact(typeof value === 'string' && INSTANT.test(value.trim()),
    'time', label + '须为有效的日期时间');
  const ms = Date.parse(value.trim());
  requireFact(Number.isFinite(ms), 'time', label + '时间无法识别');
  return new Date(ms).toISOString();
}

// 邀约窗口结束的墙钟时刻（演练日历按本地时间编排，时段编号对应 15 分钟）。
export function windowCloseAt(notice) {
  return Date.parse(notice.day + 'T' + timeLabel(notice.end) + ':00');
}

function pauseView(record, nowMs) {
  if (!record) return null;
  const untilMs = Date.parse(record.until);
  const active = untilMs > nowMs;
  return {
    until: record.until, reason: record.reason, updatedAt: record.updatedAt,
    active,
    remainingMs: active ? untilMs - nowMs : 0,
    expiredMs: active ? 0 : nowMs - untilMs,
  };
}

// 缺报风险轮播：只收已经发出正式调度、且仍有站点没有当前有效回执的邀约。
// 排序规则：仍可催报（没有生效中的站点暂停）的邀约在前，按催报时刻升序
// （班长约定截止优先，否则用邀约窗口结束时刻）；全部缺站都在交接暂停中的
// 邀约排后，按最早恢复时刻排序。暂停不改变实际缺件事实。
export function riskBoard(register, now = new Date()) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  requireFact(Number.isFinite(nowMs), 'clock', '值班时钟无效');
  const settings = register.dutySettings();
  const rows = [];
  for (const [id, stage] of Object.entries(register.stages())) {
    if (stage !== 'dispatched') continue;
    const file = register.current(id);
    if (!file.dispatch) continue;
    const preview = previewSettlement(file);
    if (preview.missing.length === 0) continue;
    const notice = findNotice(id);
    const deadlineRecord = settings.deadlines[id] ?? null;
    const defaultDueMs = windowCloseAt(notice);
    const dueAt = deadlineRecord ? deadlineRecord.at : new Date(defaultDueMs).toISOString();
    const missing = preview.missing.map(site => ({
      site,
      title: plantOf(site).title,
      group: plantOf(site).group,
      pause: pauseView(settings.pauses[id + ':' + site] ?? null, nowMs),
    }));
    const urgable = missing.filter(item => !item.pause || !item.pause.active);
    const paused = missing.filter(item => item.pause && item.pause.active);
    rows.push({
      id,
      title: notice.title,
      day: notice.day,
      zone: notice.zone,
      target: notice.target,
      start: notice.start,
      end: notice.end,
      startLabel: timeLabel(notice.start),
      endLabel: timeLabel(notice.end),
      sequence: file.sequence,
      dispatch: file.dispatch.version,
      deadline: deadlineRecord ? {
        at: deadlineRecord.at, note: deadlineRecord.note, updatedAt: deadlineRecord.updatedAt,
        remainingMs: Date.parse(deadlineRecord.at) - nowMs,
      } : null,
      dueAt,
      dueSource: deadlineRecord ? 'leader' : 'window',
      overdue: urgable.length > 0 && Date.parse(dueAt) <= nowMs,
      missing,
      urgableSites: urgable.map(item => item.site),
      pausedSites: paused.map(item => item.site),
      urgableCount: urgable.length,
      pausedCount: paused.length,
      allPaused: urgable.length === 0,
    });
  }
  rows.sort(compareRisk);
  rows.forEach((row, index) => { row.rank = index + 1; });
  const summary = {
    total: rows.length,
    urgable: rows.reduce((sum, row) => sum + row.urgableCount, 0),
    paused: rows.reduce((sum, row) => sum + row.pausedCount, 0),
    overdue: rows.filter(row => row.overdue).length,
  };
  return { generatedAt: new Date(nowMs).toISOString(), summary, rows };
}

function compareRisk(a, b) {
  const tierA = a.urgableCount > 0 ? 0 : 1;
  const tierB = b.urgableCount > 0 ? 0 : 1;
  if (tierA !== tierB) return tierA - tierB;
  if (tierA === 0) {
    const delta = Date.parse(a.dueAt) - Date.parse(b.dueAt);
    if (delta) return delta;
    if (a.missing.length !== b.missing.length) return a.missing.length - b.missing.length;
  } else {
    const resumeA = Math.min(...a.missing.map(item => Date.parse(item.pause.until)));
    const resumeB = Math.min(...b.missing.map(item => Date.parse(item.pause.until)));
    if (resumeA !== resumeB) return resumeA - resumeB;
  }
  return a.id.localeCompare(b.id);
}

// 班长为仍缺件的邀约约定统一催报截止。
export function setUrgeDeadline(register, id, input, at) {
  const file = register.current(id);
  requireFact(file.dispatch, 'not-sent', '正式调度发出后才能约定催报', 409);
  const preview = previewSettlement(file);
  requireFact(preview.missing.length > 0, 'risk-cleared', '该邀约已无缺回执，无需再约定催报', 409);
  const deadline = parseInstant(input?.deadline, '催报截止');
  requireFact(Date.parse(deadline) > Date.parse(at), 'deadline-time', '催报截止必须晚于当前时间', 422);
  const note = typeof input?.note === 'string' && input.note.trim()
    ? word(input.note, '催报说明', 160)
    : '值班班长约定催报截止';
  register.upsertDeadline(id, { deadline, note, updatedAt: at });
  return { id, deadline: { at: deadline, note, updatedAt: at } };
}

// 为有交接说明的个别缺件站点暂停催报至指定时刻；缺件事实保留。
export function setUrgePause(register, id, input, at) {
  const file = register.current(id);
  requireFact(file.dispatch, 'not-sent', '正式调度发出后才能暂停站点催报', 409);
  const site = identifier(input?.site, '站点');
  plantOf(site);
  const preview = previewSettlement(file);
  requireFact(preview.missing.includes(site), 'pause-not-missing', '该站点当前没有缺报，不能暂停催报', 409);
  const until = parseInstant(input?.until, '暂停截止时刻');
  requireFact(Date.parse(until) > Date.parse(at), 'pause-time', '暂停截止时刻必须晚于当前时间', 422);
  const reason = word(input?.reason, '交接说明', 160);
  const record = { until, reason, updatedAt: at };
  register.upsertPause(id, site, record);
  return { id, site, pause: record };
}

export function clearUrgePause(register, id, input) {
  const site = identifier(input?.site, '站点');
  plantOf(site);
  const removed = register.deletePause(id, site);
  return { id, site, removed };
}
