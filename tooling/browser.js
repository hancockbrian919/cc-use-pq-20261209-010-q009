import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { browserRun } from './observe.js';
import { example } from './sample.js';
import { runDutyObservation } from './duty.js';

export async function openTab(page, tab) {
  await page.locator('[data-tab="' + tab + '"]').click();
  const view = page.locator('#stage[data-ready="' + tab + '"]');
  await view.waitFor();
  return view;
}

export async function intake(page, view, site, revision = 1, correction = 0) {
  const card = view.locator('fieldset[data-site="' + site + '"]');
  await card.getByLabel('计量版本').fill(String(revision));
  await card.getByLabel('计量凭据').fill('B-' + site + '-' + revision);
  const values = card.getByLabel('各时段实测负荷（kW）');
  if (correction) {
    const current = (await values.inputValue()).split(' ').map(Number);
    current[0] += correction;
    await values.fill(current.join(' '));
  }
  await card.getByLabel('回执说明').fill('柜台收录该站来件');
  const notice = page.waitForResponse(reply => reply.request().method() === 'POST' && new URL(reply.url()).pathname === '/api/meter');
  const sequence = Number(await page.locator('[data-sequence]').getAttribute('data-sequence'));
  await card.getByRole('button', { name: /^收录/ }).click();
  assert.equal((await notice).status(), 201);
  await page.locator('[data-sequence="' + (sequence + 1) + '"]').waitFor();
  await view.waitFor();
}

export async function complete(page) {
  const plan = await openTab(page, 'plan');
  await plan.getByRole('button', { name: '核对减载' }).click();
  await plan.locator('[data-feasible="true"]').waitFor();
  await plan.getByLabel('草案说明').fill('按示例安排站点');
  await plan.getByRole('button', { name: '保存草案' }).click();
  await plan.getByLabel('发出说明').fill('已复核邀约目标');
  await plan.getByRole('button', { name: '发出调度' }).click();
  await page.getByRole('status').filter({ hasText: '调度 2 已发出' }).waitFor();
  const emptyBill = await openTab(page, 'bill');
  assert.equal(await emptyBill.locator('[data-missing]').getAttribute('data-missing'), '3');
  const reports = await openTab(page, 'meter');
  for (const site of ['EAST', 'ROLL', 'WEST']) await intake(page, reports, site);
  const bills = await openTab(page, 'bill');
  const available = Number(await bills.locator('[data-net]').getAttribute('data-net'));
  await bills.getByLabel('结算说明').fill('确认真实回执');
  await bills.getByRole('button', { name: '确认结算' }).click();
  await bills.getByRole('button', { name: '查看结算第 1 版' }).click();
  await bills.locator('[data-statement="1"]').waitFor();
  const oldText = await bills.getByRole('region', { name: '冻结结算明细' }).innerText();
  assert.match(oldText, /B-EAST-1/);
  await intake(page, await openTab(page, 'meter'), 'EAST', 2, 15);
  await openTab(page, 'bill');
  await bills.getByLabel('结算说明').fill('补计量后的复核');
  await bills.getByRole('button', { name: '确认结算' }).click();
  await bills.getByRole('button', { name: '比较结算' }).click();
  const difference = await bills.getByRole('region', { name: '结算比较' }).innerText();
  assert.match(difference, /B-EAST-2/);
  return { available, difference, retained: oldText.includes('B-EAST-1') };
}

export async function graph(page) {
  const view = await openTab(page, 'trace');
  const output = view.locator('[data-chart]');
  const begin = Number(await output.getAttribute('data-selected'));
  const slider = view.getByRole('slider', { name: '曲线时点' });
  await slider.press('ArrowRight');
  assert.equal(Number(await output.getAttribute('data-selected')), begin + 1);
  const remote = await view.getByRole('region', { name: '所选时段实测依据' }).innerText();
  assert.match(remote, /M-1-EAST/);
  await slider.press('Home');
  assert.match(await output.innerText(), /邀约之外/);
  await view.getByRole('button', { name: '回到邀约起点' }).click();
  assert.equal(Number(await output.getAttribute('data-selected')), begin);
  return { begin, remote };
}

export async function acceptance() {
  const clean = await browserRun({ journey: complete });
  const inline = await browserRun({ mode: 'inline', journey: complete });
  const small = await browserRun({ small: true, seed: example, journey: graph });
  const duty = await runDutyObservation();
  assert.deepEqual(clean.observed, inline.observed);
  assert.ok(clean.initial.scripts.body < inline.initial.scripts.body);
  assert.ok(clean.all.scripts.count > clean.initial.scripts.count);
  assert.equal(inline.all.scripts.count, inline.initial.scripts.count);
  assert.equal(small.all.scripts.count, small.initial.scripts.count + 1);
  assert.ok(small.all.scripts.body > small.initial.scripts.body);
  // 窄屏降速下，日常工作台冷开到第一笔进度可见时，入口脚本响应体不得超过 11 KiB。
  assert.ok(small.initial.scripts.body <= 11 * 1024,
    '窄屏冷开脚本响应体 ' + small.initial.scripts.body + ' B 超过 11 KiB');
  assert.deepEqual(duty.initialOrder, ['LX-018', 'LX-017', 'LX-020', 'LX-021', 'LX-019']);
  assert.deepEqual(duty.clearedOrder, ['LX-018', 'LX-020', 'LX-021', 'LX-019']);
  assert.equal(duty.reranked[0], 'LX-019');
  assert.equal(duty.pinnedSlot, '12:30');
  assert.deepEqual(duty.evidenceKept, { EAST: true, ROLL: true });
  assert.match(duty.westEvidenceAfter, /B-WEST-1/);
  assert.equal(duty.deepLink.selected, '50');
  assert.match(duty.deepLink.traceEvidence, /B-WEST-1/);
  assert.equal(duty.historicalContrast.currentEffect, 'effective');
  assert.equal(duty.historicalContrast.oldEffect, 'historical');
  return { clean, inline, small, duty };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(await acceptance(), null, 2));
}
