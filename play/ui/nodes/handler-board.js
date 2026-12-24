/**
 * The handler board: a card above the app with the two ways to write the endpoint, `async def` on the left and `def` on
 * the right. Blocks are dropped, moved, edited and removed here; every drag has a button that does the same, here or in
 * the inspector (handler-editor.js). Where the question is only about sync or async, the blocks are shown but fixed.
 *
 * In the free build scene.js folds the board to one line, which says what the endpoint does. It opens over the picture for
 * whoever points at it, works in it, drags a block or presses it, and the picture stays where it is. A question that is about
 * the endpoint keeps it open.
 */
import { BLOCK_TYPES } from '../../sim/index.js';
import { blocksOffered, mayChange } from '../canvas/offers.js';
import { addDropZone, makeDraggable, onDrag } from '../dnd.js';
import { h, setText } from '../dom.js';
import { formatNumber } from '../format.js';
import { registerAttachment } from '../registry.js';
import { keepFocus, SHORT, timeField } from './handler-fields.js';
import { applyDrop, describeDrop, KINDS, moveBlock, planDrop, removeBlock, surplusBlocks } from './handler-program.js';

const NAME = { awaitIO: 'await sleep', blockingIO: 'time.sleep', cpu: 'CPU 計算', db: 'DB 查詢' };
/** From here on blocks lose what the inspector offers too, so that more of them are in sight. */
const CROWDED = 5;
/** So much of a block's left and right end still belongs to the gap beside it. */
const EDGE = 16;
/** So near an edge of a lane a dragged block scrolls it, by so many px for every move. */
const SCROLL_EDGE = 9;
const SCROLL_STEP = 6;
/** ms before a folded board opens under the pointer, closes behind it, and closes after a drop: time to see where the block went. */
const OPEN_AFTER = 140;
const CLOSE_AFTER = 320;
const SHOW_DROP = 1200;

