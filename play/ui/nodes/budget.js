/** When the connection budget is shown and what it says. DOM-free; ui/nodes/k8s-budget.js draws it. */
import { connectionBudget } from '../../sim/k8s/index.js';
import { formatNumber as n } from '../format.js';

const BUDGET_KEYS = ['pool.size', 'k8s.replicas', 'k8s.maxSurge', 'server.workers', 'pgbouncer.enabled'];

/** What a single container opens when it starts, against what PostgreSQL gives: every worker opens every pool. */
export function containerBudget({ server, pool, db }) {
  const needs = pool.prewarm ? server.workers * pool.engines * pool.size : 0;
  return { needs, limit: db.maxConnections, fits: needs <= db.maxConnections };
}

/** What one more worker costs in connections, when there are not enough of them; otherwise ''. */
export function workerWarning(config, topology) {
  const more = { ...config, server: { ...config.server, workers: config.server.workers + 1 } };
  if (topology === 'k8s') {
    const { peak, limit, peakFits } = connectionBudget(more);
    return peakFits ? '' : `。換版時要 ${n(peak)} 條連線，超過 ${n(limit)} 條，會有 Pod 起不來`;
  }
  const { needs, limit, fits } = containerBudget(more);
  return fits ? '' : `。要 ${n(needs)} 條連線，PostgreSQL 只給 ${n(limit)} 條，會起不來`;
}

/**
 * Is the budget part of what the learner is doing? In free build always, in a mission when it is about one of its factors.
 * Where a load curve already stands above the canvas, only in the rounds that change one.
 */
export function showsBudget({ topology, mode, mission, config, runIndex = 0, prediction }) {
  if (topology !== 'k8s') return false;
  if (mode === 'sandbox' || !mission) return true;
  if (mission.kind === 'diagnose' && prediction === null) return false; // the bet is made on the dashboard alone
  const keys = config?.load.mode === 'curve' ? mission.runs[Math.min(runIndex, mission.runs.length - 1)].learner : mission.focus;
  return BUDGET_KEYS.some((key) => keys.includes(key));
}

/** One sentence on the budget, in the words of the calculator on the course home page. */
function budgetVerdict(budget) {
  const { steady, peak, limit, steadyFits, peakFits, perPod, servers } = budget;
  if (!steadyFits) return { tone: 'bad', text: `平常就超過，只夠 ${n(Math.floor(limit / perPod))} 個 Pod` };
  if (!peakFits) return { tone: 'bad', text: '平常夠，換版多出的 Pod 拿不到連線' };
  if (servers && !servers.fits) return { tone: 'bad', text: 'server 連線超過資料庫給的上限' };
  if (peak === limit) return { tone: 'warn', text: '剛好用滿，沒有餘裕' };
  return { tone: 'ok', text: peak === steady ? `還剩 ${n(limit - peak)} 條` : `換版時還剩 ${n(limit - peak)} 條` };
}

/** What the settings do not say: during a rollout the Pods that are shutting down hold their connections until they are gone. */
function closingVerdict({ peak, limit }, closing) {
  return { tone: peak + closing > limit ? 'bad' : 'warn', text: `關閉中的還佔 ${n(closing)} 條${peak + closing > limit ? '，新的要等' : ''}` };
}

/**
 * The strip as data. `terms`: what is multiplied, leaving out the factors that are 1. `bars`: one or two comparisons, each
 * with pieces [{ size, kind: 'pod' | 'surge' | 'closing' }] against a limit. `closing`: connections of the Pods that are
 * shutting down right now. `warns`: it is used up, or more than that.
 */
export function budgetParts(config, { closing = 0 } = {}) {
  const budget = connectionBudget(config);
  const { replicas, surge, perPod, peak, limit, servers } = budget;
  const { workers } = config.server;
  const { engines, size, maxOverflow } = config.pool;
  const terms = [
    { value: `(${n(replicas)}`, label: config.hpa.enabled ? 'maxReplicas' : 'replicas' }, { op: '＋' }, { value: `${n(surge)})`, label: config.k8s.strategy === 'Recreate' ? 'Recreate' : 'maxSurge' },
    ...(workers > 1 ? [{ op: '×' }, { value: n(workers), label: 'workers' }] : []),
    ...(engines > 1 ? [{ op: '×' }, { value: n(engines), label: 'engine' }] : []),
    { op: '×' }, { value: `(${n(size)} ＋ ${n(maxOverflow)})`, label: 'pool ＋ overflow' },
    { op: '＝' }, { value: n(peak), label: surge > 0 ? '換版當下' : '全部', main: true },
    { op: peak <= limit ? '≤' : '＞', main: true }, { value: n(limit), label: config.pgbouncer.enabled ? 'MAX_CLIENT_CONN' : config.db.reserved > 0 ? `max − 保留 ${n(config.db.reserved)}` : 'max_connections' },
  ];
  const pods = [...Array(replicas).fill('pod'), ...Array(surge).fill('surge')].map((kind) => ({ kind, size: perPod }));
  if (closing > 0) pods.push({ kind: 'closing', size: closing });
  const bars = [{ id: 'pods', label: servers ? 'Pod → PgBouncer' : 'Pod → PostgreSQL', pieces: pods, limit, fits: peak + closing <= limit }];
  if (servers) bars.push({ id: 'servers', label: 'PgBouncer → PostgreSQL', pieces: [{ kind: 'pool', size: servers.max }], limit: servers.limit, fits: servers.fits });
  const settled = budgetVerdict(budget);
  const verdict = closing > 0 && settled.tone !== 'bad' ? closingVerdict(budget, closing) : settled;
  // Pods that shut down count for a while in every rollout. Only when that leaves too few is it a warning.
  return { budget, terms, bars, verdict, warns: verdict.tone === 'bad' || settled.tone !== 'ok' };
}

/**
 * What is open right now, bar by bar: { open, text }. While PgBouncer comes or goes, some Pods still have connections past it,
 * or to it.
 */
export function openNow({ topo: { pgbouncer, database } }) {
  const { clients, servers } = pgbouncer;
  const direct = database.connections - servers;
  if (!pgbouncer.enabled) return [{ open: database.connections, text: `現在 ${n(database.connections)}${servers > 0 ? `，PgBouncer 佔 ${n(servers)}` : ''}` }];
  return [{ open: clients, text: `現在 ${n(clients)}` }, { open: database.connections, text: `現在 ${n(servers)}${direct > 0 ? `，直連 ${n(direct)}` : ''}` }];
}
