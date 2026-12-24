import test from 'node:test';
import assert from 'node:assert/strict';
import { MISSIONS } from '../../missions/index.js';
import { paletteSources } from '../registry.js';
import { initialState, Session } from '../session.js';
import { createStore } from '../store.js';
import { PICTURES } from './pictures.js';
import './traffic.js';
import './handler-blocks.js';
import './server.js';
import './k8s.js';

function stateOf(open) {
  const store = createStore(initialState);
  const engine = new Proxy({}, { get: () => () => {} });
  const session = new Session({ store, engine, missions: MISSIONS, storage: { getItem: () => null, setItem() {} } });
  open(session);
  return session.state;
}

test('every palette item has one of the icons', () => {
  const states = [stateOf((s) => s.openSandbox()), ...MISSIONS.map((mission) => stateOf((s) => s.openMission(mission.id)))];
  const seen = new Set();
  for (const state of states) {
    for (const item of paletteSources.flatMap((source) => source.items(state)).filter(Boolean)) {
      assert.ok(PICTURES.includes(item.picture), `${item.id}: no icon called ${item.picture}`);
      seen.add(item.picture);
    }
  }
  assert.deepEqual([...PICTURES].sort(), [...seen].sort(), 'an icon nobody uses');
});
