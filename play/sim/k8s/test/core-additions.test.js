// Additions to the core that the Kubernetes layer relies on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CpuQuota } from '../../cpu.js';
import { ConnectionPool } from '../../database.js';
import { PassQueue, Scheduler } from '../../scheduler.js';

test('CpuQuota: a process that uses exactly its limit is never paused', () => {
  const quota = new CpuQuota(1);
  let t = 0;
  for (let i = 0; i < 1000; i++) t = quota.run(t, 5);
  assert.ok(Math.abs(t - 5000) < 1e-6, `finished at ${t}`);
  assert.equal(quota.throttledPeriods, 0);
});

test('CpuQuota: half a core takes twice as long and is throttled every period', () => {
  const quota = new CpuQuota(0.5);
  let t = 0;
  for (let i = 0; i < 200; i++) t = quota.run(t, 5);
  assert.ok(t >= 1950 - 1e-6 && t <= 2000 + 1e-6, `finished at ${t}`);
  assert.ok(quota.throttledPeriods >= 19);
});

test('PassQueue: I/O that arrives during a pass waits for the next one', () => {
  const queue = new PassQueue();
  queue.push('a');
  queue.push('b');
  assert.equal(queue.shift(), 'a');
  queue.push('io', true);
  queue.push('c');
  assert.deepEqual([queue.shift(), queue.shift(), queue.shift()], ['b', 'c', 'io']);
  assert.equal(queue.length, 0);
});

test('ConnectionPool with onWake: a newcomer can overtake the woken waiter, without it the order is strict', () => {
  const make = (onWake) => {
    const granted = [];
    const pool = new ConnectionPool(new Scheduler(), {
      size: 1, maxOverflow: 0, timeoutMs: 30000, backend: { connect: () => true, disconnect() {} },
      onGrant: (req) => granted.push(req), onTimeout() {}, onWake,
    });
    assert.equal(pool.acquire('first'), 'ok');
    assert.equal(pool.acquire('second'), 'wait');
    pool.release();
    return { pool, granted };
  };
  const strict = make(null);
  assert.deepEqual(strict.granted, ['second']);
  assert.equal(strict.pool.acquire('newcomer'), 'wait');

  const woken = [];
  const { pool } = make((req) => woken.push(req));
  assert.deepEqual(woken, ['second']);
  assert.equal(pool.acquire('newcomer'), 'ok');
  assert.equal(pool.acquire('second'), 'wait');
  pool.release();
  assert.equal(pool.acquire('second'), 'ok');
});
