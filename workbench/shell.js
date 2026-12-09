import { api, post } from './network.js';
import { mountDirectory } from './directory.js';
import { el, paragraph, time } from './elements.js';

const tabs = {
  plan: () => import('./planning.js'),
  meter: () => import('./measure.js'),
  bill: () => import('./review.js'),
  trace: () => import('./timeline.js'),
};

const heading = document.querySelector('#heading');
const stages = document.querySelector('#stages');
const panel = document.querySelector('#stage');
const feedback = document.querySelector('#message');
let selected;
let section;
let focusSlot = null;
let focusSite = null;
let active;
let writing = false;
let dispose = () => {};

function message(text, kind = 'information') {
  feedback.textContent = text;
  feedback.dataset.kind = kind;
}

function stateFromAddress() {
  const address = new URL(location.href);
  const id = address.searchParams.get('notice') ?? 'LX-017';
  const tab = address.searchParams.get('view');
  const slotRaw = Number(address.searchParams.get('slot'));
  const slot = Number.isInteger(slotRaw) && slotRaw >= 0 && slotRaw <= 95 ? slotRaw : null;
  const site = address.searchParams.get('site');
  return [id, Object.hasOwn(tabs, tab) ? tab : null, slot, /^[A-Z]{4}$/.test(site ?? '') ? site : null];
}

function navigate(id, tab) {
  const query = new URLSearchParams({ notice: id });
  if (tab) query.set('view', tab);
  history.pushState(null, '', '?' + query);
  selected = id;
  section = tab;
  focusSlot = null;
  focusSite = null;
  message('');
  refresh();
  void browse();
}

const browse = mountDirectory({
  select: id => navigate(id, section),
  active: () => selected,
  alert: text => message(text, 'error'),
});

function selectTab() {
  for (const button of stages.querySelectorAll('button')) {
    button.setAttribute('aria-current', String(button.dataset.tab === section));
  }
}

function describe(notice, progress) {
  const states = [
    progress.draft ? '草案 ' + progress.draft : '尚未保存草案',
    progress.dispatch ? '已发出调度 ' + progress.dispatch : null,
    progress.number ? '最新结算第 ' + progress.number + ' 版' : null,
    progress.changed ? '有新计量待复核' : null,
  ].filter(Boolean);
  heading.replaceChildren(
    el('h2', { 'data-id': notice.id }, notice.title),
    paragraph(notice.day + ' · ' + notice.zone + ' · ' + time(notice.start) + '—' + time(notice.end) +
      ' · 目标 ' + notice.target + ' kW'),
    paragraph(states.join(' · '), { 'data-sequence': progress.sequence }),
  );
  heading.setAttribute('aria-busy', 'false');
  performance.mark('notice:ready');
}

async function refresh() {
  active?.abort();
  dispose();
  dispose = () => {};
  const controller = active = new AbortController();
  const { signal } = controller;
  const id = selected;
  const tab = section;
  const current = () => controller === active;
  const read = (path, values) => api(path, { id, ...values }, { signal });
  const report = error => {
    if (current() && error.name !== 'AbortError') message(error.message, 'error');
  };
  const probe = (path, values) => post(path, id, values, { mutation: false, signal });
  const write = async (path, values, noticeText) => {
    if (!current() || writing) return false;
    writing = true;
    try {
      const result = await post(path, id, values);
      if (current()) message(noticeText(result.value));
      void refresh();
      void browse();
      return true;
    } catch (error) {
      report(error);
      return false;
    } finally {
      writing = false;
    }
  };
  selectTab();
  heading.setAttribute('aria-busy', 'true');
  panel.replaceChildren();
  panel.removeAttribute('data-ready');
  try {
    const [payload, view] = await Promise.all([read('case'), tab ? tabs[tab]() : null]);
    if (!current()) return;
    describe(payload.notice, payload.progress);
    if (!view) return;
    const rendered = await view.render({ ...payload, read, write, report, probe, focusSlot, focusSite });
    if (!current()) return;
    panel.replaceChildren(...rendered.content);
    if (rendered.connect) dispose = rendered.connect();
    panel.dataset.ready = tab;
    performance.mark(tab + ':ready');
  } catch (error) {
    if (current()) heading.setAttribute('aria-busy', 'false');
    report(error);
  }
}

stages.addEventListener('click', event => {
  const tab = event.target.closest('button')?.dataset.tab;
  if (tab) navigate(selected, tab);
});
addEventListener('popstate', () => {
  [selected, section, focusSlot, focusSite] = stateFromAddress();
  void refresh();
  void browse();
});
[selected, section, focusSlot, focusSite] = stateFromAddress();
void refresh();
void browse();
