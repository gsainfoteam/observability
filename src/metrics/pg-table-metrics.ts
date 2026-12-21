import type { Span } from '@opentelemetry/api';
import { getMetricInstruments } from '../metrics';
import { extractQueryLabels } from './query-labels';

export function createPgTableMetricsHooks() {
  const { dbQueriesTotal, dbQueryDurationSeconds } = getMetricInstruments();
  const pending = new WeakMap<Span, { labels: ReturnType<typeof extractQueryLabels>; start: number }>();

  return {
    requestHook(span: Span, { query }: { query: { text: string } }) {
      const start = performance.now();
      const labels = extractQueryLabels(query.text);
      dbQueriesTotal.add(1, labels);
      pending.set(span, { labels, start });
    },
    // The pg response hook runs only for successful queries.
    responseHook(span: Span) {
      const query = pending.get(span);
      if (!query) return;
      pending.delete(span);
      dbQueryDurationSeconds.record((performance.now() - query.start) / 1000, query.labels);
    },
  };
}
