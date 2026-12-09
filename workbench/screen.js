// 值班投屏：消费真实账本的 /api/board 风险轮播，本地维护固定时点（不锁定后端办理）。
const POLL_MS = 2000;
const SPOT_MS = 6000;

const queue = document.querySelector('#queue');
const spotlight = document.querySelector('#spotlight');
const dock = document.querySelector('#pin-dock');
const releaseButton = document.querySelector('#release-pin');
const toastNode = document.querySelector('#toast');
const liveNode = document.querySelector('#live-state');
const clockNode = document.querySelector('#wall-clock');

const state = {
  board: null,
  pin: null,        // { id, slot }
  timeline: null,
  casePayload: null,
  spotId: null,
  dockRefs: null,
  pauseKey: '',
  toastTimer: 0,
  failures: 0,
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function slotLabel(slot) {
  const n = Number(slot);
  return String(Math.floor(n / 4)).padStart(2, '0') + ':' + String(n % 4 * 15).padStart(2, '0');
}

function hm(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--';
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function remainText(ms) {
  const sign = ms < 0 ? '已超时 ' : '剩 ';
  const abs = Math.abs(Math.round(ms / 1000));
  const h = Math.floor(abs / 3600);
  const m = Math.floor(abs % 3600 / 60);
  const s = abs % 60;
  const pad = n => String(n).padStart(2, '0');
  return sign + (h ? h + ':' + pad(m) + ':' + pad(s) : pad(m) + ':' + pad(s));
}

function localInputValue(iso, minutesAhead = 0) {
  const date = iso ? new Date(iso) : new Date(Date.now() + minutesAhead * 60000);
  const pad = n => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
    'T' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

async function apiGet(path, args = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(args)) if (value !== undefined && value !== null) params.set(key, value);
  const response = await fetch('/api/' + path + (params.size ? '?' + params : ''), { cache: 'no-store' });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || '账本请求失败（' + response.status + '）');
  return payload;
}

async function apiPost(path, id, body) {
  const response = await fetch('/api/' + path + '?id=' + encodeURIComponent(id), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.message || '办理失败（' + response.status + '）');
  return payload;
}

function toast(message, kind = 'info') {
  toastNode.textContent = message;
  toastNode.dataset.kind = kind;
  toastNode.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toastNode.classList.remove('show'), 3600);
}

function setLive(ok) {
  state.failures = ok ? 0 : state.failures + 1;
  liveNode.dataset.live = state.failures === 0 ? 'live' : state.failures >= 3 ? 'error' : 'stale';
  liveNode.textContent = state.failures === 0
    ? '实时连接真实账本 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false })
    : '账本连接中断，正在重试…';
}

function tierOf(row) {
  if (row.overdue) return 'overdue';
  return row.urgableCount > 0 ? 'urgent' : 'paused';
}

function deadlinePill(row) {
  if (!row.deadline) {
    return '<span class="deadline-pill" data-state="normal">未约定催报截止 · 按窗口结束排序</span>';
  }
  const ms = row.deadline.remainingMs;
  const state_ = ms <= 0 && row.urgableCount > 0 ? 'overdue' : ms <= 10 * 60000 ? 'soon' : 'normal';
  const base = '班长截止 ' + hm(row.deadline.at);
  return '<span class="deadline-pill" data-countdown="deadline" data-at="' + esc(row.deadline.at) +
    '" data-base="' + esc(base) + '" data-state="' + state_ + '">' + esc(base) + ' · ' + remainText(ms) + '</span>' +
    '<span class="deadline-source">约定说明：' + esc(row.deadline.note) + '</span>';
}

function siteChip(item) {
  const pause = item.pause;
  let badge = '<span class="missing-badge">缺回执</span>';
  if (pause) {
    const text = pause.active
      ? '交接暂停至 ' + hm(pause.until) + ' · ' + remainText(pause.remainingMs)
      : '暂停时刻已过 · 继续催报';
    badge += '<span class="pause-badge" data-countdown="pause" data-at="' + esc(pause.until) +
      '" data-base="' + esc(pause.active ? '交接暂停至 ' + hm(pause.until) : '暂停时刻已过') +
      '">' + esc(text) + '</span>';
  }
  return '<span class="site-chip" data-site-chip="' + item.site + '" data-pause-active="' +
    String(!!pause && pause.active) + '" data-had-pause="' + String(!!pause) + '">' +
    '<span class="site-name">' + esc(item.title) + '</span>' + badge + '</span>';
}

