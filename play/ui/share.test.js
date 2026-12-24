import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MISSIONS } from '../missions/index.js';
import { A8_CURVE, mergeConfig, normalizeConfig } from '../sim/index.js';
import { readAddress, sandboxStart, shareAddress } from './share.js';
import { knobsFor } from './topologies.js';

describe('shareable address', () => {
  it('is short: only what differs from the start of the environment', () => {
    assert.equal(shareAddress({ topology: 'compose', config: sandboxStart('compose') }), 'sandbox');
    const { config } = mergeConfig(sandboxStart('k8s'), { k8s: { replicas: 4 }, pgbouncer: { enabled: true }, endpoint: { program: [{ type: 'db', holdMs: 20 }, { type: 'cpu', ms: 5 }] } }, knobsFor('k8s'));
    assert.equal(shareAddress({ topology: 'k8s', config }), 'sandbox?env=k8s&endpoint.program=db:20~cpu:5&k8s.replicas=4&pgbouncer.enabled=on');
  });

  it('brings back the setup of every round of every mission', () => {
    for (const { topology, runs } of MISSIONS) {
      for (const run of runs) {
        const config = normalizeConfig(run.config, knobsFor(topology));
        const address = shareAddress({ topology, config });
        assert.match(address, /^[\w.?=&:~-]+$/); // nothing a chat program would cut off or escape
        assert.deepEqual(readAddress(address), { topology, config });
      }
    }
    const curve = mergeConfig(sandboxStart('compose'), { load: { mode: 'curve', curve: A8_CURVE }, endpoint: { program: [] } }, knobsFor('compose')).config;
    assert.deepEqual(readAddress(shareAddress({ topology: 'compose', config: curve })).config, curve);
  });

  it('refuses what does not exist', () => {
    for (const bad of ['sandbox?env=mars', 'sandbox?no.such=1', 'sandbox?load.users=x', 'sandbox?load.users=', 'sandbox?load.users=9e9', 'sandbox?endpoint.program=rm:1',
      'sandbox?endpoint.program=toString:1', 'sandbox?load.curve=5', 'sandbox?pool.prewarm=yes', 'sandbox?endpoint.kind=sync&endpoint.program=awaitIO:5', 'sandbox?__proto__.x=1']) {
      assert.throws(() => readAddress(bad), RangeError, bad);
    }
  });
});
