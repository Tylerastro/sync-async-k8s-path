import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeConfig } from '../sim/index.js';
import { handlerLines } from './code-mirror.js';
import { changedLines } from './diff.js';

const code = (endpoint, server = {}) => handlerLines(normalizeConfig({ endpoint, server }));

describe('code mirror', () => {
  it('writes def without await and async def with it', () => {
    for (const layer of ['raw', 'core', 'orm']) {
      const sync = code({ kind: 'sync', program: [{ type: 'db', holdMs: 100 }] }, { layer });
      assert.ok(!sync.some((l) => /\b(await|async)\b/.test(l)), layer);
      const lines = code({ kind: 'async', program: [{ type: 'db', holdMs: 100 }] }, { layer });
      assert.ok(lines.includes('async def posts():'));
      assert.ok(lines.some((l) => l.includes('await') && l.includes('execute')));
    }
  });

  it('marks only what changed', () => {
    const before = code({ program: [{ type: 'awaitIO', ms: 1000 }] });
    const after = code({ program: [{ type: 'blockingIO', ms: 1000 }] });
    const changed = [...changedLines(before, after)].map((i) => after[i]);
    assert.deepEqual(changed, ['import time', '    time.sleep(1)  # 卡住 event loop']);
    assert.equal(changedLines(after, after).size, 0);
  });
});
