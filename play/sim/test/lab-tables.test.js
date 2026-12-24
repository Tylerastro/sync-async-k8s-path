// 實測 numbers against the cell they were copied from. The search for a number anywhere in the README (calibration.test.js)
// does not notice two swapped rows; this does.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MISSIONS } from '../../missions/index.js';
import { REPORT_ROWS } from '../calibration-report.js';
import { MEASURED } from '../index.js';
import { K8S_MEASURED } from '../k8s/index.js';
import { readCell } from './lab-tables.js';

/** `<run>.<key>` -> where it stands. `pick` chooses among the numbers of the cell; default: all of them. */
const cells = new Map();
const put = (run, row, columns) => {
  for (const [key, [column, ...pick]] of Object.entries(columns)) cells.set(`${run}.${key}`, { row, column, pick });
};

for (const users of ['10', '50', '100']) put(`a1_users${users}`, [`${users}`], { rps: ['RPS'], p50Ms: ['p50'], p95Ms: ['p95'], avgMs: ['平均回應時間'] });
for (const [run, row] of [['a2_http', '`HttpUser`'], ['a2_fast', '`FastHttpUser`'], ['a2_fast_p4', '`FastHttpUser` ×']]) {
  put(run, [row], { rps: ['RPS'], p95Ms: ['p95'], attackerCpuPct: ['攻擊機 CPU', 0], cpuPct: ['靶機 CPU', 0], cpuSteadyPct: ['靶機 CPU', 1] });
}
for (const [run, row] of [['a3_async_sleep', 'B '], ['a3_sync_sleep', 'A '], ['a3_cpu', 'C ']]) {
  put(run, [row], { rps: ['主端點 RPS'], p50Ms: ['主端點 p50', 0], p95Ms: ['主端點 p50', 1], cpuPct: ['靶機 CPU', 0], cpuSteadyPct: ['靶機 CPU', 1], probeCount: ['`/healthz` 探針', 0], probeFailures: ['`/healthz` 探針', 1] });
}
for (const users of [50, 100, 200, 400]) {
  for (const [i, kind] of ['async', 'sync'].entries()) put(`a4_${kind}_u${users}`, [`${users}`], { rps: [`${kind} RPS`], p95Ms: [`${kind} p95`], cpuPct: ['靶機 CPU', i] });
}
for (const pool of [10, 20, 50, 100]) {
  for (const [i, kind] of ['async', 'sync'].entries()) put(`a5_${kind}_pool${pool}`, [`${pool}`], { rps: [`${kind} RPS`], p95Ms: [`${kind} p95`], cpuPct: ['靶機 CPU', i] });
}
for (const size of [20, 40, 80, 160]) {
  for (const [i, kind] of ['sync', 'async'].entries()) {
    put(`a6_${kind}_tp${size}`, [`${size}`], { rps: [`${kind} RPS`], p95Ms: [`${kind} p95`], cpuPct: ['靶機 CPU（sync / async，整輪', i], cpuSteadyPct: ['靶機 CPU（sync / async，穩態', i] });
  }
}
for (const layer of ['raw', 'core', 'orm']) {
  for (const [i, kind] of ['async', 'sync'].entries()) put(`a7_${kind}_${layer}`, [layer], { rps: [`${kind} RPS`], cpuPct: ['靶機 CPU', i], cpuPerRequestMs: ['每請求 CPU', i] });
  put(`a7_async_${layer}`, [layer], { avgMs: ['async 平均延遲'], cpuSteadyPct: ['async 穩態 CPU'] });
}
for (const kind of ['async', 'sync']) {
  put(`a8_${kind}`, [kind], { p95Over1sAtSecond: ['p95 第一次', 0], p95Over1sUsers: ['p95 第一次', 1], peakOkRps: ['成功 RPS', 0], memoryLimitAtSecond: ['記憶體到', 0], memoryLimitUsers: ['記憶體到', 1], requests: ['整輪失敗', 1] });
  put(`a8_${kind}`, ['1,000 users'], { rpsAt1000Users: [`${kind} RPS`], p95MsAt1000Users: [`${kind} p95`] });
}
put('a8_async', ['async'], { http500: ['整輪失敗', 0] });
put('a8_sync', ['sync'], { failures: ['整輪失敗', 0], failurePct: ['整輪失敗', 2], containerGoneAtSecond: ['5,000 users', 0] });

