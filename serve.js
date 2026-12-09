import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, extname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openRegister } from './operating/register.js';
import { RuleError, requireFact } from './operating/contract.js';
import { detail, directory, findNotice, firstNotice } from './operating/notices.js';
import { evaluate, summary, actions } from './operating/dispatch.js';
import { selectStatement, previewSettlement, compareStatements } from './operating/settlement.js';
import { capacityView, meterView, timelineView } from './operating/views.js';
import { riskBoard, setUrgeDeadline, setUrgePause, clearUrgePause } from './operating/duty.js';

const home = fileURLToPath(new URL('.', import.meta.url));
const maxPayload = 80 * 1024;

function scalar(params, key, fallback) {
  const raw = params.get(key);
  if (raw === null) return fallback;
  requireFact(/^\d{1,6}$/.test(raw), 'query', '请求参数无效');
  return Number(raw);
}

const reads = {
  notices: (register, query) => directory({
    query: query.get('q') ?? '', status: query.get('status') ?? '',
    offset: scalar(query, 'offset', 0), limit: scalar(query, 'limit', 18),
  }, register.stages()),
  case: (register, _query, id) => ({
    notice: detail(id), progress: summary(register.current(id)),
  }),
  capacity: (register, _query, id) => ({
    ...capacityView(id), draft: register.current(id).draft,
  }),
  timeline: (register, _query, id) => timelineView(id, register.current(id)),
  meters: (register, _query, id) => meterView(register.current(id)),
  settlement: (register, _query, id) => previewSettlement(register.current(id)),
  statement: (register, query, id) => selectStatement(register.current(id), scalar(query, 'number', 0)),
  compare: (register, query, id) => compareStatements(register.current(id),
    scalar(query, 'from', 0), scalar(query, 'to', 0)),
};

function json(response, status, payload) {
  const data = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': data.length,
    'cache-control': 'no-store',
  });
  response.end(data);
}

async function input(request) {
  requireFact(request.headers['content-type']?.split(';')[0] === 'application/json',
    'media', '只接受 JSON 办理数据', 415);
  const chunks = [];
  let size = 0;
  for await (const bytes of request.iterator({ destroyOnReturn: false })) {
    size += bytes.length;
    if (size > maxPayload) {
      request.resume();
      throw new RuleError('payload', '办理请求过大', 413);
    }
    chunks.push(bytes);
  }
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RuleError('json', '请求内容无法解析', 400);
  }
  requireFact(data && Object.getPrototypeOf(data) === Object.prototype, 'json', '请求内容须为对象', 400);
  return data;
}

const dutyWrites = {
  deadline: (register, id, data, at) => setUrgeDeadline(register, id, data, at),
  'urge-deadline': (register, id, data, at) => setUrgeDeadline(register, id, data, at),
  pause: (register, id, data, at) => setUrgePause(register, id, data, at),
  'urge-pause': (register, id, data, at) => setUrgePause(register, id, data, at),
  'pause-clear': (register, id, data) => clearUrgePause(register, id, data),
  'urge-pause-clear': (register, id, data) => clearUrgePause(register, id, data),
};

async function service(request, response, route, register, clock) {
  const { pathname, searchParams } = route;
  const action = pathname.slice('/api/'.length);
  const id = searchParams.get('id') ?? firstNotice;
  const now = () => (clock ? clock() : new Date());
  if (request.method === 'GET' && (action === 'board' || action === 'screen')) {
    return json(response, 200, riskBoard(register, now()));
  }
  if (request.method === 'GET' && Object.hasOwn(reads, action)) {
    return json(response, 200, reads[action](register, searchParams, id));
  }
  if (request.method === 'POST' && action === 'evaluate') {
    const data = await input(request);
    return json(response, 200, evaluate(findNotice(id), register.current(id), data.stations));
  }
  if (request.method === 'POST' && Object.hasOwn(dutyWrites, action)) {
    const data = await input(request);
    const result = dutyWrites[action](register, id, data, now().toISOString());
    return json(response, 200, { ok: true, ...result });
  }
  if (request.method === 'POST' && Object.hasOwn(actions, action)) {
    const result = register.perform(action, id, await input(request));
    return json(response, result.repeated ? 200 : 201, result);
  }
  throw new RuleError('route', '办理入口不存在', 404);
}

const media = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
};

async function deliverFile(request, response, pathname, assets) {
  requireFact(request.method === 'GET' || request.method === 'HEAD', 'method', '只允许读取页面', 405);
  const pages = {
    '/': '/index.html',
    '/index.html': '/index.html',
    '/screen.html': '/screen.html',
    '/duty.html': '/screen.html',
    '/board.html': '/screen.html',
  };
  const target = pages[pathname] ?? pathname;
  requireFact(/^\/(index\.html|screen\.html|desk\.css|screen\.css|chunks\/[a-zA-Z0-9-]+\.js)$/.test(target),
    'route', '页面不存在', 404);
  let bytes;
  try {
    bytes = await readFile(join(assets, target));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new RuleError('asset', '发布资源不存在', 404);
  }
  response.writeHead(200, {
    'content-type': media[extname(target)],
    'content-length': bytes.length,
    'x-content-type-options': 'nosniff',
    'cache-control': target.startsWith('/chunks/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  response.end(request.method === 'HEAD' ? undefined : bytes);
}

export async function launch({
  assets = join(home, 'dist'), file = join(home, 'state', 'response.sqlite3'), port = 0, clock,
} = {}) {
  const register = openRegister(file, clock);
  const server = createServer(async (request, response) => {
    try {
      const route = new URL(request.url, 'http://localhost');
      if (route.pathname.startsWith('/api/')) {
        await service(request, response, route, register, clock);
      } else {
        await deliverFile(request, response, route.pathname, assets);
      }
    } catch (error) {
      if (error instanceof RuleError) json(response, error.status, { code: error.code, message: error.message });
      else {
        console.error(error);
        json(response, 500, { code: 'internal', message: '账本无法完成本次操作' });
      }
    }
  });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
  } catch (error) {
    register.close();
    throw error;
  }
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    async stop() {
      try {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      } finally {
        register.close();
      }
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const service = await launch({ port: Number(process.env.PORT ?? 4173), file: process.env.DRILL_FILE });
  console.log('负荷响应演练台 ' + service.url);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => service.stop().catch(error => {
      console.error(error);
      process.exitCode = 1;
    }));
  }
}
