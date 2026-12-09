import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { actions, freshCase } from './dispatch.js';
import { findNotice } from './notices.js';
import { identifier, object, requireFact } from './contract.js';
import { stateOf } from './settlement.js';

function canonical(input) {
  if (Array.isArray(input)) return input.map(canonical);
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.keys(input).sort().map(key => [key, canonical(input[key])]));
  }
  return input;
}

function digest(action, notice, request) {
  return createHash('sha256').update(JSON.stringify(canonical({ action, notice, request }))).digest('hex');
}

const schema = `
  CREATE TABLE IF NOT EXISTS case_file (
    id TEXT PRIMARY KEY,
    stage TEXT NOT NULL CHECK(stage IN ('draft','dispatched','settled')),
    seq INTEGER NOT NULL CHECK(seq > 0),
    payload TEXT NOT NULL CHECK(json_valid(payload))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS receipt (
    request_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL REFERENCES case_file(id),
    digest TEXT NOT NULL CHECK(length(digest) = 64),
    payload TEXT NOT NULL CHECK(json_valid(payload))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS urge_deadline (
    id TEXT PRIMARY KEY REFERENCES case_file(id),
    deadline TEXT NOT NULL,
    note TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS urge_pause (
    id TEXT NOT NULL REFERENCES case_file(id),
    site TEXT NOT NULL,
    until TEXT NOT NULL,
    reason TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (id, site)
  ) STRICT;
`;

export function openRegister(file, clock = () => new Date()) {
  if (file !== ':memory:') mkdirSync(dirname(resolve(file)), { recursive: true });
  const database = new DatabaseSync(file);
  try {
    database.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL;');
    const version = database.prepare('PRAGMA user_version').get().user_version;
    if (version === 0) {
      database.exec('BEGIN IMMEDIATE;' + schema + 'PRAGMA user_version=2; COMMIT;');
    } else if (version === 1) {
      // 009 初版账本只有 case_file/receipt；值班屏新增催报截止与站点暂停表。
      database.exec('BEGIN IMMEDIATE;' +
        `CREATE TABLE IF NOT EXISTS urge_deadline (
          id TEXT PRIMARY KEY REFERENCES case_file(id),
          deadline TEXT NOT NULL, note TEXT NOT NULL, updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS urge_pause (
          id TEXT NOT NULL REFERENCES case_file(id),
          site TEXT NOT NULL, until TEXT NOT NULL, reason TEXT NOT NULL, updated_at TEXT NOT NULL,
          PRIMARY KEY (id, site)
        ) STRICT;` +
        'PRAGMA user_version=2; COMMIT;');
    }
    if (version !== 0 && version !== 1 && version !== 2) throw new Error('账本版本未识别');
    if (database.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('演练账本损坏');
    if (database.prepare('PRAGMA foreign_key_check').get()) throw new Error('演练回执失去关联');
  } catch (error) {
    database.close();
    throw error;
  }

  const caseQuery = database.prepare('SELECT seq, stage, payload FROM case_file WHERE id=?');
  const stages = database.prepare('SELECT id, stage FROM case_file');
  const getReceipt = database.prepare('SELECT digest, payload FROM receipt WHERE request_id=?');
  const createReceipt = database.prepare('INSERT INTO receipt (request_id,event_id,digest,payload) VALUES (?,?,?,?)');
  const update = database.prepare(`
    INSERT INTO case_file (id,stage,seq,payload) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET stage=excluded.stage, seq=excluded.seq, payload=excluded.payload
  `);
  const listDeadlines = database.prepare('SELECT id, deadline, note, updated_at FROM urge_deadline');
  const listPauses = database.prepare('SELECT id, site, until, reason, updated_at FROM urge_pause');
  const putDeadline = database.prepare(`
    INSERT INTO urge_deadline (id,deadline,note,updated_at) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET deadline=excluded.deadline, note=excluded.note, updated_at=excluded.updated_at
  `);
  const putPause = database.prepare(`
    INSERT INTO urge_pause (id,site,until,reason,updated_at) VALUES (?,?,?,?,?)
    ON CONFLICT(id,site) DO UPDATE SET until=excluded.until, reason=excluded.reason, updated_at=excluded.updated_at
  `);
  const deletePause = database.prepare('DELETE FROM urge_pause WHERE id=? AND site=?');

  function current(id) {
    findNotice(id);
    const row = caseQuery.get(id);
    if (!row) return freshCase(id);
    const loaded = JSON.parse(row.payload);
    if (loaded.id !== id || loaded.sequence !== row.seq || stateOf(loaded) !== row.stage) {
      throw new Error('账本状态与演练序号不一致');
    }
    return loaded;
  }

  function perform(name, id, input) {
    object(input, '办理请求');
    requireFact(Object.hasOwn(actions, name), 'action', '未知办理入口', 404);
    const notice = findNotice(id);
    const request = identifier(input.request, '办理编号');
    const identity = digest(name, id, input);
    database.exec('BEGIN IMMEDIATE');
    try {
      const receipt = getReceipt.get(request);
      if (receipt) {
        requireFact(receipt.digest === identity, 'request-conflict', '此办理编号已用于其他请求', 409);
        database.exec('COMMIT');
        return { ...JSON.parse(receipt.payload), repeated: true };
      }
      const record = current(id);
      const value = actions[name](record, notice, input, clock().toISOString());
      const sequence = ++record.sequence;
      const result = { id, name, sequence, value };
      update.run(id, stateOf(record), sequence, JSON.stringify(record));
      createReceipt.run(request, id, identity, JSON.stringify(result));
      database.exec('COMMIT');
      return { ...result, repeated: false };
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    current,
    perform,
    stages() {
      return Object.fromEntries(stages.all().map(row => [row.id, row.stage]));
    },
    dutySettings() {
      return {
        deadlines: Object.fromEntries(listDeadlines.all().map(row => [row.id, {
          at: row.deadline, note: row.note, updatedAt: row.updated_at,
        }])),
        pauses: Object.fromEntries(listPauses.all().map(row => [row.id + ':' + row.site, {
          until: row.until, reason: row.reason, updatedAt: row.updated_at,
        }])),
      };
    },
    upsertDeadline(id, value) {
      putDeadline.run(id, value.deadline, value.note, value.updatedAt);
      return value;
    },
    upsertPause(id, site, value) {
      putPause.run(id, site, value.until, value.reason, value.updatedAt);
      return value;
    },
    deletePause(id, site) {
      return deletePause.run(id, site).changes > 0;
    },
    close() {
      database.close();
    },
  };
}