for (const [cpu, limit] of [['05', '0.5 核'], ['1', '1 核'], ['2', '2 核']]) {
  for (const [i, kind] of ['async', 'sync'].entries()) {
    put(`b2_${kind}_cpu${cpu}`, [limit], { rpsRuns: [`${kind} RPS`], p95MsRuns: [`${kind} p95`], throttledPct: ['被節流的週期', 2 * i, 2 * i + 1], cpuCores: ['實際用掉的 CPU', 2 * i, 2 * i + 1] });
  }
}
const probes = { ok: ['sync-sleep 成功', 0], sent: ['sync-sleep 成功', 1], probeOk: ['`/healthz` 探針成功', 0], probeSent: ['`/healthz` 探針成功', 1], failurePct: ['全部失敗率'], restarts: ['容器重啟', 0], noReadyPct: ['沒有 Ready Pod', 0] };
put('b3_liveness', ['readiness + liveness'], { ...probes, restartAtSecond: ['容器重啟', 1, 2, 3, 4], resets: ['主端點', 0], refused: ['主端點', 1] });
put('b3_no_liveness', ['只有 readiness'], { ...probes, resets: ['主端點', 1], refused: ['主端點', 0] });
const rollout = { failures: ['失敗請求'], okRpsBefore: ['成功 RPS：', 0], okRpsAfter: ['成功 RPS：', 1], belowHalfSeconds: ['成功 RPS 掉到'], rolloutSeconds: ['換版到全部'] };
put('b4_rolling', ['RollingUpdate + preStop'], rollout);
put('b4_rolling_no_prestop', ['RollingUpdate，沒有'], { ...rollout, refused: ['失敗種類', 0], timeouts: ['失敗種類', 1] });
put('b4_recreate', ['Recreate'], { ...rollout, refused: ['失敗種類', 0], timeouts: ['失敗種類', 1] });
for (const pods of [1, 2, 3, 4]) put(`c1_pods${pods}`, [`${pods}`, `${pods}00`], { rpsRuns: ['RPS（兩次）'], p95MsRuns: ['p95（兩次）'] });
for (const workers of [2, 4]) put(`c1_workers${workers}`, [`${workers}`, `1 Pod × ${workers}`], { rpsRuns: ['RPS（兩次）'], p95MsRuns: ['p95（兩次）'] });
put('c1_overflow', ['RPS'], { rps: ['結果', 0], failures: ['結果', 3] });
put('c1_overflow', ['Ready 的 Pod'], { readyPods: ['結果', 0] });
put('c1_overflow', ['PostgreSQL client'], { dbConnections: ['結果', 0] });
for (const [run, row] of [['c1_stuck_workers2', '1 Pod × 2'], ['c1_stuck_pods2', '2 Pods × 1']]) put(run, [row], { ...probes, ok: ['主端點成功', 0], sent: ['主端點成功', 1] });
const bouncer = { rpsRuns: ['RPS（兩次）'], p95MsRuns: ['p95（兩次）'], dbConnections: ['PG 看到的連線'] };
for (const [run, group, row] of [['c2_q_direct', 'Q', '直連'], ['c2_s_direct', 'S', '直連']]) put(run, [group, row], bouncer);
for (const [run, group, row] of [['c2_q_pgb20', 'Q', 'PgBouncer(20) pool 20'], ['c2_q_pgb20_pool50', 'Q', 'PgBouncer(20) pool 50'], ['c2_s_pgb20', 'S', 'PgBouncer(20)'], ['c2_s_pgb80', 'S', 'PgBouncer(80)']]) {
  put(run, [group, row], { ...bouncer, waitingClients: ['PgBouncer 排隊'] });
}

/** Arrays with one entry per row of the table: the steps of C3, the two runs of B1. */
const steps = new Map();
for (const kind of ['async', 'sync']) {
  const rows = [1, 2].map((run) => [`K8s ${kind} 第 ${run} 次`]);
  steps.set(`b1_${kind}.rpsRuns`, { rows, column: 'RPS', pick: 0 });
  steps.set(`b1_${kind}.p95MsRuns`, { rows, column: 'p50 / p95', pick: 1 });
}
for (const [run, row] of [['c3_fixed1', '固定 1 Pod'], ['c3_hpa', 'HPA（pool 50）'], ['c3_fixed4', '固定 4 Pod'], ['c3_hpa_pool5', 'HPA（pool 5）']]) {
  for (const [key, column] of [['okRpsAt', '成功 RPS'], ['p95MsAt', 'p95'], ['readyPodsAt', 'Ready Pod'], ['cpuPctAt', '靶機 CPU']]) steps.set(`${run}.${key}`, { rows: ['1,000', '2,000', '3,000'].map((users) => [row, users]), column, pick: 0 });
}