function cardHTML(row) {
  return '<article class="queue-card" role="listitem" data-board-id="' + esc(row.id) +
    '" data-tier="' + tierOf(row) + '" data-active="' + String(state.pin?.id === row.id) + '">' +
    '<div class="q-rank" data-q-rank>' + row.rank + '</div>' +
    '<div class="q-main">' +
      '<div class="q-title"><span class="q-id">' + esc(row.id) + '</span><span>' + esc(row.title) + '</span></div>' +
      '<div class="q-meta">' + esc(row.day) + ' · ' + esc(row.zone) + ' · ' + row.startLabel + '—' + row.endLabel +
        ' · 目标 ' + row.target + ' kW · 正式调度 v' + row.dispatch + '</div>' +
      '<div class="q-deadline">' + deadlinePill(row) + '</div>' +
      '<div class="site-chips">' + row.missing.map(siteChip).join('') + '</div>' +
    '</div>' +
    '<div class="q-actions"><button type="button" class="q-pin" data-action="pin" data-id="' + esc(row.id) + '">固定时段取证</button></div>' +
  '</article>';
}

function renderQueue(board) {
  const previousScroll = queue.scrollTop;
  queue.innerHTML = board.rows.map(cardHTML).join('');
  queue.scrollTop = previousScroll;
  document.querySelector('#queue-count').textContent = String(board.summary.total);
  document.querySelector('#queue-missing').textContent = String(board.summary.urgable + board.summary.paused);
  document.querySelector('#queue-paused').textContent = String(board.summary.paused);
  document.querySelector('#queue-empty').hidden = board.rows.length > 0;
  queue.hidden = board.rows.length === 0;
}

function spotlightRow() {
  const rows = state.board?.rows ?? [];
  if (!rows.length) return null;
  let index = rows.findIndex(row => row.id === state.spotId);
  if (index < 0) { index = 0; state.spotId = rows[0].id; }
  return rows[index];
}

function renderSpotlight() {
  const row = spotlightRow();
  if (!row) {
    spotlight.dataset.spotId = '';
    spotlight.dataset.spotTier = 'empty';
    spotlight.innerHTML = '<div class="spot-empty">当前没有已发出却仍缺回执的邀约，轮播待命。</div>';
    return;
  }
  spotlight.dataset.spotId = row.id;
  spotlight.dataset.spotTier = tierOf(row);
  spotlight.innerHTML =
    '<article class="spot-card" data-spot-id="' + esc(row.id) + '">' +
      '<div class="spot-top"><span class="spot-rank">' + row.rank + '</span>' +
        '<span class="spot-id">' + esc(row.id) + '</span><span class="spot-title">' + esc(row.title) + '</span></div>' +
      '<div class="spot-meta">' + esc(row.day) + ' · ' + esc(row.zone) + ' · 窗口 ' + row.startLabel + '—' + row.endLabel +
        ' · 目标 ' + row.target + ' kW</div>' +
      '<div class="spot-meta">有效缺项 ' + row.urgableCount + ' 个' +
        (row.pausedCount ? ' · 交接暂停 ' + row.pausedCount + ' 个（仍显示缺件）' : '') +
        ' · 排序时刻 ' + (row.deadline ? '班长截止 ' + hm(row.deadline.at) : '窗口结束 ' + slotLabel(row.end)) + '</div>' +
      '<div class="spot-foot"><div class="spot-nav">' +
        '<button type="button" data-spot-nav="prev" aria-label="上一笔">‹ 上一笔</button>' +
        '<button type="button" data-spot-nav="next" aria-label="下一笔">下一笔 ›</button></div>' +
        '<button type="button" class="pin-cta" data-action="pin" data-id="' + esc(row.id) + '">固定时段取证</button></div>' +
    '</article>';
}

function advanceSpot(direction) {
  const rows = state.board?.rows ?? [];
  if (!rows.length) return;
  const index = rows.findIndex(row => row.id === state.spotId);
  const next = (index + direction + rows.length) % rows.length;
  state.spotId = rows[next].id;
  renderSpotlight();
}

