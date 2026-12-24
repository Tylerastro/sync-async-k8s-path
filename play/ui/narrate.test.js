import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSim, mergeConfig, normalizeConfig } from '../sim/index.js';
import { narrate, splitSentence } from './narrate.js';

describe('narration of a single container', () => {
  const said = (patch, ms = 8000) => {
    const { config } = mergeConfig(normalizeConfig({ load: { users: 50, waitMin: 0, waitMax: 0 }, endpoint: { program: [{ type: 'db', holdMs: 20 }] } }), patch);
    const sim = createSim(config, { seed: 1 });
    sim.step(ms);
    return narrate({ snapshot: sim.snapshot(), bucket: sim.metrics().at(-1) ?? null, config, phase: 'running' });
  };

  it('says why the container does not start, and what to do about it', () => {
    const { kind, text } = said({ server: { workers: 2 }, pool: { size: 100 } });
    assert.equal(kind, 'startup');
    assert.match(text, /2 個 worker 要 400 條連線，PostgreSQL 只給 200 條。把 `pool_size` 調小/);
  });

  it('says that nothing is going on when nobody asks for anything', () => {
    assert.deepEqual(said({ load: { users: 0 }, probe: { enabled: false } }), { kind: 'quiet', text: '目前沒有請求在處理。' });
  });
});

describe('the sentence below the canvas', () => {
  it('is the first one, and the others follow on request', () => {
    assert.deepEqual(splitSentence('甲。乙。丙。'), ['甲。', '乙。丙。']);
    assert.deepEqual(splitSentence('只有一句。'), ['只有一句。', '']);
    assert.deepEqual(splitSentence('沒有句號'), ['沒有句號', '']);
  });
});
