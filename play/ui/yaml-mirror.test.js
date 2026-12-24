import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { normalizeConfig } from '../sim/index.js';
import { K8S_SCENARIOS } from '../sim/k8s/index.js';
import { changedLines } from './diff.js';
import { knobsFor } from './topologies.js';
import { mirrors } from './registry.js';
import { yamlLines } from './yaml-mirror.js';

const full = (config) => normalizeConfig(config, knobsFor('k8s'));
/** Lines without comments and blank lines. */
const plain = (lines) => lines.map((line) => line.replace(/\s+#.*$|^#.*$/, '').trimEnd()).filter(Boolean);
const manifest = (path) => new Set(plain(readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8').split('\n')));

describe('YAML mirror', () => {
  it('writes the final manifests of k8s/ for the C3 setup, line by line', () => {
    const known = new Set(['app', 'hpa', 'pgbouncer', 'db'].flatMap((name) => [...manifest(`k8s/${name}.yaml`)]));
    const lines = plain(yamlLines(full(K8S_SCENARIOS.c3_hpa.config)));
    assert.ok(lines.length > 90);
    for (const line of lines) assert.ok(known.has(line), line);
  });

  it('writes the manifests of the earlier labs too', () => {
    for (const [id, dir] of [['b4_rolling', 'b4_rollout'], ['c1_pods4', 'c1_replicas']]) {
      const known = new Set(['app', 'db'].flatMap((name) => [...manifest(`labs/${dir}/manifests/${name}.yaml`)]));
      for (const line of plain(yamlLines(full(K8S_SCENARIOS[id].config)))) assert.ok(known.has(line), `${id}: ${line}`);
    }
  });

  it('opens at the object of the node it is shown for', () => {
    const { starts } = mirrors.find(({ id }) => id === 'yaml');
    const lines = yamlLines(full(K8S_SCENARIOS.c3_hpa.config));
    for (const [kind, start] of Object.entries(starts)) assert.ok(lines.includes(start), kind);
  });

  it('marks the lines a knob changes', () => {
    const diff = (patch) => {
      const before = yamlLines(full({}));
      const after = yamlLines(full(patch));
      return [...changedLines(before, after)].map((i) => after[i].trim());
    };
    assert.deepEqual(diff({ k8s: { replicas: 3 } }), ['replicas: 3']);
    assert.deepEqual(diff({ k8s: { strategy: 'Recreate' } }), ['type: Recreate']);
    assert.deepEqual(diff({ server: { cpuLimit: 0.5 } }), ['cpu: 500m']);
    assert.ok(diff({ pgbouncer: { enabled: true } }).some((line) => line.includes('@pgbouncer:5432')));
    assert.ok(diff({ hpa: { enabled: true, max: 6 } }).includes('maxReplicas: 6'));
  });
});
