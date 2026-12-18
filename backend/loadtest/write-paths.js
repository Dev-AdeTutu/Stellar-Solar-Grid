/**
 * k6 load test for write paths: meter registration, payments, usage updates (#840).
 *
 * SCENARIO selects the concurrency tier: 100 | 500 | 1000 virtual users.
 *   k6 run -e SCENARIO=100  backend/loadtest/write-paths.js
 *   k6 run -e SCENARIO=1000 -e BASE_URL=https://staging.example.com backend/loadtest/write-paths.js
 *
 * Without a funded contract the endpoints may answer 4xx (validation / auth /
 * on-chain rejection); that is still a handled response. Only 5xx, timeouts
 * and connection failures count as errors.
 */
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend, Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3001';
const VUS = parseInt(__ENV.SCENARIO || '100', 10);

const registerDuration = new Trend('register_duration', true);
const paymentDuration = new Trend('payment_duration', true);
const usageDuration = new Trend('usage_duration', true);
const batchUsageDuration = new Trend('batch_usage_duration', true);
const errorRate = new Rate('errors');
const batchErrorRate = new Rate('batch_errors');
const requests = new Counter('requests_total');
const batchRequests = new Counter('batch_requests_total');

const BATCH_VUS = 200;
const BATCH_SIZE = 50;

const ramp = (exec) => ({
  executor: 'ramping-vus',
  startVUs: 0,
  stages: [
    { duration: '30s', target: Math.ceil(VUS / 3) },
    { duration: '1m', target: Math.ceil(VUS / 3) },
    { duration: '15s', target: 0 },
  ],
  exec,
});

export const options = {
  scenarios: {
    register: ramp('registerMeter'),
    payments: ramp('makePayment'),
    usage: ramp('updateUsage'),
    batch_usage: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: BATCH_VUS },
        { duration: '1m', target: BATCH_VUS },
        { duration: '15s', target: 0 },
      ],
      exec: 'batchUpdateUsage',
    },
  },
  thresholds: {
    register_duration: ['p(95)<1500'],
    payment_duration: ['p(95)<1500'],
    usage_duration: ['p(95)<500'],
    batch_usage_duration: ['p(95)<2000'],
    errors: ['rate<0.01'],
    batch_errors: ['rate<0.01'],
    http_reqs: ['rate>10'],
  },
};

const headers = { 'Content-Type': 'application/json' };
const meterId = () => `LOAD-${__VU}-${__ITER}`;

function record(res, trend) {
  trend.add(res.timings.duration);
  requests.add(1);
  const ok = check(res, { 'no server error': (r) => r.status > 0 && r.status < 500 });
  errorRate.add(!ok);
  sleep(1);
}

export function registerMeter() {
  const res = http.post(`${BASE_URL}/api/meters`, JSON.stringify({ meter_id: meterId(), owner: __ENV.OWNER || 'GLOADTEST' }), { headers });
  record(res, registerDuration);
}

export function makePayment() {
  const res = http.post(`${BASE_URL}/api/payments`, JSON.stringify({ meter_id: meterId(), amount: 1_000_000, plan: 'Daily' }), { headers });
  record(res, paymentDuration);
}

export function updateUsage() {
  const res = http.post(`${BASE_URL}/api/usage`, JSON.stringify({ meter_id: meterId(), units: 10, cost: 100 }), { headers });
  record(res, usageDuration);
}

export function batchUpdateUsage() {
  const updates = [];
  for (let i = 0; i < BATCH_SIZE; i++) {
    updates.push({ meter_id: `${meterId()}-${i}`, units: 10, cost: 100 });
  }
  const res = http.post(`${BASE_URL}/api/usage/batch`, JSON.stringify({ updates }), { headers });
  batchUsageDuration.add(res.timings.duration);
  batchRequests.add(1);
  const ok = check(res, { 'no server error': (r) => r.status > 0 && r.status < 500 });
  batchErrorRate.add(!ok);
  sleep(1);
}

function fmt(n, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : 'n/a';
}

export function handleSummary(data) {
  const m = data.metrics;
  const duration = data.state.testRunDurationMs / 1000;
  const reqs = m.batch_requests_total ? m.batch_requests_total.values.count : 0;
  const errors = m.batch_errors ? Math.round((m.batch_errors.values.rate || 0) * reqs) : 0;
  const dur = m.batch_usage_duration ? m.batch_usage_duration.values : {};
  const throughput = duration > 0 ? reqs / duration : 0;

  const rows = [
    ['Metric', 'Value'],
    ['Throughput (req/s)', fmt(throughput)],
    ['p50 latency (ms)', fmt(dur['p(50)'])],
    ['p95 latency (ms)', fmt(dur['p(95)'])],
    ['p99 latency (ms)', fmt(dur['p(99)'])],
    ['Error count', String(errors)],
  ];
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(widths[i])).join(' | ');
  const table = [line(rows[0]), widths.map((w) => '-'.repeat(w)).join('-+-'), ...rows.slice(1).map(line)].join('\n');

  return {
    stdout: `\nbatch_update_usage summary (${BATCH_VUS} VUs, ${BATCH_SIZE} meters/batch)\n${table}\n`,
  };
}