function emptyDock() {
  dock.innerHTML = '<div class="pin-empty"><div class="pin-empty-mark">⏱</div>' +
    '<p>值班员发现异常时，在左侧风险卡上点击 <strong>「固定时段取证」</strong>。</p>' +
    '<p>固定后可逐时点查看关联站与正式凭据，取证入口直接回到日常办理端的同一笔账与现场时段；其他值班席仍可同时收录、办理。</p></div>';
  releaseButton.hidden = true;
  state.dockRefs = null;
  state.pauseKey = '';
}

function plantTitle(id, site) {
  return state.casePayload?.notice?.plants?.[site]?.title ?? site;
}

function buildDockSkeleton(row) {
  const pin = state.pin;
  dock.innerHTML =
    '<div class="pin-head" data-pin-state="live">' +
      '<div class="pin-head-row">' +
        '<span class="pin-id" data-pin-id="' + esc(pin.id) + '">' + esc(pin.id) + '</span>' +
        '<span class="pin-title" data-pin-title>' + esc(row.title) + '</span>' +
        '<span class="pin-slot-tag" data-pin-slot="' + pin.slot + '">' + slotLabel(pin.slot) + '</span>' +
      '</div>' +
      '<div class="pin-sub" data-pin-sub></div>' +
      '<div class="pin-banner" data-detached-reason hidden></div>' +
    '</div>' +
    '<div class="slot-control">' +
      '<button type="button" class="slot-step" data-slot-step="-1" aria-label="上一个时点">←</button>' +
      '<input type="range" id="pin-slot-range" min="0" max="95" step="1" value="' + pin.slot + '" aria-label="固定现场时点（15 分钟一格）">' +
      '<button type="button" class="slot-step" data-slot-step="1" aria-label="下一个时点">→</button>' +
    '</div>' +
    '<p class="slot-readout" data-slot-readout></p>' +
    '<div class="evidence-wrap"><table class="evidence"><thead><tr>' +
      '<th scope="col">关联站</th><th scope="col">承诺减载</th><th scope="col">基线</th>' +
      '<th scope="col">现场实测</th><th scope="col">认可减载</th><th scope="col">正式凭据 / 取证</th>' +
    '</tr></thead><tbody data-evidence-body></tbody></table></div>' +
    '<div class="pin-links">' +
      '<a class="primary-link" data-formal-link target="_blank" rel="noopener">回到同一笔正式账 · 现场时段 ↗</a>' +
      '<a class="secondary-link" data-meter-link target="_blank" rel="noopener">到日常办理端收录回执 ↗</a>' +
    '</div>' +
    '<div class="duty-admin" data-duty-admin>' +
      '<h3>值班班长催报管理</h3>' +
      '<div class="admin-grid">' +
        '<form class="admin-form" id="deadline-form">' +
          '<label>催报截止（对该邀约全部有效缺项生效）' +
            '<input type="datetime-local" name="deadline" required></label>' +
          '<label>催报说明<input type="text" name="note" maxlength="160" placeholder="如：结算前必须收齐三站回执"></label>' +
          '<button type="submit">约定催报截止</button>' +
          '<p class="admin-status" data-deadline-status></p>' +
        '</form>' +
        '<div id="pause-forms" style="display:grid;gap:.55rem"></div>' +
      '</div>' +
    '</div>';
  releaseButton.hidden = false;
  const refs = {
    head: dock.querySelector('.pin-head'),
    slotTag: dock.querySelector('[data-pin-slot]'),
    sub: dock.querySelector('[data-pin-sub]'),
    banner: dock.querySelector('[data-detached-reason]'),
    range: dock.querySelector('#pin-slot-range'),
    readout: dock.querySelector('[data-slot-readout]'),
    body: dock.querySelector('[data-evidence-body]'),
    formalLink: dock.querySelector('[data-formal-link]'),
    meterLink: dock.querySelector('[data-meter-link]'),
    admin: dock.querySelector('[data-duty-admin]'),
    deadlineForm: dock.querySelector('#deadline-form'),
    deadlineStatus: dock.querySelector('[data-deadline-status]'),
    pauseForms: dock.querySelector('#pause-forms'),
  };
  refs.deadlineForm.elements.deadline.value = localInputValue(null, 20);
  state.dockRefs = refs;
  state.pauseKey = '';
  const syncSlotTag = () => {
    refs.slotTag.textContent = slotLabel(state.pin.slot);
    refs.slotTag.dataset.pinSlot = String(state.pin.slot);
  };
  refs.range.addEventListener('input', () => {
    state.pin.slot = Number(refs.range.value);
    syncSlotTag();
    renderEvidence();
  });
  dock.querySelectorAll('[data-slot-step]').forEach(button => button.addEventListener('click', () => {
    state.pin.slot = Math.max(0, Math.min(95, state.pin.slot + Number(button.dataset.slotStep)));
    refs.range.value = String(state.pin.slot);
    syncSlotTag();
    renderEvidence();
  }));
  refs.deadlineForm.addEventListener('submit', submitDeadline);
  refs.pauseForms.addEventListener('submit', submitPause);
  refs.pauseForms.addEventListener('click', clearPauseAction);
}

