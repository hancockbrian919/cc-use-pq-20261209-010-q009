import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { assemble } from './assemble.js';
import { openRegister } from '../operating/register.js';
import { launch } from '../serve.js';
import { seedRisk } from './sample.js';

const pad = n => String(n).padStart(2, '0');
const isoAt = ms => new Date(ms).toISOString();

// 投屏验收账本：5 笔真实在险邀约，截止/暂停形态覆盖排序、交接暂停与滚动清单。
export function seedDutyScenario(register) {
  const now = Date.now();
  seedRisk(register, { id: 'LX-018', missing: ['EAST'] });
  register.upsertDeadline('LX-018', {
    deadline: isoAt(now + 5 * 60000), note: '班长：东湾站回执优先', updatedAt: isoAt(now),
  });
  seedRisk(register, { id: 'LX-017', missing: ['WEST'] });
  register.upsertDeadline('LX-017', {
    deadline: isoAt(now + 20 * 60000), note: '结算前收齐西岸运转站', updatedAt: isoAt(now),
  });
  seedRisk(register, { id: 'LX-020', missing: ['EAST'] });
  register.upsertDeadline('LX-020', {
    deadline: isoAt(now + 40 * 60000), note: '第三批催报', updatedAt: isoAt(now),
  });
  seedRisk(register, { id: 'LX-021', missing: ['WEST'] });
  register.upsertDeadline('LX-021', {
    deadline: isoAt(now + 90 * 60000), note: '常规提醒', updatedAt: isoAt(now),
  });
  seedRisk(register, { id: 'LX-019', missing: ['ROLL'] });
  register.upsertPause('LX-019', 'ROLL', {
    until: isoAt(now + 12000),
    reason: '南区轧制站交接说明：班次交接单已签字，凭据稍后补录',
    updatedAt: isoAt(now),
  });
  return { seededAt: now };
}

function utcLocalInput(ms) {
  const date = new Date(ms);
  return date.getUTCFullYear() + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate()) +
    'T' + pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes());
}

