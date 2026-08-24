import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';

// Metrics
const successCount = new Counter('holds_succeeded');
const conflictCount = new Counter('holds_conflicted_409');
const errorCount = new Counter('holds_unexpected_errors');

export const options = {
  scenarios: {
    contention_test: {
      executor: 'per-vu-iterations',
      vus: 50,
      iterations: 1,
      maxDuration: '10s',
    },
  },
};

const BASE_URL = __ENV.API_URL || 'http://localhost:4000';
const SHOW_ID = __ENV.SHOW_ID || 'SHOW_ID_HERE';
const SHOW_SEAT_ID = __ENV.SHOW_SEAT_ID || 'SHOW_SEAT_ID_HERE';
const JWT_TOKEN = __ENV.JWT_TOKEN || 'JWT_TOKEN_HERE';

export default function () {
  const url = `${BASE_URL}/api/holds`;
  const payload = JSON.stringify({
    showId: SHOW_ID,
    showSeatId: SHOW_SEAT_ID,
  });

  const params = {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${JWT_TOKEN}`,
    },
  };

  const res = http.post(url, payload, params);

  if (res.status === 201) {
    successCount.add(1);
    console.log(`[VU ${__VU}] 🟢 WON THE SEAT! Hold acquired.`);
  } else if (res.status === 409) {
    conflictCount.add(1);
  } else {
    errorCount.add(1);
    console.error(`[VU ${__VU}] ❌ Unexpected status: ${res.status}, body: ${res.body}`);
  }

  check(res, {
    'status is 201 (winner) or 409 (conflict)': (r) => r.status === 201 || r.status === 409,
  });
}
