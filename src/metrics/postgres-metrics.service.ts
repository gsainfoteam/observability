import { Injectable } from '@nestjs/common';
import { getMetricInstruments } from '../metrics';
import { extractQueryLabels } from './query-labels';

// Structural types keep pg optional for Prisma-only consumers.
type QueryClient = { query: (...args: any[]) => any };
export interface PostgresMetricsPool {
  on(event: 'connect' | 'acquire', listener: (client: QueryClient) => void): unknown;
}

const pools = new WeakSet<PostgresMetricsPool>();
const clients = new WeakSet<QueryClient>();

function instrumentClient(client: QueryClient): void {
  if (clients.has(client)) return;
  const original = client.query;
  client.query = function (this: QueryClient, ...args: any[]) {
    const config = args[0];
    // Custom Submittable/stream objects own their lifecycle; preserve them intact.
    if (config && typeof config.submit === 'function') {
      return original.apply(this, args);
    }
    const start = process.hrtime.bigint();
    let labels = { operation: 'other', model: 'unknown' };
    try {
      labels = extractQueryLabels(typeof config === 'string' ? config : config?.text ?? '');
    } catch {
      // Telemetry must never prevent a query.
    }
    let recorded = false;
    const finish = () => {
      if (recorded) return;
      recorded = true;
      try {
        const duration = Number(process.hrtime.bigint() - start) / 1e9;
        const { dbQueriesTotal, dbQueryDurationSeconds } = getMetricInstruments();
        try {
          dbQueriesTotal.add(1, labels);
        } catch { /* best effort */ }
        try {
          dbQueryDurationSeconds.record(duration, labels);
        } catch { /* best effort */ }
      } catch { /* best effort */ }
    };
    const last = args.length - 1;
    const callback = typeof args[last] === 'function' ? args[last] : config?.callback;
    if (typeof callback === 'function') {
      const wrapped = function (this: unknown, ...values: any[]) {
        finish();
        return callback.apply(this, values);
      };
      if (typeof args[last] === 'function') {
        args[last] = wrapped;
      } else {
        args[0] = { ...config, callback: wrapped };
      }
    }
    try {
      const result = original.apply(this, args);
      if (typeof callback !== 'function' && result && typeof result.then === 'function') {
        return result.then(
          (value: unknown) => {
            finish();
            return value;
          },
          (error: unknown) => {
            finish();
            throw error;
          },
        );
      }
      return result;
    } catch (error) {
      finish();
      throw error;
    }
  };
  clients.add(client);
}

@Injectable()
export class PostgresMetricsService {
  /** Register before the first query/checkout. Repeated registration is harmless. */
  instrumentPool(pool: PostgresMetricsPool): void {
    if (pools.has(pool)) return;
    const instrument = (client: QueryClient) => {
      try {
        instrumentClient(client);
      } catch {
        // A read-only client must still work.
      }
    };
    // acquire also covers clients already idle when instrumentation is registered.
    pool.on('connect', instrument);
    pool.on('acquire', instrument);
    pools.add(pool);
  }
}
