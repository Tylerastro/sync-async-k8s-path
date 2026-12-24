import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { K8S_SCENARIOS } from '../sim/k8s/index.js';
import { runK8sScenario } from '../sim/k8s/index.js';
import { fullConfig } from './k8s-runs.js';
import { SYMPTOMS } from './symptoms.js';

it('the closing table of chapter 4 is the one in the course', () => {
  const rows = readFileSync(new URL('../../course/04-scale-out.md', import.meta.url), 'utf8').split('\n');
  assert.equal(SYMPTOMS.length, 10);
  for (const { see, who, knob, proof, scenario } of SYMPTOMS) {
    assert.ok(rows.includes(`| ${see} | ${who} | ${knob} | ${proof} |`), see);
    if (scenario) assert.ok(K8S_SCENARIOS[scenario], scenario);
  }
});

it('the QueuePool symptom shows in the sandbox: HTTP 500 at a low CPU, and the HPA does not move', () => {
  const { scenario, patch } = SYMPTOMS.find((row) => row.patch);
  const r = runK8sScenario(fullConfig(scenario, patch), 60, { seed: 1 });
  assert.ok(r.failuresByType.http_500_pool_timeout > 500);
  assert.equal(Object.keys(r.failuresByType).length, 1);
  assert.ok(r.cpuSteadyPct < 60, `CPU ${r.cpuSteadyPct}%`);
  assert.ok(!r.events.some((e) => e.type === 'hpa_scaled'));
});
