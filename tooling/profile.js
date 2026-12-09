import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserRun } from './observe.js';
import { complete, graph, openTab } from './browser.js';
import { example } from './sample.js';

async function shortlist(page) {
  const scope = page.locator('#filter');
  await scope.getByLabel('邀约搜索').fill('LX-017');
  await scope.getByRole('button', { name: '查询' }).click();
  const list = page.locator('#results');
  await list.getByText('共 1 项').waitFor();
  await list.locator('[data-notice="LX-017"]').click();
  const title = page.locator('#heading h2[data-id="LX-017"]');
  await title.waitFor();
  const tab = await openTab(page, 'bill');
  const note = await tab.locator('[data-missing]').innerText();
  assert.match(note, /西岸/);
  return { notice: await title.innerText(), note };
}

const situations = Object.freeze({
  complete: { journey: complete },
  chart: { journey: graph, seed: example },
  shortlist: { journey: shortlist, seed: register => example(register, { missing: true }) },
});

async function main(args) {
  const [mode, device, situation, output] = args;
  if (!['split', 'inline'].includes(mode) || !['desktop', 'narrow'].includes(device) ||
      !Object.hasOwn(situations, situation) || args.length > 4) {
    throw new Error('用法：node tooling/profile.js split|inline desktop|narrow complete|chart|shortlist [新文件]');
  }
  const result = await browserRun({ mode, small: device === 'narrow', ...situations[situation] });
  const payload = JSON.stringify(result, null, 2) + '\n';
  if (output) {
    await writeFile(output, payload, { flag: 'wx' });
  } else {
    process.stdout.write(payload);
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
