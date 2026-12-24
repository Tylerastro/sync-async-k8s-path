/**
 * A sandbox setup as an address: `#sandbox?env=k8s&k8s.replicas=4&endpoint.program=db:20~cpu:5`. Only knobs that differ
 * from the environment's start are written, so links stay short and readable. DOM-free.
 */
import { BLOCK_TYPES, getPath, mergeConfig, normalizeConfig, patchFor } from '../sim/index.js';
import { knobsFor, TOPOLOGIES } from './topologies.js';

/** The config the sandbox of an environment starts with. */
export const sandboxStart = (topology) => normalizeConfig(TOPOLOGIES[topology].sandbox, knobsFor(topology));

const round = (value) => String(Number(value.toFixed(3)));

function write(knob, value) {
  switch (knob.type) {
    case 'boolean':
      return value ? 'on' : 'off';
    case 'curve':
      return value.map((p) => `${round(p.t)}:${round(p.users)}`).join('~');
    case 'program':
      return value.map((block) => `${block.type}:${round(block[BLOCK_TYPES[block.type].field])}`).join('~');
    default:
      return String(value);
  }
}

/** The inverse of write(). A value it cannot read comes back as something checkValue() refuses. */
function read(knob, text) {
  const pairs = () => (text === '' ? [] : text.split('~').map((part) => part.split(':')));
  switch (knob.type) {
    case 'number':
      return text.trim() === '' ? NaN : Number(text);
    case 'boolean':
      return { on: true, off: false }[text] ?? text;
    case 'curve':
      return pairs().map(([t, users]) => ({ t: Number(t), users: Number(users) }));
    case 'program':
      return pairs().map(([type, ms]) => ({ type, [Object.hasOwn(BLOCK_TYPES, type) ? BLOCK_TYPES[type].field : 'ms']: Number(ms) }));
    default:
      return text;
  }
}

/** `sandbox` or `sandbox?...`, without the leading #. */
export function shareAddress({ topology, config }) {
  const start = sandboxStart(topology);
  const parts = topology === 'compose' ? [] : [`env=${topology}`];
  for (const knob of knobsFor(topology)) {
    const value = getPath(config, knob.key);
    if (JSON.stringify(value) !== JSON.stringify(getPath(start, knob.key))) parts.push(`${knob.key}=${write(knob, value)}`);
  }
  return parts.length > 0 ? `sandbox?${parts.join('&')}` : 'sandbox';
}

/** { topology, config } of such an address. Throws a RangeError in zh-Hant when it asks for something that does not exist. */
export function readAddress(address) {
  const params = new URLSearchParams(address.split('?').slice(1).join('?').replaceAll('+', '%2B'));
  const topology = params.get('env') ?? 'compose';
  if (!Object.hasOwn(TOPOLOGIES, topology)) throw new RangeError(`沒有「${topology}」這個環境`);
  params.delete('env');
  const knobs = knobsFor(topology);
  const patch = {};
  for (const [key, text] of params) {
    const knob = knobs.find((k) => k.key === key);
    if (!knob) throw new RangeError(`沒有這個旋鈕：${key}`);
    const [section, inner] = Object.entries(patchFor(key, read(knob, text)))[0];
    Object.assign((patch[section] ??= {}), inner);
  }
  const { config } = mergeConfig(sandboxStart(topology), patch, knobs);
  if (config.endpoint.kind === 'sync' && config.endpoint.program.some((b) => b.type === 'awaitIO')) throw new RangeError('`def` 裡不能寫 `await`');
  return { topology, config };
}
