/**
 * Counters of the engine only go up: refused connections, restarts, throttled periods. A model wants to know whether it is
 * happening now. True for a moment after the count rose, in simulated time, and long enough to be seen at 20x.
 */
export function lately(view, key, count, ms = 2500) {
  const { t } = view.snapshot;
  const seen = view.memo(`lately ${key}`, () => ({ count: 0, at: -Infinity, seenAt: -Infinity }));
  if (count < seen.count) Object.assign(seen, { count, at: -Infinity, seenAt: -Infinity });
  if (count > seen.count) Object.assign(seen, { count, at: t, seenAt: view.time });
  return seen.at <= t && (t - seen.at < ms || view.time - seen.seenAt < 900);
}