function evidenceHref(slot, site) {
  return '/index.html?notice=' + encodeURIComponent(state.pin.id) + '&view=trace&slot=' + slot +
    (site ? '&site=' + encodeURIComponent(site) : '');
}

function renderEvidence() {
  const refs = state.dockRefs;
  const tl = state.timeline;
  if (!refs || !tl) return;
  const slot = state.pin.slot;
  const seriesItem = tl.series[slot] ?? { baseline: '—', rate: 0 };
  const inWindow = slot >= tl.start && slot < tl.end;
  refs.slotTag.textContent = slotLabel(slot);
  refs.slotTag.dataset.pinSlot = String(slot);
  refs.range.value = String(slot);
  refs.readout.innerHTML = '固定时点 <strong>' + slotLabel(slot) + '</strong> · 合成基线 ' +
    esc(seriesItem.baseline) + ' kW · ' + (inWindow ? '邀约费率 ' + seriesItem.rate + ' 分/kWh' : '邀约窗口之外') +
    ' · 窗口 ' + slotLabel(tl.start) + '—' + slotLabel(tl.end);
  refs.formalLink.href = evidenceHref(slot);
  refs.meterLink.href = '/index.html?notice=' + encodeURIComponent(state.pin.id) + '&view=meter';
  if (!tl.reports.length) {
    refs.body.innerHTML = '<tr><td colspan="6">该邀约尚未发出正式调度，没有现场证据。</td></tr>';
    return;
  }
  const rows = tl.reports.flatMap(station =>
    station.rows.filter(row => row.slot === slot).map(row => ({ ...row, site: station.site, source: station.source })));
  refs.body.innerHTML = rows.map(row => {
    const title = plantTitle(state.pin.id, row.site);
    const credential = row.source
      ? '<a class="cred-link" data-evidence-link href="' + esc(evidenceHref(slot, row.site)) +
        '" target="_blank" rel="noopener">' + esc(row.source) + '</a>'
      : '<span class="cred-missing" data-cred-missing>待回执</span>' +
        '<a class="intake-link" href="/index.html?notice=' + encodeURIComponent(state.pin.id) +
        '&view=meter" target="_blank" rel="noopener">去收录 →</a>';
    return '<tr data-evidence-site="' + esc(row.site) + '">' +
      '<td>' + esc(title) + '</td>' +
      '<td>' + row.promised + '</td>' +
      '<td>' + row.baseline + '</td>' +
      '<td>' + (row.actual === null ? '—' : row.actual) + '</td>' +
      '<td>' + (row.eligible === null ? '—' : row.eligible) + '</td>' +
      '<td>' + credential + '</td></tr>';
  }).join('');
}