function create({ session, store }) {
  const lanes = Object.fromEntries(Object.entries(KINDS).map(([kind, text]) => {
    const blocks = h('div', { class: 'lane-blocks' });
    const title = h('button', { type: 'button', class: 'lane-title', dataset: { key: `kind-${kind}` }, onclick: () => session.set('endpoint.kind', kind) }, h('code', {}, text.title), h('span', {}, text.where));
    const el = h('div', { class: `lane lane-${kind}`, dataset: { lane: kind, drop: `lane-${kind}` } }, title, blocks);
    return [kind, { el, title, blocks }];
  }));
  const code = h('code');
  const blocks = h('span', { class: 'line-blocks' });
  const hint = h('span', { class: 'line-hint' });
  const line = h('button', { type: 'button', class: 'board-line', hidden: true, onclick: () => because('asked', !why.has('asked')) }, code, blocks, hint);
  const el = h('section', { class: 'handler-board', 'aria-label': '端點的寫法' }, line, lanes.async.el, lanes.sync.el);
  const marker = h('i', { class: 'insert-mark', 'aria-hidden': 'true' });
  const endpoint = () => store.get().config.endpoint;
  const mayEdit = (payload) => payload.kind === 'new-block' || payload.kind === 'endpoint-block';
  let goingTo = []; // where the focus goes after the next change

  /** Where in the lane the pointer is: { index, on, beside, after }. */
  function spotAt(kind, payload, point) {
    const chips = [...lanes[kind].blocks.querySelectorAll('.chip')].map((chip, index) => ({ el: chip, index, r: chip.getBoundingClientRect() }));
    if (chips.length === 0) return { index: 0 };
    const hit = chips.find(({ r }) => point.y >= r.top && point.y <= r.bottom && point.x >= r.left + EDGE && point.x <= r.right - EDGE);
    if (payload.kind === 'new-block' && hit) return { index: hit.index, on: true, beside: hit.el };
    // The nearest row, and in it the first block whose middle is still to the right.
    const away = ({ r }) => Math.abs((r.top + r.bottom) / 2 - point.y);
    const nearest = chips.reduce((best, chip) => (away(chip) < away(best) ? chip : best));
    const row = chips.filter(({ r }) => Math.abs(r.top - nearest.r.top) < r.height / 2);
    const next = row.find(({ r }) => (r.left + r.right) / 2 > point.x);
    const last = row[row.length - 1];
    return { index: next ? next.index : last.index + 1, beside: (next ?? last).el, after: !next };
  }

  function clearMarks() {
    marker.remove();
    for (const chip of el.querySelectorAll('.will-replace')) chip.classList.remove('will-replace');
  }

  /** Near an edge the lane scrolls along, so that a block can also go where it is not in sight. */
  function followPointer({ blocks }, { x, y }) {
    const r = blocks.getBoundingClientRect();
    if (y < r.top + SCROLL_EDGE) blocks.scrollTop -= SCROLL_STEP;
    else if (y > r.bottom - SCROLL_EDGE) blocks.scrollTop += SCROLL_STEP;
    if (x < r.left + SCROLL_EDGE) blocks.scrollLeft -= SCROLL_STEP;
    else if (x > r.right - SCROLL_EDGE) blocks.scrollLeft += SCROLL_STEP;
  }

  /** Show in the lane what a drop would do, and return it in words for the pointer. */
  function preview(kind, payload, point) {
    clearMarks();
    followPointer(lanes[kind], point);
    const spot = spotAt(kind, payload, point);
    const plan = planDrop(endpoint(), kind, payload, spot);
    if (plan.action === 'replace') spot.beside.classList.add('will-replace');
    else if (plan.action === 'insert' && spot.beside) {
      const { blocks } = lanes[kind];
      blocks.append(marker);
      marker.style.left = `${spot.after ? spot.beside.offsetLeft + spot.beside.offsetWidth + 2 : spot.beside.offsetLeft - 5}px`;
      marker.style.top = `${spot.beside.offsetTop - 3}px`;
      marker.style.height = `${spot.beside.offsetHeight + 6}px`;
    }
    return describeDrop(endpoint(), kind, payload, plan);
  }

  for (const [kind, lane] of Object.entries(lanes)) {
    addDropZone({
      rect: () => (el.isConnected && !el.closest('[hidden]') ? lane.el.getBoundingClientRect() : null),
      accepts: mayEdit,
      onDrop: (payload, point) => {
        const plan = planDrop(endpoint(), kind, payload, spotAt(kind, payload, point));
        applyDrop(session, kind, payload, plan);
      },
      onMove: (payload, point) => preview(kind, payload, point),
      onHover: (state) => {
        lane.el.dataset.dropState = state ?? '';
        clearMarks();
      },
    });
  }

  function chip(block, index, count, fixed) {
    const spec = BLOCK_TYPES[block.type];
    const name = h('span', { class: 'chip-name', title: spec.label }, count > 1 ? SHORT[block.type] : NAME[block.type]);
    const small = (text, label, key, run) => h('button', { type: 'button', class: 'chip-x', 'data-no-drag': true, 'aria-label': `第 ${index + 1} 個，${spec.label}，${label}`, title: label, dataset: { key }, onclick: run }, text);
    const earlier = () => {
      goingTo = [`move-${index - 1}`, `cut-${index - 1}`];
      moveBlock(session, index, index - 1);
    };
    const out = h('div', { class: `chip b-${block.type}`, dataset: { block: block.type, index } }, name,
      fixed ? h('span', { class: 'chip-time' }, formatNumber(block[spec.field])) : timeField({ session, index, key: `ms-${index}` }),
      h('small', {}, 'ms'),
      !fixed && index > 0 && count < CROWDED ? small('‹', '往前移', `move-${index}`, earlier) : null,
      fixed ? null : small('×', '移除', `cut-${index}`, () => removeBlock(session, index)));
    makeDraggable(out, { payload: () => ({ kind: 'endpoint-block', index, away: fixed ? '' : '放回端點裡。要拿掉，按它的 ×' }) });
    return out;
  }

  /** Not scrollIntoView(): that would also scroll the canvas. */
  function reveal(lane, { offsetLeft, offsetTop, offsetWidth, offsetHeight }) {
    lane.scrollLeft = Math.max(offsetLeft + offsetWidth + 8 - lane.clientWidth, Math.min(lane.scrollLeft, offsetLeft - 8));
    lane.scrollTop = Math.max(offsetTop + offsetHeight + 4 - lane.clientHeight, Math.min(lane.scrollTop, offsetTop - 4));
  }

  // --- folded to one line

  const why = new Set(); // what keeps it open: 'hover' | 'focus' | 'drag' | 'asked'
  let folded = false;
  let timer = null;

  function showLine() {
    const open = why.size > 0;
    el.classList.toggle('folded', folded);
    el.classList.toggle('open', folded && open);
    line.setAttribute('aria-expanded', String(open));
    setText(hint, why.has('asked') ? '收起' : open ? '固定' : '展開');
  }
  function because(reason, yes) {
    const closed = why.size === 0;
    if (yes) why.add(reason);
    else if (reason === 'asked') why.clear(); // whoever closes it means it, also with the pointer still on it
    else why.delete(reason);
    showLine();
    if (closed && yes) showNewest();
  }
  const later = (ms, reason, yes) => {
    clearTimeout(timer);
    timer = setTimeout(() => because(reason, yes), ms);
  };
  el.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && !e.buttons) later(OPEN_AFTER, 'hover', true); });
  el.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') later(CLOSE_AFTER, 'hover', false); });
  el.addEventListener('focusin', (e) => { if (e.target !== line) because('focus', true); });
  // Every edit builds the blocks anew and hands the focus on; only then is it clear whether it has left.
  el.addEventListener('focusout', () => setTimeout(() => { if (!el.contains(document.activeElement) || document.activeElement === line) because('focus', false); }));
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !folded || why.size === 0) return;
    e.stopPropagation();
    line.focus({ preventScroll: true });
    because('asked', false);
  });
  document.addEventListener('pointerdown', (e) => { if (folded && why.has('asked') && !el.contains(e.target)) because('asked', false); });
  onDrag((payload) => {
    if (payload && mayEdit(payload)) {
      clearTimeout(timer);
      because('drag', true);
    } else if (why.has('drag')) later(SHOW_DROP, 'drag', false);
  });

  function fold(yes) {
    if (yes === folded) return;
    folded = yes;
    line.hidden = !yes;
    showLine();
  }

  function fillLine({ kind, program }) {
    setText(code, KINDS[kind].title);
    blocks.replaceChildren(...(program.length > 0 ? program.map((block) => h('span', { class: `mini b-${block.type}` }, `${SHORT[block.type]} ${formatNumber(block[BLOCK_TYPES[block.type].field])}`)) : ['直接回應']));
    line.setAttribute('aria-label', `端點的寫法：${KINDS[kind].title}，${program.length > 0 ? program.map((block) => `${BLOCK_TYPES[block.type].label} ${formatNumber(block[BLOCK_TYPES[block.type].field])} 毫秒`).join('，') : '直接回應'}`);
  }

  let shown = '';
  let before = endpoint().program;
  let newest = null; // index of a block that has just come and was not in sight yet
  function render(state) {
    const { kind, program } = state.config.endpoint;
    const fixed = blocksOffered(state) === null;
    const surplus = surplusBlocks(session);
    const now = JSON.stringify([kind, program, fixed, surplus]);
    if (now === shown) return;
    shown = now;
    fillLine(state.config.endpoint);
    el.classList.toggle('crowded', program.length >= CROWDED);
    keepFocus(el, () => {
      for (const [id, lane] of Object.entries(lanes)) {
        const on = id === kind;
        lane.el.classList.toggle('on', on);
        lane.title.setAttribute('aria-pressed', String(on));
        const chips = () => program.map((block, i) => {
          const made = chip(block, i, program.length, fixed);
          made.classList.toggle('surplus', surplus.includes(i));
          return made;
        });
        lane.blocks.replaceChildren(...(on
          ? program.length > 0 ? chips() : [h('p', { class: 'lane-hint' }, '空的，直接回應。把積木拖進來')]
          : [h('p', { class: 'lane-hint' }, '拖到這裡，或點標題')]));
      }
    }, goingTo);
    goingTo = [];
    // A lane shows a few blocks and scrolls. A new one has to be seen.
    newest = program.length > before.length ? program.findIndex((block, i) => JSON.stringify(block) !== JSON.stringify(before[i])) : null;
    showNewest();
    before = program;
  }
  /** While the board is folded nothing can scroll, so this comes again when it opens. */
  function showNewest() {
    const lane = lanes[endpoint().kind].blocks;
    if (newest === null || lane.clientHeight === 0) return;
    reveal(lane, lane.children[newest]);
    newest = null;
  }
  return {
    el,
    update: (view) => render(view.state),
    fold,
    /** In a mission that shows the board, the board is what the mission is about. */
    mayFold: (view) => view.state.mode === 'sandbox',
    /** px it takes, folded or not, while nobody is at it: one that was opened lies over the picture. */
    size(asFolded) {
      const { className } = el;
      const { hidden } = line;
      el.classList.toggle('folded', asFolded);
      el.classList.remove('open');
      line.hidden = !asFolded;
      const size = { width: el.offsetWidth, height: el.offsetHeight };
      el.className = className;
      line.hidden = hidden;
      return size;
    },
  };
}

registerAttachment({
  id: 'handler',
  /** Where a program runs: the app container, or the Pods. Nowhere when the question is not about the handler. */
  hosts(view, nodes) {
    if (view.config.load.profile === 'healthz' || (!blocksOffered(view.state) && !mayChange(view.state, 'endpoint.kind'))) return [];
    return [...nodes.values()].filter((node) => node.kind.runsHandler).map((node) => node.id);
  },
  create,
});
