// Run in a separate process: OpenTelemetry and initializeMetrics are singletons.
import { EventEmitter } from 'node:events';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { PrometheusExporter, PrometheusSerializer } from '@opentelemetry/exporter-prometheus';
import { initializeMetrics } from '../../src/metrics';
import { PostgresMetricsService } from '../../src/metrics/postgres-metrics.service';
import { PrismaMetricsService } from '../../src/metrics/prisma-metrics.service';

const exporter = new PrometheusExporter({ preventServerStart: true });
const sdk = new NodeSDK({ autoDetectResources: false, metricReader: exporter, instrumentations: [] });
await sdk.start();
initializeMetrics('db-metrics-test');

try {
  if (process.argv[2] === 'database') {
    // Optional dependencies: only loaded for an explicitly requested real DB test.
    const pgPackage = 'pg';
    const drizzlePackage = 'drizzle-orm/node-postgres';
    const sqlPackage = 'drizzle-orm';
    const { Pool } = await import(pgPackage);
    const { drizzle } = await import(drizzlePackage);
    const { sql } = await import(sqlPackage);
    const pool = new Pool({ connectionString: process.env.POSTGRES_TEST_URL, max: 1, connectionTimeoutMillis: 5000 });
    try {
      // Construct the idle connection before registration to cover acquire as well.
      const idle = await pool.connect();
      idle.release();
      const service = new PostgresMetricsService();
      service.instrumentPool(pool);
      new PostgresMetricsService().instrumentPool(pool);
      // Temporary table stays on this test's single connection and disappears on close.
      await pool.query('CREATE TEMP TABLE pgb113_metrics (id int, email text)');
      const db = drizzle(pool);
      await db.execute(sql`INSERT INTO pgb113_metrics VALUES (${1}, ${'private@example.com'})`);
      await db.execute(sql`SELECT * FROM pgb113_metrics WHERE email = ${'private@example.com'}`);
      await new Promise<void>((resolve, reject) => {
        pool.query('SELECT * FROM pgb113_metrics', (err: unknown) => err ? reject(err) : resolve());
      });
      await new Promise<void>((resolve, reject) => {
        pool.query('SELECT * FROM pgb113_missing', (err: unknown) => err ? resolve() : reject(new Error('Expected failure')));
      });
      try {
        await pool.query('SELECT * FROM pgb113_missing');
        throw new Error('Expected database rejection');
      } catch (error: any) {
        if (error.code !== '42P01') throw error;
      }
      await db.transaction(async (tx: any) => {
        await tx.execute(sql`UPDATE pgb113_metrics SET email = ${'changed@example.com'} WHERE id = ${1}`);
      });
      try {
        await db.transaction(async (tx: any) => {
          await tx.execute(sql`DELETE FROM pgb113_metrics WHERE id = ${1}`);
          throw new Error('rollback test');
        });
      } catch (error: any) {
        if (error.message !== 'rollback test') throw error;
      }
    } finally { await pool.end(); }
  } else {
    const pool = new EventEmitter();
    const client = { query: async (_sql: string) => ({ rows: [] }) };
    new PostgresMetricsService().instrumentPool(pool);
    pool.emit('connect', client);
    pool.emit('acquire', client);
    await client.query('SELECT * FROM "public"."User" WHERE email = $1');
    new PrismaMetricsService().getMetricsMiddleware()({
      timestamp: new Date(), query: 'SELECT * FROM "public"."User" WHERE email = $1',
      params: '["private@example.com"]', duration: 12, target: 'test',
    });
  }
  const { resourceMetrics, errors } = await exporter.collect();
  if (errors.length) throw new Error('Metric collection failed');
  console.log(JSON.stringify({
    metrics: resourceMetrics.scopeMetrics.flatMap(scope => scope.metrics),
    prometheus: new PrometheusSerializer().serialize(resourceMetrics),
  }));
} finally { await sdk.shutdown(); }
