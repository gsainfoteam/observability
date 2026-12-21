import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';

async function collect(mode: 'metrics' | 'database') {
  const fixture = fileURLToPath(new URL('../../tests/fixtures/db-metrics.ts', import.meta.url));
  const child = Bun.spawn([process.execPath, fixture, mode], { stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
  ]);
  if (code !== 0) throw new Error(`DB metrics fixture failed (${code}): ${stderr}`);
  return JSON.parse(stdout) as { metrics: any[]; prometheus: string };
}

test('Prisma and PostgreSQL share the same exported instruments, labels and buckets', async () => {
  const { metrics, prometheus } = await collect('metrics');
  const counter = metrics.find(m => m.descriptor.name === 'db_queries_total');
  const histogram = metrics.find(m => m.descriptor.name === 'db_query_duration_seconds');
  expect(counter.dataPoints).toHaveLength(1);
  expect(counter.dataPoints[0].attributes).toEqual({ operation: 'select', model: 'User' });
  expect(counter.dataPoints[0].value).toBe(2);
  expect(histogram.dataPoints[0].value.count).toBe(2);
  expect(histogram.dataPoints[0].value.sum).toBeGreaterThanOrEqual(0.012);
  expect(histogram.dataPoints[0].value.buckets.boundaries).toEqual([0.001, 0.005, 0.01, 0.03, 0.05, 0.1, 0.3, 1, 3, 5, 10]);
  expect(prometheus).toContain('db_queries_total{');
  for (const suffix of ['bucket', 'sum', 'count']) expect(prometheus).toContain(`db_query_duration_seconds_${suffix}{`);
  expect(prometheus).not.toContain('private@example.com');
}, 60_000);

test.skipIf(!process.env.POSTGRES_TEST_URL)('real pg Pool + Drizzle: callbacks, failures, commit and rollback count once', async () => {
  const { metrics, prometheus } = await collect('database');
  const counter = metrics.find(m => m.descriptor.name === 'db_queries_total');
  const points = counter.dataPoints;
  const value = (operation: string, model: string) => points.find((p: any) => p.attributes.operation === operation && p.attributes.model === model)?.value ?? 0;
  expect(value('select', 'pgb113_metrics')).toBe(2);
  expect(value('select', 'pgb113_missing')).toBe(2);
  expect(value('insert', 'pgb113_metrics')).toBe(1);
  expect(value('update', 'pgb113_metrics')).toBe(1);
  expect(value('delete', 'pgb113_metrics')).toBe(1);
  // CREATE, BEGIN/COMMIT, BEGIN/ROLLBACK.
  expect(value('other', 'unknown')).toBe(5);
  expect(points.reduce((sum: number, p: any) => sum + p.value, 0)).toBe(12);
  const histogram = metrics.find(m => m.descriptor.name === 'db_query_duration_seconds');
  expect(histogram.dataPoints.reduce((sum: number, p: any) => sum + p.value.count, 0)).toBe(12);
  expect(prometheus).not.toContain('private@example.com');
  expect(prometheus).not.toContain('changed@example.com');
}, 60_000);
