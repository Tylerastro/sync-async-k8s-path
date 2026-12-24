/**
 * The canvas: every node as a card with its parts on it, and lines of lights between them.
 *
 * Two canvas elements and a DOM layer. `back` holds the ground and is redrawn when the camera moves; `front` holds the lines,
 * whose lights glow while the simulation runs; every node has one DOM element for its card, its label, its focus and the
 * tests. Node kinds, lines, drop targets and cards come from ui/registry.js. Nothing here knows a node by name.
 */
import { onDrag, swallowClick } from '../dnd.js';
import { h, reducedMotion } from '../dom.js';
import { attachments, linkSources, nodeKinds } from '../registry.js';
import { Camera } from './camera.js';
import { CLOSEST, pathCards, READABLE } from './cards.js';
import { mountDrops } from './drops.js';
import { mountFlatCards } from './flat.js';
import { boundsOf, boxOutline, FLAT, FLAT_TILE, inside } from './iso.js';
import { mountLabels } from './labels.js';
import { autoLayout, Places } from './layout.js';
import { mountLegend } from './legend.js';
import { glowAt, LED, ledsAlong, Lights, LIGHTS } from './lights.js';
import { route, shifted } from './links.js';
import { createView } from './view.js';

const BACK_EVERY = 33; // ms between redraws of the models while the simulation runs
const LABELS_EVERY = 120;
const IDLE_EVERY = 110; // a resting picture still blinks
const DRAG_FROM = 4;
const NARROW = 640;

