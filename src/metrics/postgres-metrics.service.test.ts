import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { getMetricInstruments } from '../metrics';
import { PostgresMetricsService } from './postgres-metrics.service';

// Checked by TypeScript without requiring pg at runtime.
function checkPgPoolCompatibility(pool: import('pg').Pool): void {
  new PostgresMetricsService().instrumentPool(pool);
}

const instruments = getMetricInstruments();
let count: ReturnType<typeof spyOn>;
let duration: ReturnType<typeof spyOn>;
beforeEach(() => {
  count = spyOn(instruments.dbQueriesTotal, 'add').mockImplementation(() => {});
  duration = spyOn(instruments.dbQueryDurationSeconds, 'record').mockImplementation(() => {});
});
afterEach(() => { count.mockRestore(); duration.mockRestore(); });

function setup(query: (...args: any[]) => any, event = 'connect') {
  const pool = new EventEmitter();
  const client = { query };
  new PostgresMetricsService().instrumentPool(pool);
  pool.emit(event, client);
  return { pool, client };
}

test('Promise result, arguments, receiver and completion timing are preserved', async () => {
  let resolve!: (result: object) => void;
  const result = { rows: [] };
  const values = ['private@example.com'];
  const { client } = setup(function (this: unknown, sql, params) {
    expect(this).toBe(client);
    expect(sql).toBe('SELECT * FROM users WHERE email = $1');
    expect(params).toBe(values);
    return new Promise(r => { resolve = r; });
  });
  const pending = client.query('SELECT * FROM users WHERE email = $1', values);
  expect(count).not.toHaveBeenCalled();
  resolve(result);
  expect(await pending).toBe(result);
  expect(count).toHaveBeenCalledTimes(1);
  expect(count).toHaveBeenCalledWith(1, { operation: 'select', model: 'users' });
  expect(duration).toHaveBeenCalledTimes(1);
  expect(duration.mock.calls[0]![0]).toBeGreaterThanOrEqual(0);
});

test('rejections and synchronous throws preserve the original error', async () => {
  const error = new Error('database failed');
  const rejected = setup(() => Promise.reject(error)).client;
  await expect(rejected.query('DELETE FROM users')).rejects.toBe(error);
  const thrown = setup(() => { throw error; }).client;
  expect(() => thrown.query('UPDATE users SET name = $1', ['secret'])).toThrow(error);
  expect(count).toHaveBeenCalledTimes(2);
  expect(duration).toHaveBeenCalledTimes(2);
});

test('prepared Promise query config is passed through intact', async () => {
  const config = { name: 'find-user', text: 'SELECT * FROM users WHERE email = $1', values: ['secret'] };
  const result = { rows: [] };
  const { client } = setup((received) => {
    expect(received).toBe(config);
    return Promise.resolve(result);
  });
  expect(await client.query(config)).toBe(result);
  expect(count).toHaveBeenCalledWith(1, { operation: 'select', model: 'users' });
});

test.each([false, true])('callback success/error preserves callback receiver and return (error=%s)', (fail) => {
  const error = fail ? new Error('failure') : null;
  const result = { rows: [] };
  const callbackReceiver = {};
  const sentinel = {};
  let complete!: () => void;
  const { client } = setup((...args) => {
    const callback = args.at(-1);
    complete = () => callback.call(callbackReceiver, error, result);
    return sentinel;
  });
  let called = 0;
  expect(client.query('SELECT * FROM users', [], function (this: unknown, err: unknown, res: unknown) {
    called++;
    expect(this).toBe(callbackReceiver);
    expect(err).toBe(error);
    expect(res).toBe(result);
    expect(count).toHaveBeenCalledTimes(1);
  })).toBe(sentinel);
  expect(count).not.toHaveBeenCalled();
  complete();
  expect(called).toBe(1);
  expect(duration).toHaveBeenCalledTimes(1);
});

test('query-config callback is wrapped without mutating reusable config', () => {
  const config = { text: 'INSERT INTO users VALUES ($1)', values: ['secret'], callback: () => {} };
  const callback = config.callback;
  const { client } = setup((received) => {
    expect(received).not.toBe(config);
    expect(received.values).toBe(config.values);
    received.callback(null, { rows: [] });
  });
  client.query(config);
  expect(config.callback).toBe(callback);
  expect(count).toHaveBeenCalledTimes(1);
  expect(count).toHaveBeenCalledWith(1, { operation: 'insert', model: 'users' });
});

test('registration across services, connect/acquire and pool delegation counts once', async () => {
  const { pool, client } = setup(() => Promise.resolve({ rows: [] }));
  const wrapped = client.query;
  new PostgresMetricsService().instrumentPool(pool);
  pool.emit('acquire', client);
  expect(client.query).toBe(wrapped);
  const poolQuery = (...args: any[]) => client.query(...args);
  await poolQuery('SELECT * FROM users');
  expect(count).toHaveBeenCalledTimes(1);
  expect(pool.listenerCount('connect')).toBe(1);
  expect(pool.listenerCount('acquire')).toBe(1);
});

test('acquire instruments existing idle clients and every transaction statement', async () => {
  const { client } = setup(() => Promise.resolve({ rows: [] }), 'acquire');
  for (const sql of ['BEGIN', 'SELECT * FROM users', 'SAVEPOINT one', 'ROLLBACK TO one', 'COMMIT']) await client.query(sql);
  expect(count).toHaveBeenCalledTimes(5);
  expect(duration).toHaveBeenCalledTimes(5);
});

test('metrics failures do not change results, callbacks or errors', async () => {
  count.mockImplementation(() => { throw new Error('counter unavailable'); });
  duration.mockImplementation(() => { throw new Error('histogram unavailable'); });
  const result = { rows: [] };
  expect(await setup(() => Promise.resolve(result)).client.query('SELECT 1')).toBe(result);
  const error = new Error('original');
  await expect(setup(() => Promise.reject(error)).client.query('SELECT 1')).rejects.toBe(error);
  let called = false;
  setup((_, cb) => cb(null, result)).client.query('SELECT 1', () => { called = true; });
  expect(called).toBe(true);
  expect(duration).toHaveBeenCalledTimes(3);
});

test('application callback exceptions propagate and do not double count', () => {
  const error = new Error('application callback');
  const { client } = setup((_, cb) => cb(null, {}));
  expect(() => client.query('SELECT 1', () => { throw error; })).toThrow(error);
  expect(count).toHaveBeenCalledTimes(1);
});

test('custom Submittable objects and read-only clients are left usable', () => {
  const custom = { submit() {}, text: 'SELECT 1' };
  const { client } = setup((received) => { expect(received).toBe(custom); return custom; });
  expect(client.query(custom)).toBe(custom);
  const pool = new EventEmitter();
  new PostgresMetricsService().instrumentPool(pool);
  const frozen = Object.freeze({ query: () => 42 });
  expect(() => pool.emit('connect', frozen)).not.toThrow();
  expect(frozen.query()).toBe(42);
  expect(count).not.toHaveBeenCalled();
});
