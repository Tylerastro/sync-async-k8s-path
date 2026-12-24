/** Builds the page. Everything that can be added lives in ui/extensions.js and missions/. */
import './ui/extensions.js';
import { CHAPTERS, MISSIONS, missionById } from './missions/index.js';
import { mountPalette } from './ui/canvas/palette.js';
import { mountCanvas } from './ui/canvas/scene.js';
import { mountStrips } from './ui/canvas/strips.js';
import { Engine } from './ui/engine.js';
import { mountDrawer } from './ui/metrics/drawer.js';
import { mountNarration } from './ui/metrics/narration.js';
import { mountTiles } from './ui/metrics/tiles.js';
import { mountModelPanel } from './ui/model-panel.js';
import { mountNotice } from './ui/notice.js';
import { mountInspector } from './ui/panel/inspector.js';
import { mountScenarioCard } from './ui/panel/scenario-card.js';
import { mountRoundResult } from './ui/panel/round-result.js';
import { mountStepBanner } from './ui/panel/step-banner.js';
import { initialState, Session } from './ui/session.js';
import { readAddress, shareAddress } from './ui/share.js';
import { createShell, mountShare } from './ui/shell.js';
import { createStore } from './ui/store.js';
import { mountRunControls } from './ui/topbar/run-controls.js';
import { mountScenarioPicker } from './ui/topbar/scenario-picker.js';

const $ = (id) => document.getElementById(id);

function savedProgress() {
  try {
    return localStorage;
  } catch {
    return null; // storage blocked: progress lasts for this visit
  }
}

const store = createStore(initialState);
const engine = new Engine({ maxRequests: innerWidth < 640 ? 200 : 300 });
/** A round is shown for this long on the learner's clock; then the rest of it is computed, see ui/session.js. */
const WATCH_MS = 6000;
const session = new Session({ store, engine, missions: MISSIONS, storage: savedProgress(), watchMs: WATCH_MS });
session.setSpeed(1); // slow enough to follow a single request

/** Open a mission id or 'sandbox' (see Session.openSandbox); the address keeps up so that a mission can be linked and the back button works. */
function go(id, { keep = false, setup = null } = {}) {
  if (id === 'sandbox') session.openSandbox({ keep, setup });
  else if (!session.openMission(id)) return;
  if (location.hash !== `#${id}`) history.pushState(null, '', `#${id}`);
  arrive();
}

/** The question comes first, also on a phone, where the panel covers the canvas. */
function arrive() {
  canvas.select(null);
  shell.closeDrawer();
  shell.showPanel(store.get().mode === 'mission' ? 'card' : null);
}

/** Whoever comes without an address goes on where the last visit ended. The first one starts in free build: put things together, look. */
const LAST_KEY = 'play.last.v1';
const remember = (address) => {
  try {
    localStorage.setItem(LAST_KEY, address);
  } catch {
    // storage blocked: the next visit starts from the beginning
  }
};

function openFromAddress() {
  let address = location.hash.slice(1);
  if (address === '') {
    address = savedProgress()?.getItem(LAST_KEY) ?? 'sandbox';
    history.replaceState(null, '', `#${address}`); // the back button has to find it again
  }
  if (missionById(address)) {
    session.openMission(address);
    return;
  }
  if (address.split('?')[0] !== 'sandbox') address = 'sandbox';
  try {
    session.openSandbox({ setup: readAddress(address) });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    session.openSandbox();
    session.notify(`連結裡的設定讀不懂（${error.message}），改用預設值。`, 'bad');
  }
}

/** In the sandbox the address follows the knobs, so that it can be bookmarked and shared. */
let addressTimer = null;
store.subscribe((state, prev) => {
  if (state.mission !== null && state.mission !== prev.mission) remember(state.mission.id);
  if (state.mode !== 'sandbox' || (state.config === prev.config && state.topology === prev.topology && state.mode === prev.mode)) return;
  clearTimeout(addressTimer); // browsers limit how often the address may change
  addressTimer = setTimeout(() => {
    if (store.get().mode !== 'sandbox') return;
    const address = shareAddress(store.get());
    history.replaceState(null, '', `#${address}`);
    remember(address);
  }, 300);
});

const shell = createShell({ store });
const canvas = mountCanvas($('canvas'), { store, session, engine });
openFromAddress();

/** On a phone the inspector is a sheet over half of the canvas. The node it belongs to stays visible above it. */
shell.onPanel(() => canvas.coverBelow(shell.panel === 'inspector' && canvas.selected !== null ? shell.sheetTop() : null));

/** What every view gets. */
const context = { store, engine, session, go, chapters: CHAPTERS, missions: MISSIONS, canvas, shell };
mountPalette($('palette'), context);
mountScenarioPicker($('scenario'), context);
mountRunControls($('run'), context);
mountShare($('share'), context);
mountModelPanel($('model'), $('model-open'));
mountScenarioCard($('card'), context);
mountNarration($('narration'), context);
mountTiles($('metrics'), context);
const frames = [mountStrips($('strips'), context), mountInspector($('inspector'), context), mountDrawer($('drawer'), context), mountStepBanner($('step'), context)];
arrive();

$('skip').addEventListener('click', (e) => {
  e.preventDefault(); // the hash belongs to the missions
  shell.showPanel('card');
  $('card').focus();
});

mountNotice($('notice'), context);
mountRoundResult($('round-result'), context);
addEventListener('popstate', () => { // back, forward, and an edited address
  openFromAddress();
  arrive();
});

requestAnimationFrame(function render(time) {
  requestAnimationFrame(render); // first, so that an error costs one frame and not the page
  canvas.render(time);
  for (const frame of frames) frame(time);
});

/** For play/test/e2e.py and for poking around in the console. */
globalThis.__play = { store, session, engine, canvas, shell };