function renderDutyStatus(row) {
  const refs = state.dockRefs;
  if (!refs) return;
  if (!row) {
    refs.head.dataset.pinState = 'detached';
    refs.admin.hidden = true;
    const progress = state.casePayload?.progress;
    let reason;
    if (progress?.statements?.length) {
      const last = progress.statements.at(-1);
      reason = '该邀约已完成正式结算（第 ' + last.number + ' 版），回执齐备，<strong>现在不用催报</strong>，已离开轮播名单。';
    } else if (progress && Array.isArray(progress.missing) && progress.missing.length === 0) {
      reason = '全部关联站的正式回执均已按<strong>当前最高有效版本</strong>生效；迟到的旧历史凭据不会顶替现版，缺报风险已解除。';
    } else {
      reason = '该邀约已不在缺报风险轮播名单中；请以日常办理端同一笔正式账为准。';
    }
    refs.banner.hidden = false;
    refs.banner.dataset.reason = 'cleared';
    refs.banner.innerHTML = '固定时点仍停在 <strong>' + slotLabel(state.pin.slot) + '</strong>。' + reason;
    return;
  }
    refs.head.dataset.pinState = 'live';
    refs.admin.hidden = false;
    refs.banner.hidden = true;
    refs.sub.textContent = row.day + ' · ' + row.zone + ' · 窗口 ' + row.startLabel + '—' + row.endLabel +
      ' · 目标 ' + row.target + ' kW · 正式调度 v' + row.dispatch + ' · 当前在险第 ' + row.rank + ' 位';
    if (row.deadline) {
      refs.deadlineStatus.dataset.state = 'active';
      refs.deadlineStatus.textContent = '已约定截止 ' + hm(row.deadline.at) + '（' + remainText(row.deadline.remainingMs) + '）· ' + row.deadline.note;
      refs.deadlineForm.elements.deadline.value = localInputValue(row.deadline.at);
    } else {
      refs.deadlineStatus.dataset.state = '';
      refs.deadlineStatus.textContent = '尚未约定；默认按窗口结束时刻排序。';
    }
    const key = row.missing.map(item => item.site + ':' + (item.pause?.until ?? '')).join('|');
    if (key !== state.pauseKey) {
      state.pauseKey = key;
      refs.pauseForms.innerHTML = row.missing.map(item => pauseRowHTML(item)).join('');
    }
    row.missing.forEach(item => {
      const status = refs.pauseForms.querySelector('[data-pause-status="' + item.site + '"]');
      if (status && item.pause) {
        status.dataset.state = item.pause.active ? 'active' : '';
        status.textContent = item.pause.active
          ? '交接暂停中：至 ' + hm(item.pause.until) + '，' + remainText(item.pause.remainingMs) + '；实际缺件仍显示。'
          : '暂停约定时刻已过且未补齐，恢复催报。';
      } else if (status) {
        status.dataset.state = '';
        status.textContent = '未暂停，属于有效缺项，参与催报排序。';
      }
    });
}

function pauseRowHTML(item) {
  const pause = item.pause;
  const untilValue = pause ? localInputValue(pause.until) : localInputValue(null, 30);
  const reasonValue = pause ? pause.reason : '';
  return '<div class="pause-row" data-pause-row="' + esc(item.site) + '">' +
    '<div class="pause-row-head"><strong>' + esc(item.title) + '（' + esc(item.site) + '）</strong>' +
      '<span class="admin-status" data-pause-status="' + esc(item.site) + '"></span>' +
      (pause?.active ? '<button type="button" class="clear-pause" data-clear-pause="' + esc(item.site) + '">提前恢复催报</button>' : '') +
    '</div>' +
    '<form data-pause-form="' + esc(item.site) + '">' +
      '<label>暂停催报至<input type="datetime-local" name="until" required value="' + esc(untilValue) + '"></label>' +
      '<label>交接说明（必填）<input type="text" name="reason" maxlength="160" required value="' + esc(reasonValue) +
        '" placeholder="如：班组交接单已签字，凭据 15 分钟内补录"></label>' +
      '<button type="submit">暂停该站催报</button>' +
    '</form></div>';
}

