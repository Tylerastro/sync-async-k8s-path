/** Module Worker: owns the simulation so that heavy runs never block the page. One frame goes back per message. */
import { Runner } from './runner.js';

const TICK_BUDGET_MS = 40;
const FINISH_SLICE_MS = 45;

let runner = null;
let token = 0;
let sentBucket = -1;
let finishing = false;
let auto = true; // while finishing: do the learner's steps for them (跑完), or stop at the next one (skip)
let maxRequests = 200;

function sendFrame(extra) {
  const frame = runner.frame({ since: sentBucket, maxRequests });
  if (frame.buckets.length > 0) sentBucket = frame.buckets[frame.buckets.length - 1].t;
  postMessage({ type: 'frame', token, ...frame, ...extra });
}

const breathe = new MessageChannel();
breathe.port1.onmessage = finishSlice;

function finishSlice() {
  if (!finishing || !runner) return;
  runner.advance(Infinity, { auto, deadline: performance.now() + FINISH_SLICE_MS, clock: () => performance.now() });
  finishing = runner.status === 'running'; // not at the end, and not at a step that waits for the learner
  sendFrame();
  if (finishing) breathe.port2.postMessage(0);
}

const handlers = {
  init(message) {
    finishing = false;
    token = message.token;
    maxRequests = message.maxRequests ?? maxRequests;
    sentBucket = -1;
    runner = new Runner(message.run);
    sendFrame();
  },
  tick({ ms }) {
    const advanced = runner.advance(ms, { deadline: performance.now() + TICK_BUDGET_MS, clock: () => performance.now() });
    sendFrame({ tick: { asked: ms, advanced } });
  },
  finish() {
    if (finishing) return;
    finishing = true;
    auto = true;
    finishSlice();
  },
  skip() {
    if (finishing) return;
    finishing = true;
    auto = false;
    finishSlice();
  },
  pause() {
    finishing = false;
    sendFrame();
  },
  perform() {
    if (runner.status === 'waiting') runner.perform();
    sendFrame();
  },
  apply({ patch }) {
    runner.sim.apply(patch);
    sendFrame();
  },
  trigger({ action }) {
    let notice;
    try {
      runner.sim.trigger(action);
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      notice = error.message; // nothing to act on, such as no Pod to kill: tell the learner and go on
    }
    sendFrame({ notice });
  },
};

onmessage = ({ data }) => {
  if (data.type !== 'init' && data.token !== token) return;
  try {
    handlers[data.type](data);
  } catch (error) {
    finishing = false;
    postMessage({ type: 'error', token: data.token, message: error.message });
  }
};
