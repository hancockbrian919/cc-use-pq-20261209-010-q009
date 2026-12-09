import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { assemble } from './assemble.js';
import { openRegister } from '../operating/register.js';
import { launch } from '../serve.js';

async function entries(page) {
  return page.evaluate(() => ({
    timings: performance.getEntriesByType('resource').map(resource => ({
      path: new URL(resource.name).pathname,
      name: new URL(resource.name).search,
      bytes: resource.encodedBodySize,
      transferred: resource.transferSize,
      start: Math.round(resource.startTime * 100) / 100,
      finish: Math.round(resource.responseEnd * 100) / 100,
    })),
    marks: performance.getEntriesByType('mark').map(mark => [mark.name, mark.startTime]),
    layoutShift: window.shiftWithoutInput,
  }));
}

function resources(timings) {
  const kinds = [
    ['scripts', row => row.path.startsWith('/chunks/')],
    ['service', row => row.path.startsWith('/api/')],
  ];
  return Object.fromEntries(kinds.map(([name, applies]) => {
    const rows = timings.filter(applies);
    return [name, {
      count: rows.length,
      body: rows.reduce((n, row) => n + row.bytes, 0),
      transferred: rows.reduce((n, row) => n + row.transferred, 0),
      rows,
    }];
  }));
}

export async function browserRun({ mode = 'split', small = false, seed, journey }) {
  const temporary = await mkdtemp(join(tmpdir(), 'response-drill-'));
  let browser, server;
  try {
    const assets = join(temporary, 'public');
    const file = join(temporary, 'state.sqlite3');
    await assemble(mode, assets);
    if (seed) {
      const register = openRegister(file);
      try {
        seed(register);
      } finally {
        register.close();
      }
    }
    server = await launch({ assets, file });
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH ?? chromium.executablePath(),
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const page = await browser.newPage({ viewport: small ? { width: 390, height: 844 } : { width: 1350, height: 900 },
      serviceWorkers: 'block' });
    const failures = [];
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === server.url) return route.continue();
      failures.push(route.request().url());
      return route.abort();
    });
    page.on('pageerror', error => failures.push(error.message));
    await page.addInitScript(() => {
      window.shiftWithoutInput = 0;
      new PerformanceObserver(items => {
        for (const item of items.getEntries()) if (!item.hadRecentInput) window.shiftWithoutInput += item.value;
      }).observe({ buffered: true, type: 'layout-shift' });
    });
    const connection = await page.context().newCDPSession(page);
    await connection.send('Network.enable');
    await connection.send('Network.setCacheDisabled', { cacheDisabled: true });
    if (small) {
      await connection.send('Network.emulateNetworkConditions', {
        offline: false, latency: 45, downloadThroughput: 220000, uploadThroughput: 110000,
      });
      await connection.send('Emulation.setCPUThrottlingRate', { rate: 3 });
    }
    await connection.send('Performance.enable');
    await page.goto(server.url);
    await page.locator('#heading[data-placeholder], #heading h2[data-id]').waitFor();
    await page.locator('#results li').first().waitFor();
    const initial = await entries(page);
    const result = await journey(page, { assets, origin: server.url });
    const final = await entries(page);
    if (failures.length) throw new Error('浏览器运行失败：' + failures.join('、'));
    const rawCounters = await connection.send('Performance.getMetrics');
    const counters = Object.fromEntries(rawCounters.metrics.filter(row =>
      ['TaskDuration','ScriptDuration','LayoutDuration','JSHeapUsedSize'].includes(row.name),
    ).map(row => [row.name, row.value]));
    return { mode, browser: browser.version(), small, initial: resources(initial.timings), all: resources(final.timings),
      observed: result, marks: final.marks, layoutShift: final.layoutShift, counters };
  } finally {
    await Promise.all([browser?.close(), server?.stop()]);
    await rm(temporary, { recursive: true, force: true });
  }
}
