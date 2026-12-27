// In-process metrics (P48) for apps/api and apps/worker: counters, gauges and histograms with a
// fixed set of names, rendered in the Prometheus text format. No dependency and no network: the
// API serves them at GET /metrics (behind METRICS_TOKEN), the worker writes them to its log.
// Label values come from code (route patterns, status classes, queue names), never from user
// input, so the number of series stays small and no personal data is kept.
import { requestLatencyBucketsMillis } from '@livetables/contracts';

export type MetricType = 'counter' | 'gauge' | 'histogram';
export type Labels = Readonly<Record<string, string>>;

export interface MetricDefinition {
  readonly name: string;
  readonly help: string;
  readonly type: MetricType;
  /** Histogram bucket upper bounds, ascending; requestLatencyBucketsMillis by default. */
  readonly buckets?: readonly number[];
}

/** The metrics of this service (both processes use a subset). */
export const METRICS = {
  requestDuration: {
    name: 'http_request_duration_ms',
    help: 'API request latency in milliseconds, by method, route pattern and status class.',
    type: 'histogram',
  },
  responses: {
    name: 'http_responses_total',
    help: 'API responses by status class (2xx, 3xx, 4xx, 5xx).',
    type: 'counter',
  },
  upstreamRequests: {
    name: 'upstream_requests_total',
    help: 'Calls to external services (http: the REST GET proxy, ai: the AI provider, email: the email provider) by outcome (ok, error).',
    type: 'counter',
  },
  errorsCaptured: {
    name: 'errors_captured_total',
    help: 'Errors reported to error tracking, by source (api, web, worker).',
    type: 'counter',
  },
  queueDepth: {
    name: 'worker_queue_depth',
    help: 'Jobs in a worker queue, by queue and state (queued, active, failed).',
    type: 'gauge',
  },
  jobFailures: {
    name: 'worker_job_failures_total',
    help: 'Worker jobs that failed, by queue.',
    type: 'counter',
  },
} as const satisfies Readonly<Record<string, MetricDefinition>>;

export interface HistogramValue {
  readonly buckets: readonly number[];
  /** Observations at or below each bucket bound (cumulative), then +Inf. */
  readonly counts: readonly number[];
  readonly sum: number;
  readonly count: number;
}

export interface Series<V> {
  readonly labels: Labels;
  readonly value: V;
}

export interface MetricSnapshot {
  readonly definition: MetricDefinition;
  readonly series: readonly Series<number | HistogramValue>[];
}

export interface Metrics {
  /** Adds `by` (1 by default) to a counter. */
  increment(definition: MetricDefinition, labels?: Labels, by?: number): void;
  /** Sets a gauge. */
  set(definition: MetricDefinition, value: number, labels?: Labels): void;
  /** Records one observation of a histogram. */
  observe(definition: MetricDefinition, value: number, labels?: Labels): void;
  /** The current value of a counter or gauge series (0 when it has none). */
  value(definition: MetricDefinition, labels?: Labels): number;
  snapshot(): readonly MetricSnapshot[];
  /** Every metric in the Prometheus text exposition format (version 0.0.4). */
  render(): string;
}

