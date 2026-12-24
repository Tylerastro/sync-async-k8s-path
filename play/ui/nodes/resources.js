/** What a container gets from its machine. */

/** `share` of the limit, `swapShare` of the swap behind it. Past both, the container is killed. */
export function memoryState({ memoryDemandMiB, memoryLimitMiB }, swapMiB = 0) {
  const share = Math.min(1, memoryDemandMiB / memoryLimitMiB);
  const over = Math.max(0, memoryDemandMiB - memoryLimitMiB);
  const status = over > 0 ? 'over' : share > 0.8 ? 'high' : 'ok';
  return { share, over, swapShare: swapMiB > 0 ? Math.min(1, over / swapMiB) : 0, hasSwap: swapMiB > 0, status, tone: { over: 'red', high: 'amber', ok: 'green' }[status] };
}

