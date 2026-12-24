/** The connection budget of chapters 3 and 4, same formula as the calculator in the root index.html. */

/**
 * (replicas + maxSurge) x workers x engines x (pool_size + max_overflow) <= max_connections - reserved.
 * Behind PgBouncer the Pods are compared with MAX_CLIENT_CONN and DEFAULT_POOL_SIZE with the database.
 * With an HPA, maxReplicas counts instead of replicas. Recreate has no surge.
 * @param {object} config  full config including the Kubernetes knobs
 */
export function connectionBudget(config) {
  const { k8s, hpa, server, pool, db, pgbouncer } = config;
  const replicas = hpa.enabled ? hpa.max : k8s.replicas;
  const surge = k8s.strategy === 'Recreate' ? 0 : k8s.maxSurge;
  const perPod = server.workers * pool.engines * (pool.size + pool.maxOverflow);
  const database = db.maxConnections - db.reserved;
  const limit = pgbouncer.enabled ? pgbouncer.maxClientConn : Math.max(0, database);
  const steady = replicas * perPod;
  const peak = (replicas + surge) * perPod;
  const serversFit = !pgbouncer.enabled || pgbouncer.defaultPoolSize <= database;
  return {
    perPod,
    replicas,
    surge,
    steady,
    peak,
    limit,
    limitName: pgbouncer.enabled ? 'MAX_CLIENT_CONN' : 'max_connections − 保留連線',
    steadyFits: steady <= limit,
    peakFits: peak <= limit,
    /** Most Pods that still leave room for the surge Pods. */
    maxReplicas: Math.max(0, Math.floor(limit / perPod) - surge),
    /** Only with PgBouncer: what PostgreSQL sees at most, against max_connections - reserved. */
    servers: pgbouncer.enabled ? { max: pgbouncer.defaultPoolSize, limit: Math.max(0, database), fits: serversFit } : null,
    fits: peak <= limit && serversFit,
    formula: `(${replicas} + ${surge}) × ${server.workers} × ${pool.engines} × (${pool.size} + ${pool.maxOverflow}) = ${peak}`,
  };
}