const keyOf = (labels: Labels): string =>
  JSON.stringify(Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

const escapeLabel = (value: string): string =>
  value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');

const labelText = (labels: Labels, extra: Labels = {}): string => {
  const all = Object.entries({ ...labels, ...extra });
  return all.length === 0
    ? ''
    : `{${all.map(([name, value]) => `${name}="${escapeLabel(value)}"`).join(',')}}`;
};

const numberText = (value: number): string =>
  Number.isFinite(value) ? String(value) : value > 0 ? '+Inf' : '-Inf';

interface MetricState {
  readonly definition: MetricDefinition;
  readonly series: Map<string, { labels: Labels; value: number | MutableHistogram }>;
}

interface MutableHistogram {
  readonly buckets: readonly number[];
  readonly counts: number[];
  sum: number;
  count: number;
}

/** A metrics registry. Only the definitions given (METRICS by default) may be used. */
export const createMetrics = (
  definitions: readonly MetricDefinition[] = Object.values(METRICS),
): Metrics => {
  const states = new Map<string, MetricState>(
    definitions.map((definition) => [definition.name, { definition, series: new Map() }]),
  );

  const stateOf = (definition: MetricDefinition, type: MetricType): MetricState => {
    const state = states.get(definition.name);
    if (state === undefined || state.definition.type !== type) {
      throw new Error(`unknown ${type} metric: ${definition.name}`);
    }
    return state;
  };

  const numeric = (state: MetricState, labels: Labels) => {
    const key = keyOf(labels);
    const found = state.series.get(key);
    if (found !== undefined) return found;
    const created = { labels: { ...labels }, value: 0 };
    state.series.set(key, created);
    return created;
  };

  return {
    increment: (definition, labels = {}, by = 1) => {
      if (!Number.isFinite(by) || by < 0) throw new RangeError('a counter only goes up');
      const series = numeric(stateOf(definition, 'counter'), labels);
      if (typeof series.value === 'number') series.value += by;
    },
    set: (definition, value, labels = {}) => {
      numeric(stateOf(definition, 'gauge'), labels).value = value;
    },
    observe: (definition, value, labels = {}) => {
      const state = stateOf(definition, 'histogram');
      const key = keyOf(labels);
      let series = state.series.get(key);
      if (series === undefined) {
        const buckets = definition.buckets ?? requestLatencyBucketsMillis;
        series = {
          labels: { ...labels },
          value: { buckets, counts: buckets.map(() => 0), sum: 0, count: 0 },
        };
        state.series.set(key, series);
      }
      const histogram = series.value;
      if (typeof histogram === 'number') return;
      histogram.buckets.forEach((bound, index) => {
        if (value <= bound) histogram.counts[index] = (histogram.counts[index] ?? 0) + 1;
      });
      histogram.sum += value;
      histogram.count += 1;
    },
    value: (definition, labels = {}) => {
      const series = states.get(definition.name)?.series.get(keyOf(labels));
      return typeof series?.value === 'number' ? series.value : 0;
    },
    snapshot: () =>
      [...states.values()].map((state) => ({
        definition: state.definition,
        series: [...state.series.values()].map(({ labels, value }) => ({
          labels,
          value:
            typeof value === 'number'
              ? value
              : {
                  buckets: value.buckets,
                  counts: [...value.counts, value.count],
                  sum: value.sum,
                  count: value.count,
                },
        })),
      })),
    render: () => {
      const lines: string[] = [];
      for (const { definition, series } of states.values()) {
        lines.push(`# HELP ${definition.name} ${definition.help}`);
        lines.push(`# TYPE ${definition.name} ${definition.type}`);
        for (const { labels, value } of series.values()) {
          if (typeof value === 'number') {
            lines.push(`${definition.name}${labelText(labels)} ${numberText(value)}`);
            continue;
          }
          value.buckets.forEach((bound, index) => {
            lines.push(
              `${definition.name}_bucket${labelText(labels, { le: String(bound) })} ${String(value.counts[index] ?? 0)}`,
            );
          });
          lines.push(
            `${definition.name}_bucket${labelText(labels, { le: '+Inf' })} ${String(value.count)}`,
          );
          lines.push(`${definition.name}_sum${labelText(labels)} ${numberText(value.sum)}`);
          lines.push(`${definition.name}_count${labelText(labels)} ${String(value.count)}`);
        }
      }
      return `${lines.join('\n')}\n`;
    },
  };
};

/** "2xx", "3xx", "4xx" or "5xx". */
export const statusClassOf = (status: number): string => `${String(Math.floor(status / 100))}xx`;

/** The share of `upstream`'s calls that failed (0 without calls). */
export const upstreamErrorRate = (metrics: Metrics, upstream: string): number => {
  const ok = metrics.value(METRICS.upstreamRequests, { upstream, outcome: 'ok' });
  const errors = metrics.value(METRICS.upstreamRequests, { upstream, outcome: 'error' });
  return ok + errors === 0 ? 0 : errors / (ok + errors);
};
