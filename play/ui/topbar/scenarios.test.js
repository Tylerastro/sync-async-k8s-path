import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MISSIONS } from '../../missions/index.js';
import { readAddress } from '../share.js';
import { addressOf, freeBuilds, openScenario, progressOf, scenarioOf, titleOf } from './scenarios.js';

describe('scenario picker', () => {
  it('has a free build for each environment whose address leads there', () => {
    assert.deepEqual(freeBuilds().map(({ id, name }) => [id, name]), [['free:compose', '單一容器'], ['free:k8s', 'Kubernetes']]);
    for (const { id, environment } of freeBuilds()) assert.equal(readAddress(addressOf(id))?.topology ?? 'compose', environment);
    for (const { id } of MISSIONS) assert.equal(addressOf(id), id);
  });

  it('knows what is open', () => {
    const [mission] = MISSIONS;
    assert.equal(scenarioOf({ mode: 'mission', mission, topology: 'compose' }), mission.id);
    assert.equal(scenarioOf({ mode: 'sandbox', mission: null, topology: 'k8s' }), 'free:k8s');
    assert.deepEqual(titleOf({ mode: 'sandbox', mission: null, topology: 'k8s' }), { code: '自由搭建', title: 'Kubernetes' });
  });

  it('opens a question directly and a free build in its environment', () => {
    const calls = [];
    const page = { go: (id) => calls.push(id), session: { setTopology: (id) => calls.push(id) } };
    openScenario('a3', page);
    openScenario('free:k8s', page);
    assert.deepEqual(calls, ['a3', 'sandbox', 'k8s']);
  });

  it('counts what has been done', () => assert.deepEqual(progressOf(MISSIONS, { a1: { correct: true } }), { done: 1, total: MISSIONS.length }));
});