/** Numbers that stand in a sentence, not in a cell of their own. `n` is where the number goes. */
const SENTENCES = new Map(Object.entries({
  'a5_async_pool100.cpuSteadyPct': (n) => `async pool 100 的穩態 CPU（去掉前 5 秒與最後 2 秒）是 ${n}%`,
  'b4_deadlock.failures': (n) => `舊的兩個 Pod 繼續服務，${n} 失敗`,
  'b4_deadlock.okRps': (n) => `0 失敗、${n} RPS`,
  'c1_pods4.dbConnections': (n) => `20 = ${n}\`，和 4 個 Pod 一樣多`,
  'c1_workers4.dbConnections': (n) => `1 Pod × 4 workers × 2 個 engine × 20 = ${n}`,
}));

const all = { ...MEASURED, ...K8S_MEASURED };
const located = (id, key) => cells.has(`${id}.${key}`) || steps.has(`${id}.${key}`);

test('every 實測 number stands in the row and column it is said to be from', () => {
  for (const [name, { row, column, pick }] of cells) {
    const [id, key] = name.split('.');
    if (all[id][key] === undefined) continue; // the README has more than the page uses
    const found = readCell(all[id].source, { row, column });
    const wanted = pick.length === 0 ? found : pick.map((i) => found[i]);
    assert.deepEqual([all[id][key]].flat(), wanted, `${name}: ${row.join(' / ')}, ${column}`);
  }
  for (const [name, { rows, column, pick }] of steps) {
    const [id, key] = name.split('.');
    if (all[id][key] === undefined) continue;
    assert.deepEqual(all[id][key], rows.map((row) => readCell(all[id].source, { row, column })[pick]), name);
  }
});

test('numbers from a sentence stand in that sentence', () => {
  for (const [name, sentence] of SENTENCES) {
    const [id, key] = name.split('.');
    const text = readFileSync(new URL(`../../../${all[id].source}`, import.meta.url), 'utf8');
    assert.ok(text.includes(sentence(all[id][key])), name);
  }
});

test('a mean of two runs is the mean of the two runs in the table', () => {
  for (const [id, { rps, rpsRuns }] of Object.entries(K8S_MEASURED)) {
    if (rps && rpsRuns) assert.ok(Math.abs(rps - (rpsRuns[0] + rpsRuns[1]) / 2) <= 1, `${id}: ${rps}, ${rpsRuns}`);
  }
});

test('nothing on the page is compared with a number whose cell is not checked', () => {
  /** Missions and the calibration table name some numbers differently; failures are sent minus succeeded. */
  const alias = (id) => ({
    rps: 'rpsRuns', p95Ms: 'p95MsRuns', failures: id === 'a8_async' ? 'http500' : 'sent', probeFailures: 'probeSent', peak: 'peakOkRps', before: 'okRpsBefore',
    okRps2000: 'okRpsAt', okRps3000: 'okRpsAt', p95At2000: 'p95MsAt', p95At3000: 'p95MsAt', step1: 'okRpsAt', step2: 'okRpsAt', step3: 'okRpsAt',
  });
  const checked = (id, key) => located(id, key) || located(id, alias(id)[key]) || SENTENCES.has(`${id}.${key}`);
  for (const { id, key } of REPORT_ROWS) assert.ok(checked(id, key), `${id}.${key}`);
  let compared = 0;
  for (const { runs, compare } of MISSIONS) {
    for (const { measured, scenarioId: id } of runs) {
      if (!measured) continue;
      for (const { key } of compare) {
        if (measured[key] === undefined) continue;
        compared++;
        assert.ok(checked(id, key), `${id}.${key}`);
        if (located(id, key) && all[id][key] !== undefined) assert.deepEqual(measured[key], all[id][key], `${id}.${key}`);
      }
    }
  }
  assert.ok(compared > 100);
});
