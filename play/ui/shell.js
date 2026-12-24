/**
 * The page around the canvas: which side of the panel is up, the sheets of the phone, the chart drawer.
 *
 *   showPanel('card' | 'inspector' | null)   on a wide window one of the two is always up; null means the card
 *   panel                                    what is up: 'card', 'inspector', or null while the sheet is closed
 *   sheetTop()                               client y of the sheet's upper edge, or null while there is none
 *   onPanel(fn(up))                          after every showPanel()
 *   openDrawer(chartId?), closeDrawer(), onDrawer(fn(open, chartId))
 *   sheets                                   MediaQueryList: the panel is a sheet over the canvas
 */
import { h, setText } from './dom.js';
import { copyShareLink } from './share-link.js';
import { chooseTab, tabKeys } from './tabs.js';

export function createShell({ store }) {
  const $ = (id) => document.getElementById(id);
  const sheets = matchMedia('(max-width: 760px)');
  /** No room for the strips above the canvas. Same numbers as in the style sheets. */
  const cramped = matchMedia('(max-width: 1099px), (max-height: 839px)');
  const panel = $('panel');
  const tabs = { card: $('tab-card'), inspector: $('tab-inspector') };
  const parts = { card: $('card'), inspector: $('inspector') };
  const drawer = $('drawer');
  const drawerWatchers = new Set();
  const panelWatchers = new Set();
  let up = sheets.matches ? null : 'card';
  let opener = null;

  function render() {
    const shown = up ?? 'card';
    panel.dataset.open = String(up !== null);
    document.body.dataset.sheet = up ?? '';
    chooseTab(tabs.card.parentElement, tabs[shown]);
    for (const [id, part] of Object.entries(parts)) part.hidden = id !== shown;
    $('card-open').setAttribute('aria-expanded', String(up === 'card'));
  }

  function showPanel(id) {
    up = id ?? (sheets.matches ? null : 'card');
    render();
    requestAnimationFrame(() => { for (const fn of panelWatchers) fn(up); }); // once the panel has the height of what it shows
  }
  tabKeys(tabs.card.parentElement);
  tabs.card.addEventListener('click', () => showPanel('card'));
  tabs.inspector.addEventListener('click', () => showPanel('inspector'));
  $('card-open').addEventListener('click', () => showPanel(up === 'card' ? null : 'card'));
  $('panel-close').addEventListener('click', () => { showPanel(null); $('card-open').focus(); });
  sheets.addEventListener('change', () => showPanel(sheets.matches ? null : 'card'));
  cramped.addEventListener('change', placeStrips);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
    if (!drawer.hidden) closeDrawer();
    else if (sheets.matches && up) showPanel(null);
  });

  /** In a small window the strips would take half of the canvas, so they move into the panel. */
  function placeStrips() {
    if (cramped.matches) $('panel-strips').append($('strips'));
    else $('canvas').before($('strips'));
  }
  placeStrips();

  function setDrawer(open, chartId = null) {
    if (open && drawer.hidden) opener = document.activeElement;
    drawer.hidden = !open;
    document.body.classList.toggle('has-drawer', open);
    for (const fn of drawerWatchers) fn(open, chartId);
    if (!open) opener?.focus?.({ preventScroll: true });
  }
  const closeDrawer = () => setDrawer(false);

  store.subscribe((state, prev) => {
    if (state.mission === prev.mission && state.mode === prev.mode) return;
    setText(tabs.card, state.mode === 'sandbox' ? '說明' : '題目');
    setText($('card-open'), state.mode === 'sandbox' ? '說明' : '題目');
  });
  render();

  return {
    sheets,
    showPanel,
    get panel() { return up; },
    sheetTop: () => (sheets.matches && up ? panel.offsetTop : null),
    onPanel(fn) {
      panelWatchers.add(fn);
      return () => panelWatchers.delete(fn);
    },
    openDrawer: (chartId) => setDrawer(true, chartId),
    closeDrawer,
    onDrawer(fn) {
      drawerWatchers.add(fn);
      return () => drawerWatchers.delete(fn);
    },
  };
}

/** 分享: free build only, since a mission is its own address. */
export function mountShare(button, context) {
  const { store } = context;
  button.addEventListener('click', () => copyShareLink(context));
  const render = (state) => { button.hidden = state.mode !== 'sandbox'; };
  store.subscribe(render);
  render(store.get());
}
