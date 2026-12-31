const LATENCY_BUCKETS_SECONDS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5] as const;

interface Histogram {
  /** Requests per bucket, not cumulative. Slower requests only reach count. */
  buckets: number[];
  sum: number;
  count: number;
}

function label(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

/** In memory and per process: values reset on restart, as scrapers expect. */
export class Metrics {
  readonly #requests = new Map<string, number>();
  readonly #latency = new Map<string, Histogram>();

  /** Pass the route pattern, never the raw URL, to keep the label set bounded. */
  observe(route: string, status: number, seconds: number): void {
    const labels = `route="${label(route)}",status="${status}"`;
    this.#requests.set(labels, (this.#requests.get(labels) ?? 0) + 1);

    let histogram = this.#latency.get(route);
    if (!histogram) {
      histogram = { buckets: LATENCY_BUCKETS_SECONDS.map(() => 0), sum: 0, count: 0 };
      this.#latency.set(route, histogram);
    }
    histogram.sum += seconds;
    histogram.count += 1;
    const index = LATENCY_BUCKETS_SECONDS.findIndex((limit) => seconds <= limit);
    if (index !== -1) histogram.buckets[index] = (histogram.buckets[index] ?? 0) + 1;
  }

  render(): string {
    const lines = [
      '# HELP http_requests_total Finished HTTP requests.',
      '# TYPE http_requests_total counter',
    ];
    for (const [labels, count] of this.#requests) {
      lines.push(`http_requests_total{${labels}} ${count}`);
    }
    lines.push(
      '# HELP http_request_duration_seconds HTTP request latency.',
      '# TYPE http_request_duration_seconds histogram',
    );
    for (const [route, { buckets, sum, count }] of this.#latency) {
      const name = `route="${label(route)}"`;
      let cumulative = 0;
      LATENCY_BUCKETS_SECONDS.forEach((limit, index) => {
        cumulative += buckets[index] ?? 0;
        lines.push(`http_request_duration_seconds_bucket{${name},le="${limit}"} ${cumulative}`);
      });
      lines.push(
        `http_request_duration_seconds_bucket{${name},le="+Inf"} ${count}`,
        `http_request_duration_seconds_sum{${name}} ${sum}`,
        `http_request_duration_seconds_count{${name}} ${count}`,
      );
    }
    return `${lines.join('\n')}\n`;
  }
}