async function submitDeadline(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    const value = new FormData(form);
    const result = await apiPost('deadline', state.pin.id, {
      deadline: value.get('deadline'), note: value.get('note') || '',
    });
    toast('已约定 ' + result.deadline.at.replace('T', ' ').slice(0, 16) + ' 为催报截止，轮播按新时限排序');
    await refreshBoard();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function submitPause(event) {
  const form = event.target.closest('form[data-pause-form]');
  if (!form) return;
  event.preventDefault();
  const site = form.dataset.pauseForm;
  const button = form.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    const value = new FormData(form);
    await apiPost('pause', state.pin.id, { site, until: value.get('until'), reason: value.get('reason') });
    toast(plantTitle(state.pin.id, site) + ' 已按交接说明暂停催报，缺件仍会显示');
    state.pauseKey = '';
    await refreshBoard();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function clearPauseAction(event) {
  const button = event.target.closest('[data-clear-pause]');
  if (!button) return;
  const site = button.dataset.clearPause;
  button.disabled = true;
  try {
    await apiPost('pause-clear', state.pin.id, { site });
    toast(plantTitle(state.pin.id, site) + ' 已恢复催报');
    state.pauseKey = '';
    await refreshBoard();
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
  }
}

async function openPin(id, slot) {
  const row = state.board?.rows.find(item => item.id === id);
  if (!row) return;
  state.pin = { id, slot: Number.isInteger(slot) ? slot : row.start };
  state.timeline = null;
  state.casePayload = null;
  state.spotId = id;
  buildDockSkeleton(row);
  renderQueue(state.board);
  renderSpotlight();
  try {
    await refreshPin();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function releasePin() {
  state.pin = null;
  state.timeline = null;
  state.casePayload = null;
  emptyDock();
  if (state.board) {
    renderQueue(state.board);
    const rows = state.board.rows;
    state.spotId = rows[0]?.id ?? null;
    renderSpotlight();
  }
  toast('已解除固定，轮播按最新实际风险继续');
}

async function refreshPin() {
  const pin = state.pin;
  if (!pin) return;
  const [timeline, casePayload] = await Promise.all([
    apiGet('timeline', { id: pin.id }),
    apiGet('case', { id: pin.id }),
  ]);
  if (!state.pin || state.pin.id !== pin.id) return;
  state.timeline = timeline;
  state.casePayload = casePayload;
  renderEvidence();
  renderDutyStatus(state.board?.rows.find(row => row.id === pin.id) ?? null);
}

async function refreshBoard() {
  const board = await apiGet('board');
  state.board = board;
  setLive(true);
  renderQueue(board);
  if (!state.spotId || !board.rows.some(row => row.id === state.spotId)) {
    state.spotId = board.rows[0]?.id ?? null;
  }
  renderSpotlight();
  if (state.pin) {
    renderDutyStatus(board.rows.find(row => row.id === state.pin.id) ?? null);
  }
}

function tickCountdowns() {
  clockNode.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  document.querySelectorAll('[data-countdown]').forEach(node => {
    const at = Date.parse(node.dataset.at);
    if (!Number.isFinite(at)) return;
    const ms = at - Date.now();
    if (node.dataset.countdown === 'pause' && ms <= 0) {
      node.textContent = '暂停时刻已过 · 继续催报';
      return;
    }
    if (node.classList.contains('deadline-pill')) {
      node.textContent = node.dataset.base + ' · ' + remainText(ms);
      if (node.dataset.state !== 'overdue' && ms <= 10 * 60000) node.dataset.state = 'soon';
    } else {
      node.textContent = node.dataset.base + ' · ' + remainText(ms);
    }
  });
}

queue.addEventListener('click', event => {
  const button = event.target.closest('[data-action="pin"]');
  if (button) void openPin(button.dataset.id);
});
spotlight.addEventListener('click', event => {
  const pinButton = event.target.closest('[data-action="pin"]');
  if (pinButton) { void openPin(pinButton.dataset.id); return; }
  const nav = event.target.closest('[data-spot-nav]');
  if (nav) advanceSpot(nav.dataset.spotNav === 'next' ? 1 : -1);
});
releaseButton.addEventListener('click', releasePin);

emptyDock();
tickCountdowns();
setInterval(tickCountdowns, 1000);
setInterval(() => { if (!document.hidden) advanceSpot(1); }, SPOT_MS);

async function main() {
  try {
    await refreshBoard();
  } catch (error) {
    setLive(false);
    toast('无法连接值班账本：' + error.message, 'error');
  }
  setInterval(() => {
    refreshBoard().catch(() => setLive(false));
    if (state.pin) refreshPin().catch(() => {});
  }, POLL_MS);
}
void main();