export async function runDutyObservation({ screenshotDir } = {}) {
  const temporary = await mkdtemp(join(tmpdir(), 'response-duty-'));
  const shots = [];
  let browser, server, context;
  const failures = [];
  try {
    const assets = join(temporary, 'public');
    const file = join(temporary, 'state.sqlite3');
    await assemble('split', assets);
    const register = openRegister(file);
    try {
      seedDutyScenario(register);
    } finally {
      register.close();
    }
    server = await launch({ assets, file });
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH ?? chromium.executablePath(),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    context = await browser.newContext({ viewport: { width: 1680, height: 980 } });
    const screen = await context.newPage();
    const desk = await context.newPage();
    for (const page of [screen, desk]) {
      await page.route('**/*', route => {
        if (new URL(route.request().url()).origin === server.url) return route.continue();
        failures.push('外部请求: ' + route.request().url());
        return route.abort();
      });
      page.on('pageerror', error => failures.push('pageerror: ' + error.message));
      page.on('console', message => {
        if (message.type() === 'error') failures.push('console: ' + message.text());
      });
    }
    const shot = async (name, page = screen) => {
      if (!screenshotDir) return;
      await mkdir(screenshotDir, { recursive: true });
      const path = join(screenshotDir, name + '.png');
      await page.screenshot({ path, fullPage: false });
      shots.push(path);
    };

    // —— 1. 投屏冷开：真实排序、暂停形态、计数 ——
    await screen.goto(server.url + '/screen.html');
    await screen.locator('#queue [data-board-id="LX-019"]').waitFor({ timeout: 15000 });
    await screen.locator('#queue [data-board-id]').first().waitFor();
    const initialOrder = await screen.locator('#queue [data-board-id]').evaluateAll(nodes =>
      nodes.map(node => node.dataset.boardId));
    assert.deepEqual(initialOrder, ['LX-018', 'LX-017', 'LX-020', 'LX-021', 'LX-019']);
    assert.equal(await screen.locator('[data-board-id="LX-019"] [data-site-chip="ROLL"]').getAttribute('data-pause-active'), 'true');
    assert.match(await screen.locator('[data-board-id="LX-019"] .pause-badge').innerText(), /交接暂停/);
    assert.equal(Number(await screen.locator('[data-queue-count]').textContent()), 5);
    assert.equal(Number(await screen.locator('[data-queue-paused]').textContent()), 1);
    await shot('duty-01-board');

    // —— 2. 日常办理端同时打开同一笔 LX-017 ——
    await desk.goto(server.url + '/index.html?notice=LX-017');
    await desk.locator('#heading h2[data-id="LX-017"]').waitFor({ timeout: 15000 });
    await desk.locator('[data-tab="meter"]').click();
    await desk.locator('#stage[data-ready="meter"]').waitFor({ timeout: 15000 });

    // —— 3. 投屏固定 LX-017 的 12:30 时段，记录到达前的正式证据 ——
    await screen.locator('#queue [data-board-id="LX-017"] [data-action="pin"]').click();
    const dock = screen.locator('#pin-dock');
    await dock.locator('[data-pin-id="LX-017"]').waitFor({ timeout: 10000 });
    const slotRange = dock.locator('#pin-slot-range');
    await slotRange.focus();
    await slotRange.press('ArrowRight'); // 起点 49=12:15 → 50=12:30
    await screen.waitForFunction(() => document.querySelector('[data-pin-slot]')?.textContent === '12:30', null, { timeout: 5000 });
    assert.equal(await dock.locator('[data-pin-slot]').textContent(), '12:30');
    await dock.locator('table.evidence tr[data-evidence-site="EAST"] a.cred-link').waitFor({ timeout: 10000 });
    const evidenceBefore = await dock.locator('table.evidence tbody tr').evaluateAll(rows =>
      Object.fromEntries(rows.map(row => [row.dataset.evidenceSite, row.textContent.replace(/\s+/g, ' ').trim()])));
    assert.match(evidenceBefore.EAST, /M-1-EAST/);
    assert.match(evidenceBefore.ROLL, /M-1-ROLL/);
    assert.match(evidenceBefore.WEST, /待回执/);
    const formalHref = await dock.locator('[data-formal-link]').getAttribute('href');
    assert.equal(formalHref, '/index.html?notice=LX-017&view=trace&slot=50');
    const westLinkHref = await dock.locator('tr[data-evidence-site="WEST"] .intake-link').getAttribute('href');
    assert.match(westLinkHref, /view=meter/);
    // 固定一个时段不冻结轮播：5 笔在险时清单仍可滚动到最新可催项。
    const scrollWhilePinned = await screen.locator('#queue').evaluate(el => {
      el.scrollTop = el.scrollHeight;
      return { top: Math.round(el.scrollTop), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    });
    assert.ok(scrollWhilePinned.scrollHeight > scrollWhilePinned.clientHeight, '风险清单应可滚动');
    assert.ok(scrollWhilePinned.top > 0, '应能滚动到清单底部的最新可催项');
    await screen.locator('#queue').evaluate(el => { el.scrollTop = 0; });
    await shot('duty-02-pinned-before');

    // —— 4. 另一值班席在日常办理端真实收录 WEST 正式回执（rev1，当前有效） ——
    const card = desk.locator('fieldset[data-site="WEST"]');
    await card.getByLabel('计量版本').fill('1');
    await card.getByLabel('计量凭据').fill('B-WEST-1');
    await card.getByLabel('回执说明').fill('双端验收：西岸柜台正式收录');
    const measuredValue = await card.getByLabel('各时段实测负荷（kW）').inputValue();
    const meterResponse = desk.waitForResponse(reply =>
      reply.request().method() === 'POST' && new URL(reply.url()).pathname === '/api/meter');
    const sequenceBefore = Number(await desk.locator('[data-sequence]').getAttribute('data-sequence'));
    await card.getByRole('button', { name: /^收录/ }).click();
    const meterReply = await meterResponse;
    assert.equal(meterReply.status(), 201);
    const meterBody = await meterReply.json();
    assert.equal(meterBody.value.effect, 'effective');
    await desk.locator('[data-sequence="' + (sequenceBefore + 1) + '"]').waitFor({ timeout: 10000 });
    assert.ok(measuredValue.split(/\s+/).length >= 4);

    // —— 5. 投屏真实前后：固定时点不变、既有证据保持，新正式凭据到达，邀约离开轮播并进入脱钉说明 ——
    await screen.locator('#queue [data-board-id="LX-017"]').waitFor({ state: 'detached', timeout: 20000 });
    await screen.waitForFunction(() => {
      const banner = document.querySelector('[data-detached-reason]');
      return banner && !banner.hidden && /最高有效版本|正式回执|已完成正式结算/.test(banner.textContent);
    }, null, { timeout: 15000 });
    assert.equal(await dock.locator('[data-pin-state]').getAttribute('data-pin-state'), 'detached');
    assert.equal(await dock.locator('[data-pin-slot]').textContent(), '12:30');
    await dock.locator('table.evidence a.cred-link[data-evidence-link]', { hasText: 'B-WEST-1' }).waitFor({ timeout: 15000 });
    const evidenceAfter = await dock.locator('table.evidence tbody tr').evaluateAll(rows =>
      Object.fromEntries(rows.map(row => [row.dataset.evidenceSite, row.textContent.replace(/\s+/g, ' ').trim()])));
    assert.equal(evidenceAfter.EAST, evidenceBefore.EAST, '固定的东湾正式证据在回执到达前后必须保持');
    assert.equal(evidenceAfter.ROLL, evidenceBefore.ROLL, '固定的轧制站正式证据在回执到达前后必须保持');
    assert.match(evidenceAfter.WEST, /B-WEST-1/);
    const westCredentialHref = await dock.locator('tr[data-evidence-site="WEST"] a.cred-link').getAttribute('href');
    assert.equal(westCredentialHref, '/index.html?notice=LX-017&view=trace&slot=50&site=WEST');
    await shot('duty-03-pinned-cleared');

    // —— 6. 取证入口在真实 Chromium 中回到同一笔账与现场时段 ——
    const deepPage = await context.newPage();
    const deepFailures = [];
    deepPage.on('pageerror', error => deepFailures.push(error.message));
    await deepPage.goto(server.url + formalHref);
    await deepPage.locator('#stage[data-ready="trace"]').waitFor({ timeout: 15000 });
    await deepPage.locator('[data-chart]').waitFor();
    assert.equal(await deepPage.locator('[data-chart]').getAttribute('data-selected'), '50');
    assert.equal(await deepPage.locator('input[name="slot"]').inputValue(), '50');
    const traceEvidence = await deepPage.getByRole('region', { name: '所选时段实测依据' }).innerText();
    assert.match(traceEvidence, /B-WEST-1/);
    assert.match(traceEvidence, /M-1-EAST/);
    await shot('duty-04-deeplink-slot', deepPage);
    // 凭据行入口带站点：回到同一时点并高亮该关联站。
    await deepPage.goto(server.url + westCredentialHref);
    await deepPage.locator('#stage[data-ready="trace"]').waitFor({ timeout: 15000 });
    assert.equal(await deepPage.locator('[data-chart]').getAttribute('data-selected'), '50');
    await deepPage.locator('tr[data-evidence-site="WEST"].is-focus').waitFor({ timeout: 5000 });
    assert.match(await deepPage.locator('tr[data-evidence-site="WEST"]').innerText(), /B-WEST-1/);
    assert.deepEqual(deepFailures, []);
    await deepPage.close();

    // —— 7. 暂停时刻过后未补齐：自动回到有效催报 ——
    await screen.locator('[data-board-id="LX-019"] [data-site-chip="ROLL"][data-pause-active="false"]').waitFor({ timeout: 30000 });
    assert.match(await screen.locator('[data-board-id="LX-019"] [data-site-chip="ROLL"]').innerText(), /继续催报|已过/);

    // —— 8. 清单仍可滚动/定位到最新可催项；恢复固定后轮播按最新风险继续 ——
    const remaining = await screen.locator('#queue [data-board-id]').evaluateAll(nodes =>
      nodes.map(node => node.dataset.boardId));
    assert.deepEqual(remaining, ['LX-018', 'LX-020', 'LX-021', 'LX-019']);
    const scrollAfterClear = await screen.locator('#queue').evaluate(el => {
      el.scrollTop = el.scrollHeight;
      return { top: Math.round(el.scrollTop), scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    });
    assert.ok(scrollAfterClear.scrollHeight >= scrollAfterClear.clientHeight);
    await screen.locator('#queue').evaluate(el => {
      const card = el.querySelector('[data-board-id="LX-019"]');
      if (card) el.scrollTop = card.offsetTop - el.clientHeight / 2;
    });
    await screen.waitForFunction(() => {
      const queueEl = document.querySelector('#queue');
      const card = queueEl?.querySelector('[data-board-id="LX-019"]');
      if (!card) return false;
      const cardRect = card.getBoundingClientRect();
      const queueRect = queueEl.getBoundingClientRect();
      return cardRect.top >= queueRect.top - 1 && cardRect.bottom <= queueRect.bottom + 1;
    }, null, { timeout: 8000 });
    await shot('duty-05-queue-scroll');

    await screen.locator('#release-pin').click();
    await dock.locator('.pin-empty').waitFor({ timeout: 5000 });
    assert.equal(await releaseHidden(screen), true);
    await screen.locator('#spotlight[data-spot-id="LX-018"]').waitFor({ timeout: 8000 });

    // —— 9. 班长在投屏为 LX-019 约定更近的截止，轮播立即按实际时限重排 ——
    await screen.locator('#queue [data-board-id="LX-019"] [data-action="pin"]').click();
    await dock.locator('[data-pin-id="LX-019"]').waitFor({ timeout: 10000 });
    const nearDeadline = utcLocalInput(Date.now() + 90000);
    await dock.locator('#deadline-form [name="deadline"]').fill(nearDeadline);
    await dock.locator('#deadline-form [name="note"]').fill('投屏验收：最近截止优先');
    const deadlineResponse = screen.waitForResponse(reply =>
      reply.request().method() === 'POST' && new URL(reply.url()).pathname === '/api/deadline');
    await dock.locator('#deadline-form button[type="submit"]').click();
    assert.equal((await deadlineResponse).status(), 200);
    await screen.waitForFunction(() => {
      const ids = [...document.querySelectorAll('#queue [data-board-id]')].map(node => node.dataset.boardId);
      return ids[0] === 'LX-019';
    }, null, { timeout: 12000 });
    const reranked = await screen.locator('#queue [data-board-id]').evaluateAll(nodes =>
      nodes.map(node => node.dataset.boardId));
    assert.equal(reranked[0], 'LX-019');
    assert.match(await screen.locator('[data-board-id="LX-019"] .deadline-pill').innerText(), /班长截止/);
    await shot('duty-06-reranked');
    await screen.locator('#release-pin').click();
    await dock.locator('.pin-empty').waitFor({ timeout: 5000 });

    // —— 10. 旧历史凭据对比：高版本补齐才离榜，迟到低版本只归档 ——
    const boardBefore = await (await fetch(server.url + '/api/board')).json();
    const lx20 = boardBefore.rows.find(row => row.id === 'LX-020');
    assert.ok(lx20 && lx20.missing.some(item => item.site === 'EAST'));
    const meters = await (await fetch(server.url + '/api/meters?id=LX-020')).json();
    const east = meters.stations.find(station => station.site === 'EAST');
    const measured = east.rows.map(row => row.baseline - row.promised);
    const postMeter = async (revision, source, request) => {
      const response = await fetch(server.url + '/api/meter?id=LX-020', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          request, site: 'EAST', revision, source, measured,
          dispatch: meters.dispatch, note: '双端历史凭据对照',
        }),
      });
      return { status: response.status, body: await response.json() };
    };
    const current = await postMeter(3, 'DUAL-CUR-EAST-3', 'DUAL-LX020-CUR');
    assert.equal(current.status, 201);
    assert.equal(current.body.value.effect, 'effective');
    const boardAfterCurrent = await (await fetch(server.url + '/api/board')).json();
    assert.ok(!boardAfterCurrent.rows.some(row => row.id === 'LX-020'), '真实高版本回执补齐后应离榜');
    const old = await postMeter(1, 'DUAL-OLD-EAST-1', 'DUAL-LX020-OLD');
    assert.equal(old.status, 201);
    assert.equal(old.body.value.effect, 'historical');
    const boardAfterOld = await (await fetch(server.url + '/api/board')).json();
    assert.ok(!boardAfterOld.rows.some(row => row.id === 'LX-020'), '旧历史凭据不能把风险重新消掉或改变现版');

    assert.deepEqual(failures, [], '浏览器运行失败：' + failures.join('、'));
    return {
      url: server.url,
      chromium: browser.version(),
      initialOrder,
      clearedOrder: remaining,
      reranked,
      pinnedSlot: '12:30',
      evidenceKept: { EAST: evidenceBefore.EAST === evidenceAfter.EAST, ROLL: evidenceBefore.ROLL === evidenceAfter.ROLL },
      westEvidenceAfter: evidenceAfter.WEST,
      deepLink: { href: formalHref, selected: '50', traceEvidence },
      pauseResumed: true,
      queueScroll: scrollWhilePinned,
      historicalContrast: { currentEffect: current.body.value.effect, oldEffect: old.body.value.effect },
      screenshots: shots,
    };
  } finally {
    await context?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await server?.stop().catch(() => {});
    await rm(temporary, { recursive: true, force: true });
  }
}

async function releaseHidden(page) {
  return page.locator('#release-pin').isHidden();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const screenshotDir = process.argv[2] ? resolve(process.argv[2]) : undefined;
  runDutyObservation({ screenshotDir })
    .then(result => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
}
