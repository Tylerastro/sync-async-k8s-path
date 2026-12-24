/** Number and text formatting shared by the panels. DOM-free. */
import { BLOCK_TYPES } from '../sim/index.js';

/** 1234.5 -> '1,235'. */
export function formatNumber(value, digits = 0) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  return value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** A number copied from a lab: exactly the digits it was written with. An array holds the repeated runs. */
export const formatAsWritten = (value) => [...new Set([value].flat())].map((v) => v.toLocaleString('en-US', { maximumFractionDigits: 6 })).join('、');

/** RPS-like numbers: keep a decimal while they are small, 0.99 and 19.2 must not become 1 and 19. */
export function formatCompact(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  return formatNumber(value, abs === 0 || abs >= 100 ? 0 : abs >= 2 ? 1 : 2);
}

export function formatMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '–';
  return ms >= 1000 ? `${formatNumber(ms / 1000, 1)} 秒` : `${formatNumber(ms, ms < 10 ? 1 : 0)} ms`;
}

export function formatClock(ms) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function formatBlock(block) {
  const spec = BLOCK_TYPES[block.type];
  return `${spec.label}（${formatNumber(block[spec.field])} ms）`;
}

export function formatKnobValue(knob, value) {
  switch (knob.type) {
    case 'enum':
      return knob.options.find((o) => o.value === value)?.label ?? String(value);
    case 'boolean':
      return value ? '開' : '關';
    case 'curve':
      return `${value.length} 個點，最多 ${formatNumber(Math.max(...value.map((p) => p.users)))} 人`;
    case 'program':
      return value.length === 0 ? '空的' : value.map(formatBlock).join('＋');
    default:
      return `${formatNumber(value, Number.isInteger(value) ? 0 : 1)}${knob.unit ? ` ${knob.unit}` : ''}`;
  }
}
