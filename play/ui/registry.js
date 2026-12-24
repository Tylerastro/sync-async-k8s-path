/**
 * Extension points. Files listed in extensions.js register here when they are imported; app.js then builds the page from
 * what is registered. What each object looks like is documented next to its register function.
 */
export const nodeKinds = new Map();
export const linkSources = [];
export const attachments = [];
export const dropTargets = [];
export const paletteGroups = new Map();
export const paletteSources = [];
export const strips = [];
export const charts = new Map();
export const controls = { byKey: new Map(), byType: new Map() };
export const mirrors = [];
export const knobGroups = new Map();

// --- canvas

/**
 * Something that stands on the canvas: a card with a head (chip) and one block per part (the figures with a gauge).
 * Registering an id again replaces the kind. `view` is canvas/view.js, `node` is one entry of instances() plus
 * { kind, w, d, x, y }, in tiles.
 *
 * {
 *   id, order,                     place along the request path: locust 0, service 20, app 40, pod 40, pgbouncer 60, database 80
 *   lane?: 'path' | 'above' | 'below', beside?: kind id     beside the path instead of in it (HPA, the machine)
 *   instances(view) -> [{ id, name?, ...anything }]     [] while it does not exist
 *   chip(view, node) -> { title, figure?, status: 'ok'|'busy'|'warn'|'bad'|'off', note,
 *                                  priority?: the figure also shows on a narrow card, where others have only their name
 *                                  spare?: the figure only repeats a block of the card, so the head does without it }
 *   figures(view, node) -> [{ label, value, share?, tone?, brief?, minor?, gauge? }]    the inspector, and the blocks of the card.
 *                                  `gauge`: { value, more?, level: 'off'|'ok'|'warn'|'full' } makes the figure a block
 *                                  (canvas/gauge.js); `brief`: { label?, value? } where the line does not fit on a card
 *   busy?(view, node) -> boolean   requests pass here now: the lines to and from it are lit (canvas/lights.js)
 *   drops?: [{ id, accepts(payload, view, node), preview(payload, view, node) -> text, drop(payload, view, node) }]
 *   remove?(view, node) -> { label, run(), reason? } | null         the Delete key and the inspector's button; reason = why not now
 *   switch?: knob key              the node is there because this knob is on: a round that wants it off points at remove()
 *   about: rich text | (view, node) -> rich text
 *   knobs: [knob keys] or [{ title, keys }]    what the inspector shows, in this order; keys the environment lacks are skipped
 *   actions?(view, node) -> [{ id, label, hint?, run(), disabled? }]
 *   mirror?: id of a registerMirror()
 *   runsHandler?: true             the endpoint's program runs here: the handler board (nodes/handler-board.js) stands above
 *   cards?(view, nodes, { flow, room: { width, height }, need(id) }) -> plan of canvas/cards.js     its own layout for the cards
 *                                  it names, instead of the automatic one (the machine lays out the cluster)
 * }
 */
export function registerNodeKind(kind) {
  nodeKinds.set(kind.id, kind);
}

/** Lines between nodes: { id, links(view, nodes: Map id -> node) -> [{ from, to, dashed?, points? (corners at right angles, instead of the usual way) }] }. */
export function registerLinks(source) {
  linkSources.push(source);
}

/**
 * A DOM card that belongs to nodes and stands above them, such as the handler board.
 * { id, hosts(view, nodes) -> [node ids] ([] hides it), create({ session, store, canvas }) -> { el, update(view),
 *     mayFold?(view), fold?(yes), size?(folded) -> { width, height } } }     for one that can make room on a crowded canvas
 */
export function registerAttachment(attachment) {
  attachments.push(attachment);
}

/** A drop on the ground: { id, accepts(payload, view), preview(payload, view) -> text, drop(payload, view, { x, y }) }. */
export function registerDropTarget(target) {
  dropTargets.push(target);
}

/** Heading of the palette: registerPaletteGroup('handler', { label, order }). */
export function registerPaletteGroup(id, group) {
  paletteGroups.set(id, group);
}

/**
 * Palette items; `items` is asked again whenever the state changes, so it can depend on the mission.
 * { group, order, items(state) -> [{
 *     id, label, hint?, note?          `hint` says what it does, in a few words
 *     picture,                         name of an icon in palette/pictures.js
 *     tone?,                           colour of a line icon and of the card's edge on hover, see [data-tone] in styles.css
 *     enabled?: boolean, reason?       a reason shows on the card and when it is used anyway
 *     payload: { kind, ... },          what the drop targets get
 *     use(session),                    click or Enter: the same effect without dragging
 *     keys?: [knob keys]               highlight(['k8s.replicas']) then marks the item
 * }] }
 */
export function registerPalette(source) {
  paletteSources.push(source);
  paletteSources.sort((a, b) => a.order - b.order);
}

/**
 * A band between the step banner and the canvas: { id, order, label: the words on its toggle in the free build,
 * create({ store, session, engine }) -> { el, update(view), frame?(view),
 *   warns?() -> boolean    something is wrong: in the free build it opens by itself } }.
 * `el.hidden` says that there is nothing to show for this setup.
 */
export function registerStrip(strip) {
  strips.push(strip);
  strips.sort((a, b) => a.order - b.order);
}

// --- panel and charts

/** See chart-defs.js for the fields. */
export function registerChart(chart) {
  charts.set(chart.id, chart);
}

/**
 * Replace the generated control of one knob (`key`) or of every knob of a `type`.
 * create({ knob, session, id }) -> { el, update(state), covers?: [other knob keys this control also edits] }
 */
export function registerControl({ key, type, create }) {
  if (key) controls.byKey.set(key, create);
  else controls.byType.set(type, create);
}

/**
 * A generated source file: { id, label, order, lang: 'python'|'yaml', when(state), lines(config, state) -> string[],
 * starts?: { kind id: the line at which the source opens for that kind of node } }.
 */
export function registerMirror(mirror) {
  mirrors.push(mirror);
  mirrors.sort((a, b) => a.order - b.order);
}

/** Heading for a Knob.group: registerKnobGroup('k8s', { label, order }). */
export function registerKnobGroup(id, group) {
  knobGroups.set(id, group);
}