export function mountCanvas(root, { store, session, engine }) {
  const back = h('canvas', { class: 'scene-back', 'aria-hidden': 'true' });
  const front = h('canvas', { class: 'scene-front', 'aria-hidden': 'true' });
  const scene = h('div', { class: 'scene', role: 'group', 'aria-label': '畫布：系統的元件和流動的請求' }, back, front);
  root.append(scene);
  const gBack = back.getContext('2d');
  const gFront = front.getContext('2d');
  const camera = new Camera();
  const lights = new Lights();
  const places = new Places();
  const moved = new Map();
  const view = createView({ session });

  let nodes = new Map(); // id -> { id, kind, data..., w, d, h, port, x, y, goal: { x, y } }
  let links = new Map(); // 'from>to' -> { id, from, to, points, weight, dashed, tone }
  let plan = null; // of the cards, see cards.js; null: cards as large as they like
  const needs = new Map(); // kind id -> how many blocks a card of that kind has, see measure()
  let standing = ''; // the nodes at the last measure()
  let room = null; // for those cards, see planCards()
  let setting = ''; // the window and what stands on the canvas
  let folded = false; // the boards, see foldBoards()
  let top = null; // client y of the canvas
  let steady = false; // the next rebuild leaves the camera alone, see slide()
  let glow = 0; // seconds the lights have glowed
  let ratio = 1;
  let width = 0;
  let height = 0;
  let token = -1;
  let bucket = null;
  let before = null;
  let selected = null;
  let hovered = null;
  let reached = null; // the node whose label has the keyboard's focus
  let uncovered = null; // where the camera was before a sheet came up, see coverBelow()
  let wanted = new Set();
  let untouched = true; // nobody moved the camera since the last fit, so it may follow the layout
  let stale = { nodes: true, back: true, labels: true };
  let last = { time: null, back: 0, labels: 0, front: 0 };
  let shape = '';
  const listeners = { select: new Set() };

  /** Cards that do not fit side by side stand below each other. */
  const flow = () => (docked() || width / Math.max(1, height) <= 1.15 ? 'y' : 'x');
  const axis = () => (flow() === 'y' ? 'y' : 'x');
  const still = () => reducedMotion.matches;

  const labels = mountLabels(scene, { onChip: (id) => canvas.select(id === selected ? null : id), onKey });
  const cards = mountFlatCards(labels);
  /** What can be opened from the canvas stands in its lower left corner: the legend here, the strips from strips.js. */
  const corner = h('div', { class: 'scene-corner' });
  scene.append(corner);
  mountLegend(corner);
  const hud = h('div', { class: 'scene-hud', role: 'group', 'aria-label': '畫布的檢視' }, [
    ['zoom-in', '＋', '放大', () => zoomBy(1.25)],
    ['zoom-out', '－', '縮小', () => zoomBy(0.8)],
    ['fit', '⛶', '看全部', () => canvas.fit()],
    ['arrange', '整理', '把元件放回原來的位置', () => canvas.arrange()],
  ].map(([id, text, label, onclick]) => h('button', { type: 'button', class: 'hud-btn', 'aria-label': label, title: label, dataset: { do: id }, onclick }, text)));
  scene.append(hud);

  const boards = attachments.map((attachment) => {
    const made = attachment.create({ session, store });
    const el = h('div', { class: 'attachment', dataset: { attachment: attachment.id }, hidden: true }, made.el);
    scene.append(el);
    return { ...attachment, ...made, box: el, hosts: attachment.hosts, on: [] };
  });

  // --- what is on the canvas

  function rebuild() {
    stale.nodes = false;
    if (!view.consistent) return; // a frame of the previous environment
    const next = new Map();
    for (const kind of nodeKinds.values()) {
      for (const data of kind.instances(view)) {
        const known = nodes.get(data.id);
        const node = Object.assign(known ?? { x: null, y: null }, data, { kind });
        next.set(node.id, node);
      }
    }
    nodes = next;
    labels.sync(nodes, view);
    for (const board of boards) {
      board.on = board.hosts(view, nodes);
      const hide = board.on.length === 0;
      if (board.box.hidden !== hide) shape = '';
      board.box.hidden = hide;
      if (!hide) board.update(view);
    }
    measure();
    const now = `${width}x${height}|${boards.map((b) => b.on.length > 0)}|${[...nodes.keys()]}|${[...needs]}`;
    const anew = !steady && (shape === '' || now !== setting);
    setting = now;
    if (anew) for (const board of shownBoards()) board.sizes = [false, true].map((yes) => board.size?.(yes) ?? { width: board.box.offsetWidth, height: board.box.offsetHeight });
    planCards(anew);
    cards.update(view, nodes, plan?.at ?? null);
    for (const node of nodes.values()) Object.assign(node, cards.sizeOf(node.id, plan?.at.get(node.id)));
    if (selected && !nodes.has(selected)) canvas.select(null);
    // Cards grow and shrink by a line now and then; that is no reason to move everything.
    const key = `${flow()}|${boards.map((b) => b.on.length > 0)}|${[...nodes.values()].map((n) => `${n.id}:${n.w.toFixed(1)}:${Math.round(n.d)}`)}`;
    if (key !== shape) {
      shape = key;
      arrangeNodes();
      if (untouched && !steady) canvas.fit();
    }
    steady = false;
    connect();
    stale.back = true;
    stale.labels = true;
  }

  /**
   * How many blocks the cards of each kind have. A card is as high as that, and it must not change its height under the
   * reader's eyes when a Pod goes down and its parts with it: counted before a run, and when nodes come or go, never less.
   */
  function measure() {
    const now = String([...nodes.keys()]);
    const fresh = view.snapshot.t === 0;
    if (!fresh && now === standing) return;
    standing = now;
    const counted = new Map();
    for (const node of nodes.values()) {
      const blocks = node.kind.figures(view, node).filter((figure) => figure.gauge).length;
      counted.set(node.kind.id, Math.max(counted.get(node.kind.id) ?? 1, blocks));
    }
    for (const [kind, blocks] of counted) needs.set(kind, fresh ? blocks : Math.max(needs.get(kind) ?? 1, blocks));
  }
  const need = (id) => needs.get(nodes.get(id)?.kind.id) ?? Infinity;

  /**
   * What the cards say follows from the room there is. That counts anew when nodes or boards come and go or
   * the window changes, not when something opens or closes: the cards would change under the reader's eyes.
   */
  function planCards(anew) {
    if (anew || !room) {
      foldBoards();
      room = cardRoom();
    }
    plan = planIn(room);
  }

  function planIn(room) {
    const window = { flow: flow(), room, need };
    for (const { kind } of nodes.values()) {
      const made = kind.cards?.(view, nodes, window);
      if (made) return made;
    }
    const path = [...nodes.values()].map(({ id, kind }) => ({ id, order: kind.order, main: !!kind.runsHandler, need: need(id) }));
    return fullCards(path, room) ? null : pathCards(path, window);
  }
  function cardRoom() {
    const { width: w, height: h } = pageOf();
    return { width: w, height: h - EDGE.top - EDGE.bottom };
  }

  /** A board that is not what the question is about keeps to one line, and opens over the picture for whoever goes to it. */
  function foldBoards() {
    const shown = shownBoards();
    folded = shown.length > 0 && shown.every((board) => board.mayFold?.(view));
    for (const board of shown) board.fold?.(folded);
  }

  /** Is there room for cards with everything on them? */
  const fullCards = (path, room) => flow() === 'x' && room.height >= FULL_CARD.height * READABLE && room.width >= (path.length * FULL_CARD.width + (path.length - 1) * FULL_CARD.gap) * READABLE;

  function arrangeNodes() {
    const at = plan
      ? new Map([...plan.at].map(([id, { x, y }]) => [id, { x: x / FLAT_TILE, y: y / FLAT_TILE }]))
      : autoLayout([...nodes.values()].map((n) => ({ ...n, group: n.kind.id, order: n.kind.order, lane: n.kind.lane, beside: n.kind.beside, port: axis() === 'y' ? undefined : n.port })), { flow: flow(), flat: true, places });
    // A newcomer stands in its place at once. In a plan the others make room as fast, or it would lie on them for a moment.
    const jump = still() || (!!plan && [...nodes.values()].some((node) => node.x === null));
    for (const node of nodes.values()) {
      node.goal = moved.get(node.id) ?? at.get(node.id);
      if (node.x === null || jump) Object.assign(node, node.goal);
    }
  }

  const portOf = (node, side) => {
    if (axis() === 'y') return { x: node.x + node.w / 2, y: node.y + (side === 'out' ? node.d : 0) };
    return { x: node.x + (side === 'out' ? node.w : 0), y: node.y + (node.port ?? node.d / 2) };
  };

  function connect() {
    links = new Map();
    for (const source of linkSources) {
      for (const link of source.links(view, nodes)) {
        const a = nodes.get(link.from);
        const b = nodes.get(link.to);
        if (a && b) links.set(`${link.from}>${link.to}`, { ...link, id: `${link.from}>${link.to}`, points: link.points ?? route(portOf(a, 'out'), portOf(b, 'in'), axis()) });
      }
    }
    // Lines into the same node share the last stretch, lines out of the same node the first.
    const into = new Map();
    for (const { to } of links.values()) into.set(to, (into.get(to) ?? 0) + 1);
    for (const link of links.values()) link.fixed = into.get(link.to) > 1 ? 'end' : 'start';
  }

  // --- what goes over the lines

  const homeNode = () => [...nodes.values()].reduce((first, n) => (!first || n.kind.order < first.kind.order ? n : first), null);
  const hostOf = (processId) => [...nodes.values()].find((node) => processId === node.id || processId?.startsWith(`${node.id}/`));
  const busy = (node) => node.kind.busy?.(view, node) ?? true;

  function shine(dt, running) {
    const home = homeNode();
    if (!home) return;
    const sending = view.snapshot.t > 0 && busy(home);
    lights.update({
      dt, moving: running, links, home: home.id, hostOf: (processId) => hostOf(processId)?.id ?? null,
      levels: new Map([...nodes.keys()].map((id) => [id, cards.levelOf(id)])),
      flows: (link) => sending && busy(nodes.get(link.to)),
    });
  }

  // --- drawing

  function ground(g) {
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.fillStyle = MAT;
    g.fillRect(0, 0, width, height);
    const { project, unproject } = FLAT;
    const corners = [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) => camera.toPaper({ x, y })).map((p) => unproject(p.x, p.y));
    const box = boundsOf(corners);
    const line = (a, b) => {
      const from = camera.toScreen(project(a.x, a.y));
      const to = camera.toScreen(project(b.x, b.y));
      g.moveTo(from.x, from.y);
      g.lineTo(to.x, to.y);
    };
    for (const [step, color, w] of [[1, GRID_MINOR, 1], [4, GRID_MAJOR, 1.2]]) {
      if (step === 1 && camera.scale < 0.55) continue;
      g.beginPath();
      for (let x = Math.ceil(box.left / step) * step; x <= box.right; x += step) line({ x, y: box.top }, { x, y: box.bottom });
      for (let y = Math.ceil(box.top / step) * step; y <= box.bottom; y += step) line({ x: box.left, y }, { x: box.right, y });
      g.strokeStyle = color;
      g.lineWidth = w;
      g.stroke();
    }
  }

  const onPaper = (g) => g.setTransform(ratio * camera.scale, 0, 0, ratio * camera.scale, ratio * camera.x, ratio * camera.y);

  function drawBack() {
    ground(gBack);
  }

  /**
   * The lines: two rows of lights each, requests on the right of the way and answers on the left (lights.js). Lines that share
   * a street have their lights in the same places there, and the worse row lies on top.
   */
  function drawFront(glowing) {
    gFront.setTransform(ratio, 0, 0, ratio, 0, 0);
    gFront.clearRect(0, 0, width, height);
    onPaper(gFront);
    const slim = !!plan && plan.track.width < 12;
    const apart = (slim ? LED.apart - 0.75 : LED.apart) / FLAT_TILE;
    const size = { on: LED.on / FLAT_TILE, pitch: (LED.on + LED.off) / FLAT_TILE };
    const rows = [];
    for (const link of links.values()) {
      const { out, back } = lights.rows.get(link.id) ?? { out: 'idle', back: 'idle' };
      rows.push({ link, tone: out, points: shifted(link.points, apart), way: 1 }, { link, tone: back, points: shifted(link.points, -apart), way: -1 });
    }
    rows.sort((a, b) => LIGHTS[a.tone].rank - LIGHTS[b.tone].rank);
    const leds = new Map();
    for (const { link, tone, points, way } of rows) {
      for (const { a, b, s } of ledsAlong(points, { ...size, from: link.fixed })) {
        const [p, q] = [FLAT.project(a.x, a.y), FLAT.project(b.x, b.y)];
        const alpha = tone === 'idle' ? 0.6 : glowing ? glowAt(way * s * FLAT_TILE, glow) : 0.92;
        leds.set(`${Math.round(p.x)},${Math.round(p.y)},${Math.round(q.x)},${Math.round(q.y)}`, { p, q, tone, alpha: link.dashed ? alpha * 0.6 : alpha });
      }
    }
    gFront.lineWidth = slim ? LED.thick - 1 : LED.thick;
    gFront.lineCap = 'butt';
    for (const { p, q, tone, alpha } of leds.values()) {
      gFront.globalAlpha = alpha;
      gFront.strokeStyle = LIGHTS[tone].color;
      gFront.beginPath();
      gFront.moveTo(p.x, p.y);
      gFront.lineTo(q.x, q.y);
      gFront.stroke();
    }
    gFront.globalAlpha = 1;
  }

  // --- labels and cards follow the picture

  const paperBox = (node) => boundsOf(boxOutline(FLAT, node));

  function placeDom() {
    for (const node of nodes.values()) {
      const box = paperBox(node);
      const from = camera.toScreen({ x: box.left, y: box.top });
      labels.place(node.id, { x: from.x, y: from.y, width: box.width * camera.scale, height: box.height * camera.scale }, camera.scale);
      cards.place(node.id, camera.scale);
    }
  }

  const docked = () => width < NARROW;
  const shownBoards = () => boards.filter((board) => board.on.length > 0);
  const dockHeight = () => (docked() ? shownBoards().reduce((sum, board) => sum + sizeOf(board).height + 6, 0) : 0);
  const sizeOf = (board) => board.sizes?.[folded ? 1 : 0] ?? { width: 0, height: 0 };

  /**
   * What the boards cover of a wide canvas, in screen px, or null. They keep to the upper right corner whatever the camera
   * does: a board that grew or moved with every block would shift the whole picture under the pointer. One that is folded
   * and open lies over the picture, which does not mind.
   */
  function cornerOf() {
    const all = docked() ? [] : shownBoards();
    if (all.length === 0) return null;
    return { left: Math.min(...all.map((board) => board.box.offsetLeft + board.box.offsetWidth - sizeOf(board).width)) - 6, top: 0, right: width, bottom: 6 + Math.max(...all.map((board) => board.box.offsetTop + sizeOf(board).height)) };
  }

  /** The part of the canvas the picture may fill, in screen px. */
  function pageOf() {
    const margin = docked() ? 8 : 18;
    let top = margin + dockHeight();
    // The cards stand in rows, so the board has the strip at the top for itself.
    top = Math.max(top, (cornerOf()?.bottom ?? 0) + 4);
    const bottom = docked() ? hud.offsetHeight + 12 : corner.offsetHeight + 16;
    return { left: margin, top, width: width - 2 * margin, height: height - top - bottom };
  }

  const fitted = () => Camera.fitting([...nodes.values()].map((node) => ({ ...paperBox({ ...node, ...node.goal }), pad: EDGE })), pageOf(), { min: READABLE, max: CLOSEST });

  // --- pointer and keys on the ground

  const pointers = new Map();
  let grab = null;
  const local = (e) => {
    const box = scene.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const nodeAt = (point) => {
    const paper = camera.toPaper(point);
    return [...nodes.values()].reverse().find((node) => inside(boxOutline(FLAT, node), paper)) ?? null;
  };

  scene.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.attachment, .scene-hud, .scene-corner')) return;
    const chip = e.target.closest('[data-chip]');
    const point = local(e);
    pointers.set(e.pointerId, point);
    if (pointers.size === 2) {
      grab = { kind: 'pinch', ...pinch() };
      return;
    }
    if (pointers.size > 2) return;
    const node = chip ? nodes.get(chip.dataset.chip) : nodeAt(point);
    // Where cards fill a small screen, a finger that moves over them wants to see the rest. A mouse has the ground beside them.
    const looking = !node || (e.pointerType === 'touch' && overflows());
    grab = { kind: looking ? 'ground' : 'node', node, chip: !!chip, start: point, last: point, moved: false, id: e.pointerId };
  });

  /** Is a part of the picture out of sight? */
  const overflows = () => [...nodes.values()].some((node) => !inSight(node));
  function inSight(node) {
    const box = paperBox(node);
    const [from, to] = [camera.toScreen({ x: box.left, y: box.top }), camera.toScreen({ x: box.right, y: box.bottom })];
    return from.x > -2 && from.y > dockHeight() - 2 && to.x < width + 2 && to.y < height + 2;
  }
  /** What the keyboard reaches shows its inside, as if somebody pointed at it. */
  function reach(id) {
    if (id === reached) return;
    reached = id;
    stale.labels = true;
  }
  labels.layer.addEventListener('focusout', () => reach(null));
  /** The keyboard reaches nodes that are out of sight; the picture comes along. */
  labels.layer.addEventListener('focusin', (e) => {
    const node = nodes.get(e.target.closest('[data-chip]')?.dataset.chip);
    if (!node || !e.target.matches(':focus-visible')) return;
    reach(node.id);
    if (inSight(node)) return;
    const page = pageOf();
    const box = paperBox({ ...node, ...node.goal });
    const [from, to] = [camera.toScreen({ x: box.left, y: box.top }), camera.toScreen({ x: box.right, y: box.bottom })];
    const by = (low, high, least, most) => Math.max(least - low, Math.min(0, most - high)); // what does not fit shows its beginning
    camera.moveTo({ scale: camera.scale, x: camera.x + by(from.x, to.x, page.left, page.left + page.width), y: camera.y + by(from.y, to.y, page.top, page.top + page.height) }, { animate: !still() });
    stale.back = true;
    stale.place = true;
  });

  const pinch = () => {
    const [a, b] = [...pointers.values()];
    return { distance: Math.hypot(a.x - b.x, a.y - b.y), centre: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType === 'mouse' && scene.contains(e.target)) hover(e.target.closest('.attachment, .scene-hud, .scene-corner') ? null : nodeAt(local(e))?.id ?? null);
      return;
    }
    const point = local(e);
    pointers.set(e.pointerId, point);
    if (!grab) return;
    if (grab.kind === 'pinch') {
      const now = pinch();
      camera.zoom(now.distance / Math.max(1, grab.distance), now.centre);
      camera.pan(now.centre.x - grab.centre.x, now.centre.y - grab.centre.y);
      Object.assign(grab, now);
      cameraMoved();
      return;
    }
    if (!grab.moved) {
      if (Math.hypot(point.x - grab.start.x, point.y - grab.start.y) < DRAG_FROM) return;
      grab.moved = true;
      scene.classList.add(grab.kind === 'node' ? 'is-moving' : 'is-panning');
    }
    const dx = point.x - grab.last.x;
    const dy = point.y - grab.last.y;
    grab.last = point;
    if (grab.kind === 'ground') {
      camera.pan(dx, dy);
      cameraMoved();
      return;
    }
    const by = FLAT.unproject(dx / camera.scale, dy / camera.scale);
    shift(grab.node, by.x, by.y);
  });

  const letGo = (e) => {
    if (!pointers.delete(e.pointerId)) return;
    if (pointers.size > 0 || !grab) { grab = pointers.size === 1 && grab ? null : grab; return; }
    const { kind, node, moved: was, chip } = grab;
    grab = null;
    scene.classList.remove('is-moving', 'is-panning');
    if (was && chip) swallowClick(); // moving a label is not a selection
    if (was && kind === 'node') return;
    if (!was && !chip && e.type === 'pointerup') canvas.select(node?.id ?? null);
  };
  addEventListener('pointerup', letGo);
  addEventListener('pointercancel', letGo);
  scene.addEventListener('pointerleave', () => hover(null));

  scene.addEventListener('wheel', (e) => {
    if (e.target.closest('.attachment, .scene-corner')) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 18 : 1;
    camera.zoom(Math.exp(-Math.max(-160, Math.min(160, e.deltaY * unit)) * (e.ctrlKey ? 0.01 : 0.0022)), local(e));
    cameraMoved();
  }, { passive: false });

  function cameraMoved() {
    untouched = false;
    uncovered = null;
    stale.back = true;
    stale.place = true;
  }

  function hover(id) {
    if (id === hovered) return;
    hovered = id;
    scene.classList.toggle('over-node', id !== null);
    stale.back = true;
    stale.labels = true;
  }

  function shift(node, dx, dy) {
    node.x += dx;
    node.y += dy;
    node.goal = { x: node.x, y: node.y };
    moved.set(node.id, node.goal);
    connect();
    stale.back = true;
    stale.place = true;
  }

  const zoomBy = (factor) => {
    camera.zoom(factor, { x: width / 2, y: height / 2 });
    cameraMoved();
  };

  /** Keys on a focused label. */
  function onKey(id, e) {
    const node = nodes.get(id);
    if (!node) return;
    const by = e.shiftKey ? 2 : 0.5;
    const step = { ArrowRight: [by, 0], ArrowLeft: [-by, 0], ArrowDown: [0, by], ArrowUp: [0, -by] };
    if (step[e.key]) {
      e.preventDefault();
      shift(node, ...step[e.key]);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      canvas.remove(id);
    } else if (e.key === 'Escape' && selected) canvas.select(null);
  }
  // A model that was clicked has no focus of its own, only the selection. Its Delete key works all the same.
  document.addEventListener('keydown', (e) => {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.defaultPrevented || !selected || document.querySelector('dialog[open]')) return;
    if (e.target !== document.body) return;
    e.preventDefault();
    canvas.remove(selected);
  });
  scene.addEventListener('keydown', (e) => {
    if (e.target.closest('input, .attachment')) return;
    if (e.key === '+' || e.key === '=') zoomBy(1.25);
    else if (e.key === '-') zoomBy(0.8);
    else if (e.key === '0') canvas.fit();
  });

  // --- frames

  /**
   * The banner or a strip above the canvas has come or gone, and the canvas begins further down or up. The picture stays where
   * it is on the screen, as long as all of it is still in sight.
   */
  function slide(before) {
    const was = top;
    top = scene.getBoundingClientRect().top;
    const by = was === null ? 0 : top - was;
    if (by === 0 || width !== before.width || Math.abs(before.height - height - by) > 1) return;
    const at = { x: camera.x, y: camera.y };
    camera.pan(0, -by);
    steady = [...nodes.values()].every(inSight);
    if (!steady && untouched) Object.assign(camera, at);
  }

  new ResizeObserver(([entry]) => {
    const before = { width, height };
    ({ width, height } = entry.contentRect);
    ratio = Math.min(2, devicePixelRatio || 1);
    for (const el of [back, front]) {
      el.width = Math.round(width * ratio);
      el.height = Math.round(height * ratio);
    }
    scene.classList.toggle('is-docked', docked());
    scene.classList.toggle('is-tight', docked() || height < 540);
    shape = '';
    slide(before);
    // A line more or less above the canvas is no reason to take the camera away from the learner; another window is.
    if (Math.abs(width - before.width) > 40 || Math.abs(height - before.height) > 120) untouched = true;
    stale = { nodes: true, back: true, labels: true, place: true };
    last.back = last.labels = -Infinity;
    render(last.time ?? performance.now()); // a canvas that changes its size is empty: draw before the browser shows it
  }).observe(scene);

  document.fonts?.addEventListener('loadingdone', () => { // other letters, other sizes
    shape = '';
    Object.assign(stale, { nodes: true, labels: true, place: true });
  });

  engine.onFrame((frame) => {
    if (frame.token !== token) {
      token = frame.token;
      bucket = before = null;
      last.back = -Infinity; // the nodes of the run before do not fit this snapshot
      lights.clear();
      view.forget();
    }
    [before, bucket] = [before, bucket, ...frame.buckets].slice(-2);
    view.see(frame.snapshot, bucket, before);
    lights.see(frame.snapshot);
    stale.nodes = true;
  });

  store.subscribe((state, prev) => {
    view.set(state);
    if (state.config !== prev.config || state.topology !== prev.topology || state.mission !== prev.mission || state.phase !== prev.phase || state.mode !== prev.mode) stale.nodes = true;
    if (state.mission !== prev.mission || state.mode !== prev.mode || state.topology !== prev.topology) {
      moved.clear();
      untouched = true;
      shape = '';
    }
  });
  view.set(store.get());

  function ease(dt) {
    let going = false;
    for (const node of nodes.values()) {
      const { goal } = node;
      if (!goal || (Math.abs(goal.x - node.x) < 0.005 && Math.abs(goal.y - node.y) < 0.005)) continue;
      const k = still() ? 1 : 1 - Math.exp(-dt * 10);
      node.x += (goal.x - node.x) * k;
      node.y += (goal.y - node.y) * k;
      if (Math.abs(goal.x - node.x) < 0.01 && Math.abs(goal.y - node.y) < 0.01) Object.assign(node, goal);
      going = true;
    }
    if (going && view.consistent) connect(); // not from a frame of the previous environment
    return going;
  }

  /** Once per animation frame, from app.js. */
  function render(time) {
    const dt = last.time === null ? 0.016 : Math.min(0.1, (time - last.time) / 1000);
    last.time = time;
    if (!view.snapshot || width === 0 || !view.consistent) return; // right after a switch the last picture stays
    Object.assign(view, { time, dt, looked: hovered ?? reached ?? selected, still: still(), moving: view.state.phase === 'running' });
    const running = view.moving;
    const due = time - last.back >= BACK_EVERY;
    if (stale.nodes && (due || !running)) rebuild();
    const eased = ease(dt);
    const panned = camera.advance(dt);
    if (panned || eased) {
      stale.back = true;
      stale.place = true;
    }
    if (stale.back) {
      drawBack();
      last.back = time;
      stale.back = false;
    }
    if ((stale.labels && !running) || (stale.labels && time - last.labels >= LABELS_EVERY)) {
      last.labels = time;
      stale.labels = false;
      labels.update(view, nodes, { selected, wanted });
      cards.update(view, nodes, plan?.at ?? null);
      for (const board of boards) if (!board.box.hidden) board.update(view);
      stale.place = true;
    }
    if (stale.place) {
      stale.place = false;
      placeDom();
    }
    const glowing = running && !still();
    if (!glowing && !panned && !eased && time - last.front < IDLE_EVERY) return;
    last.front = time;
    if (glowing) glow += dt;
    shine(dt, running);
    drawFront(glowing);
  }

  // --- for everybody else

  const canvas = {
    el: scene,
    /** The lower left corner, for the toggles of what opens elsewhere. */
    corner,
    render,
    /** id of the selected node, or null */
    get selected() { return selected; },
    /** the node with that id: { id, kind, name, x, y, w, d, ... } */
    node: (id) => nodes.get(id) ?? null,
    get nodes() { return [...nodes.values()]; },
    /** canvas/view.js, as the node kinds get it */
    get view() { return view; },
    select(id) {
      const next = id !== null && nodes.has(id) ? id : null;
      if (next === selected) return;
      selected = next;
      stale.back = true;
      stale.labels = true;
      labels.select(selected); // at once: how high the sheet of the phone may be depends on it
      for (const fn of listeners.select) fn(selected);
    },
    /** fn(id | null) after every change. Returns a function that stops it. */
    onSelect(fn) {
      listeners.select.add(fn);
      return () => listeners.select.delete(fn);
    },
    /**
     * Point at what the learner has to use now; the next call replaces it, [] ends it. Each entry is a node id, a kind id,
     * a knob key (marks the nodes and palette items that own it) or 'item:<palette item id>'.
     */
    highlight(refs) {
      const next = new Set();
      for (const node of nodes.values()) {
        const keys = knobKeys(node.kind);
        if (refs.some((ref) => ref === node.id || ref === node.kind.id || ref === node.kind.switch || keys.includes(ref) || (ref === 'endpoint.program' && node.kind.runsHandler))) next.add(node.id);
      }
      document.querySelectorAll('[data-item]').forEach((el) => el.classList.toggle('is-wanted', refs.includes(`item:${el.dataset.item}`) || (!el.hasAttribute('aria-disabled') && (el.dataset.keys ?? '').split(' ').some((key) => key && refs.includes(key)))));
      wantedRefs = refs;
      if ([...next].join() === [...wanted].join()) return;
      wanted = next;
      stale.back = true;
      stale.labels = true;
    },
    get highlighted() { return wantedRefs; },
    /** Client px rect of a node's model, or null. Its middle is on the node. */
    rectOf(id) {
      const node = nodes.get(id);
      if (!node) return null;
      const box = paperBox(node);
      const at = camera.toScreen({ x: box.left, y: box.top });
      const client = scene.getBoundingClientRect();
      return { left: client.left + at.x, top: client.top + at.y, width: box.width * camera.scale, height: box.height * camera.scale };
    },
    /** Whether a client px point is on a node's model. */
    isOver: (id, point) => nodes.has(id) && nodeAt(local({ clientX: point.x, clientY: point.y }))?.id === id,
    /** Ground position (tiles) under a client px point. */
    groundAt(point) {
      const paper = camera.toPaper(local({ clientX: point.x, clientY: point.y }));
      return FLAT.unproject(paper.x, paper.y);
    },
    /**
     * A sheet covers the canvas from this client y downwards: the selected node moves into what is left above it. null: the
     * sheet is gone, and the camera goes back, unless somebody has moved it since.
     */
    coverBelow(y) {
      const box = y === null ? null : canvas.rectOf(selected);
      if (!box) {
        if (uncovered) camera.moveTo(uncovered.at, { animate: !still() });
        if (uncovered) untouched = uncovered.untouched;
        uncovered = null;
      } else {
        uncovered ??= { at: canvas.camera, untouched };
        untouched = false;
        const client = scene.getBoundingClientRect();
        const middle = (client.top + dockHeight() + Math.min(y, client.bottom)) / 2;
        const label = 18; // it stands on top of the model
        camera.moveTo({ scale: camera.scale, x: camera.x + client.left + width / 2 - box.left - box.width / 2, y: camera.y + middle + label - box.top - box.height / 2 }, { animate: !still() });
      }
      stale.back = true;
      stale.place = true;
    },
    fit({ animate = true } = {}) {
      uncovered = null;
      untouched = true;
      camera.moveTo(fitted(), { animate: animate && last.back > 0 && !still() });
      stale.back = true;
      stale.place = true;
    },
    /** Back to the automatic layout. */
    arrange() {
      moved.clear();
      arrangeNodes();
      canvas.fit();
    },
    remove(id) {
      const node = nodes.get(id);
      const way = node?.kind.remove?.(view, node);
      if (!way) session.notify(node?.kind.id === 'locust' || node?.kind.id === 'database' ? '這個元件拿不掉，少了它就沒有流量或資料可看。' : '這裡沒有可以拿掉的東西。', 'info');
      else if (way.reason) session.notify(way.reason, 'ask');
      else way.run();
    },
    get camera() { return { scale: camera.scale, x: camera.x, y: camera.y }; },
    /** For the tests: the lines, as [{ from, to }], and what their rows of lights show, as [{ from, to, out, back }]. */
    get tracks() { return [...links.values()].map(({ from, to }) => ({ from, to })); },
    get lights() { return [...links.values()].map(({ id, from, to }) => ({ from, to, ...(lights.rows.get(id) ?? { out: 'idle', back: 'idle' }) })); },
    /** The worst level among the parts of a node: 'off' | 'ok' | 'warn' | 'full'. */
    levelOf: (id) => cards.levelOf(id),
    /** For drops.js: a node shows that something may be dropped on it. */
    changed() { stale.back = true; },
  };
  let wantedRefs = [];

  const drops = mountDrops(canvas, { session, scene });
  onDrag((payload) => {
    scene.classList.toggle('is-target', payload !== null);
    stale.back = true;
  });
  return canvas;
}

/** All knob keys of a kind, whether they are in sections or not. */
export const knobKeys = ({ knobs = [] }) => knobs.flatMap((entry) => (typeof entry === 'string' ? [entry] : entry.keys));

/** px: the largest a card gets that says everything, and the space between two. */
const FULL_CARD = { width: 222, height: 300, gap: 96 };
const EDGE = { top: 2, bottom: 3 }; // px around a card: its frame and its shadow
const MAT = '#dfe9da';
const GRID_MINOR = 'rgba(88, 122, 84, .13)';
const GRID_MAJOR = 'rgba(88, 122, 84, .26)';
