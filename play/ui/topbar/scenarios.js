/** What the picker can open: every mission by chapter, and one free build per environment. DOM-free. */
import { TOPOLOGIES } from '../topologies.js';

const FREE = 'free:';
const NAMES = {
  compose: { name: '單一容器', hint: '一個 FastAPI 容器和 PostgreSQL' },
  k8s: { name: 'Kubernetes', hint: 'Pod、Service、PgBouncer、HPA' },
};

export const freeId = (environment) => FREE + environment;
const freeName = (environment) => NAMES[environment]?.name ?? TOPOLOGIES[environment].label;

/** [{ id, name, hint }], one per environment. */
export const freeBuilds = () => Object.keys(TOPOLOGIES).map((environment) => ({ id: freeId(environment), environment, name: freeName(environment), hint: NAMES[environment]?.hint ?? '' }));

/** Id of what is open: a mission id or 'free:<environment>'. */
export const scenarioOf = ({ mode, mission, topology }) => (mode === 'mission' && mission ? mission.id : freeId(topology));

/** { code, title } for the picker's button. */
export function titleOf(state) {
  if (state.mode === 'mission' && state.mission) return { code: state.mission.lab, title: state.mission.title };
  return { code: '自由搭建', title: freeName(state.topology) };
}

/** The part of the address behind the #, so that an entry is a real link. */
export function addressOf(id) {
  if (!id.startsWith(FREE)) return id;
  const environment = id.slice(FREE.length);
  return environment === 'compose' ? 'sandbox' : `sandbox?env=${environment}`;
}

/** `go` is app.js's: it opens the free build in the environment that is up, so the other one is a second step. */
export function openScenario(id, { go, session }) {
  if (!id.startsWith(FREE)) {
    go(id);
    return;
  }
  go('sandbox');
  session.setTopology(id.slice(FREE.length));
}

/** How far the learner is: { done, total }. */
export function progressOf(missions, progress) {
  return { done: missions.filter((mission) => progress[mission.id]).length, total: missions.length };
}
