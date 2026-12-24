/**
 * A part of a node as one block: how full it is, and whether somebody waits for it. A figure with `gauge` stands on the card
 * of its node; the other figures are in the inspector only. DOM-free.
 *
 *   gauge: { value, more, level }
 *     value   the pressure in a few characters, mostly a percentage
 *     more    one short line under it, or ''
 *     level   'off' nobody uses it | 'ok' room left | 'warn' nearly full | 'full' full, and somebody waits or it is stuck
 */

/** From harmless to bad. */
export const LEVELS = Object.freeze(['off', 'ok', 'warn', 'full']);

export const percent = (share) => `${Math.round(Math.max(0, share) * 100)}%`;

/**
 * `queues`: this part counts who waits for it, so it is only full when somebody does. `waiting`: how many. `stuck`: it does not
 * work at all right now.
 */
export function levelOf(share, { waiting = 0, stuck = false, queues = false } = {}) {
  if (stuck || (share >= 0.95 && (waiting > 0 || !queues))) return 'full';
  return share >= 0.8 || waiting > 0 ? 'warn' : 'ok';
}

export const worst = (levels) => levels.reduce((a, b) => (LEVELS.indexOf(b) > LEVELS.indexOf(a) ? b : a), 'off');

/** The worst level among the gauges of these figures. */
export const levelOfFigures = (figures) => worst(figures.filter((figure) => figure.gauge).map((figure) => figure.gauge.level));
