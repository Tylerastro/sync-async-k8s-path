/**
 * Every mission, in course order. The chapter files own the content; nothing else needs to change to add one. The diagnoses
 * close the chapter after which the learner has met everything they can blame.
 */
import ch0 from './ch0.js';
import ch1 from './ch1.js';
import ch2 from './ch2.js';
import ch3 from './ch3.js';
import ch4 from './ch4.js';
import { CLUSTER_CASES, CONTAINER_CASES } from './diagnose.js';

export const CHAPTERS = Object.freeze([
  { no: 0, title: '先學會量', env: 'Docker Compose', missions: ch0 },
  { no: 1, title: 'sync vs async', env: 'Docker Compose', missions: ch1 },
  { no: 2, title: 'async 的極限', env: 'Docker Compose', missions: [...ch2, ...CONTAINER_CASES] },
  { no: 3, title: '搬上 Kubernetes', env: 'Kubernetes', missions: ch3 },
  { no: 4, title: '水平擴展', env: 'Kubernetes', missions: [...ch4, ...CLUSTER_CASES] },
]);

export const MISSIONS = Object.freeze(CHAPTERS.flatMap((chapter) => chapter.missions));

export const missionById = (id) => MISSIONS.find((mission) => mission.id === id) ?? null;
