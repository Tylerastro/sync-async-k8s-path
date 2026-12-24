# 互動實驗場 (play/)

Hands-on simulator for the course. Static files, no build step, no dependencies. The numbers it produces are 模擬;
only values with a `source` are 實測.

```bash
uv run python -m http.server 8000                # from the repo root, then open http://localhost:8000/play/
node --test play/                                # engine, calibration, every mission headless, session and view logic (about 1 min)
uv run --group video python play/test/e2e.py     # headless Chrome with real mouse, touch and keys (about 12 min)
uv run --group video python play/test/e2e.py "mission b4" pan_zoom    # only the checks whose name contains one of these
```

ES modules do not load from `file://`, so open it through a server. The browser test needs Google Chrome and starts its
own server on a free port. It plays every mission to its reveal at 1440x900 and five of them on a phone, tries every drag and
the button or key that does the same, compares the blocks and lines with the snapshot (a full part is red, a queue makes the line
in front of it yellow, a failure comes back red), and fails on overlapping or cut-off cards, long tasks, console errors and
requests to anywhere but this page and Google Fonts. Cards and strips are also checked in windows of 1440x780, 1280x720 and
1100x800, up to 8 Pods with PgBouncer and HPA, and no text on a card may be below 11 px. It counts the characters on the first
screen against a limit, and opens everything that is folded away with the mouse and with the keyboard.

`play/index.js` is only the test entry; the page loads `app.js`. Engine reference: [sim/README.md](sim/README.md).

## How it fits together

`missions/` (data) -> `ui/session.js` (what the learner is doing, DOM-free) -> `ui/engine.js` -> `ui/engine-worker.js` ->
`ui/runner.js` (one run, also used by the tests) -> `sim/`. Views subscribe to the store (`ui/store.js`) and to
engine frames. `ui/extensions.js` imports every file that registers something in `ui/registry.js`.
In the console, `__play` holds `store`, `session`, `engine`, `canvas` and `shell`.

`index.html` holds the mount points, `app.js` fills them, `ui/shell.js` opens and closes the panel, the phone sheet and the
chart drawer. Every view is `mountX(root, context)` with `context = { store, engine, session, go, chapters, missions, canvas, shell }`.

| Mount point | View |
| --- | --- |
| `#scenario`, `#run` | `ui/topbar/scenario-picker.js`, `ui/topbar/run-controls.js` |
| `#palette` | `ui/canvas/palette.js`, items from `ui/palette/` |
| `#step` | `ui/panel/step-banner.js`: the next action, texts in `ui/panel/steps.js`. While a round runs it counts down (還要 N 秒, on the learner's clock, so it shrinks with the speed) and its lower edge fills. After 6 s the rest of the round is computed, see below; 看完整段 plays it to its end |
| `#round-result` (inside `#canvas`) | `ui/panel/round-result.js`: the message when a round is over, words from `ui/panel/round-summary.js` (see below) |
| `#strips` | `ui/canvas/strips.js`: load curve, live equation, connection budget; closed in the free build; inside the panel in a window narrower than 1100 px or lower than 840 px. Their style sheets ask how wide the strips are, not the window |
| `#canvas` | `ui/canvas/scene.js` |
| `#narration`, `#metrics`, `#drawer` | `ui/metrics/narration.js`, `tiles.js`, `drawer.js` |
| `#card`, `#inspector` | `ui/panel/scenario-card.js`, `ui/panel/inspector.js` |

A run is compared with 實測 only if it started on the round's exact config and nobody touched a knob on the way. 再跑一次 repeats
the round that has just ended.

A round of a question is shown for 6 s on the learner's clock (`WATCH_MS` in `app.js`); then the worker computes the rest
(`engine.skip()`), which gives the same figures as watching it, and the result comes up. It stops at a step the learner has to
do and shows another 6 s from there. A round the learner changed on the way, or asked to see in full, plays to its end, and so
does the free build. In `play/test/e2e.py` rounds play to their end unless a check calls `app.watching()`.

When a round ends, a message comes up over the lower part of the canvas: which round, up to three figures of `mission.compare`
with those of the round before, the goal marks of a repair, why a round does not count, and the first sentence of `narrate()` at
the end. It takes no focus and goes with Escape, 知道了, the next run, or a press anywhere else, which still does what it was
meant to do.

Without a fragment `play/` opens where the last visit ended (`play.last.v1` in localStorage), the first time in free build.

### Quiet by default

A learner should be able to read the first screen in a few seconds. What is not needed for the next action is folded away, one
click or key from the screen, and `quiet_by_default` in `play/test/e2e.py` holds the limits. Before you add a text, look for
the place below where it can wait.

| Where | Shown | On request |
| --- | --- | --- |
| Palette | picture, name, and a `badge` for a count the learner changes; in a mission only what it uses | the `note` and `hint` of an item in a tip (`ui/tip.js`), on hover and keyboard focus |
| Above the canvas | nothing in the free build; in a mission the strip it is about | a toggle in the lower left corner of the canvas. A strip whose `warns()` is true opens by itself, once |
| Step banner | one action of at most 20 characters. The free build leads through run, add, look, then the banner goes | what the mission shows and the full task are in the panel |
| Card | its name, and one block per part: name and pressure. At rest without the line below the figure | the inspector has every figure in full |
| Legend | its button | remembered in `play.legend.v1` |
| Endpoint board | one line in the free build; open in a mission that is about the endpoint | hover, click, Enter, or while a block is dragged |
| Tiles | the first `MAIN` (5) of `tilesFor()`: RPS, failures, p95 and the two that name the bottleneck | 更多, up to 8; every chart in the drawer |
| Narration | the first sentence of `narrate()`, so put the more important cause first | 細節 |
| Panel | free build: one sentence and the environment. Mission: what it shows in plain words (`brief`); its rounds come with the first run or the first change. Nothing is asked and a round can start at once; the 「先押注」 questions stay in `course/`. Reveal: first paragraph, main table with sources; a diagnosis names its bottleneck first | `fold()` in `ui/panel/scenario-card.js` |

The sandbox keeps its setup in the address (`ui/share.js`): `play/#sandbox?env=k8s&k8s.replicas=4&endpoint.program=db:20~cpu:5`
holds the environment and every knob that differs from its start.

## The canvas

Every node is a card: a DOM element with a head (name, state, sometimes one figure) and one block per part. The lines between
cards and the ground are drawn on 2D canvases below them. There is one picture, flat; nothing stands for a single request.

One frame in `ui/canvas/scene.js`:

1. Every node kind lists its `instances(view)`: nothing is on the canvas that the snapshot does not contain.
2. `cards.js` plans the cards for the room there is (`pathCards`), or the kind does it for its world with `cards()`, as the
   machine does for the cluster (`ui/nodes/k8s-cards.js`). Without a plan (the compose path in a roomy window) cards size
   themselves and `layout.js` places them along the request path. A card the learner dragged stays where it was put until 整理.
3. `flat.js` fills the cards from `figures(view, node)`; `labels.js` keeps the heads from `chip(view, node)`.
4. `links.js` lays lines between the pairs that `registerLinks` sources name; `lights.js` says what colour they have.

### Blocks

A figure with `gauge: { value, more, level }` is a block on the card (`gauge.js`); the others are in the inspector only.

| Level | Colour | Means |
| --- | --- | --- |
| `off` | grey | nobody uses it |
| `ok` | green | room left |
| `warn` | yellow | nearly full, or somebody waits |
| `full` | red | full and somebody waits, or it does not work at all |

`levelOf(share, { waiting, stuck, queues })` decides: a part that counts who waits for it (`queues`) is red only when somebody
does. A planned card is one line per block and no higher than its blocks (`snug()`); where not all fit, those in trouble stay.
A figure has a `brief` name for narrow cards, and `minor: true` if it may be left out there. A head figure that only repeats
a block is `spare` and not shown; `priority` keeps one on a narrow card.

### Lines

A line has two rows of lights: requests on the way there (`out`), answers on the way back (`back`).

| Row | Rule in `lights.js` |
| --- | --- |
| grey | nothing went over it for 1.2 s; a dashed line carries no new requests |
| green | both nodes are `busy()` |
| yellow (`out`) | the node it leads to has a red block: requests arrive and queue |
| red (`back`) | a failure ended in a process behind it, for 1.6 s. One that reached no process colours the first stretch |

The glow that runs along a lit row moves at 42 px a second whatever the traffic is: it shows direction, not volume. It stands
still while the run is paused and with `prefers-reduced-motion`. The clock of the lights only runs while the simulation does.

The view is fitted when nodes come or go, not when a figure or the handler changes: the handler board keeps its size and its
corner, and the fit keeps the cards away from it. Whoever moves the camera keeps it until the next question.

In the free build the connection budget is one line above the canvas once it is open, and 細節 opens the rest. The handler board is
one line too (`foldBoards()` in `scene.js`) and opens over the picture, which stays where it is. When the banner or a strip comes or goes, the
picture stays where it is on the screen as long as all of it is still in sight (`slide()`).

`camera.js` has pan, zoom and fit. Text on a card is never below 11 px in the fitted view: `cards.js` gives the cards fewer and
shorter lines before it lets the scene get larger than the canvas; then a finger or the wheel moves the picture. `offers.js`
decides what the learner may change: everything in free build, in a mission what it lists in `focus`, `palette`, `actions` or a
round's `learner`.

`mountCanvas()` returns what other views use: `select(id)`, `onSelect(fn)`, `selected`, `node(id)`, `highlight(refs)` (node id,
kind id, knob key or `item:<palette id>`), `rectOf(id)` in client px, `fit()`, `arrange()`, `remove(id)`, `coverBelow(y)` for a
sheet over its lower part, `corner` for the toggles in its lower left corner, and for the tests `tracks`, `lights`
(`[{ from, to, out, back }]`) and `levelOf(id)`. Stable attributes for tests: `data-node`, `data-kind`, `data-status`,
`data-card`, `data-level`, `data-item`, `data-drop`, `data-block`, `data-tile`, `data-knob`, `data-action`, `data-do`,
`data-chip`. `play/test/e2e.py` finds its way by them.

The pictures in the palette are icons that others have published, in `ui/palette/pictures.js`: Lucide line icons, the
Kubernetes icon set for Pod and HPA, and PgBouncer's logo. An item names one with `picture`. A new item takes the icon of
its project if there is one, else a Lucide icon; nothing is drawn by hand.

## Calibration table

The table in 模型假設 (`ui/model-panel.js`) reads precomputed results. After a change to the engine or its parameters run
`node play/sim/write-calibration-table.js`; a test fails while the table is out of date.

## Adding things

| What | Where |
| --- | --- |
| Mission | `missions/chN.js`: `defineMission({...})`, fields in `missions/define.js`, examples in `ch1.js`, `terms` from `missions/glossary.js`. `labRun('a5_async_pool10', {...})` brings config, length, 實測 and gaps of a phase A scenario |
| Kubernetes mission | the same with `k8sRun('c2_s_direct', {...})` from `missions/k8s-runs.js`; list `k8s.replicas` or `pgbouncer.enabled` in `focus` to make Pods or PgBouncer draggable |
| Diagnosis (find the bottleneck, then repair it) | `missions/diagnose.js`: `diagnosis({ no, base, repair, saw, ... })`. `signs` are the 實測 numbers shown with the `brief`, which says what to do and not who the bottleneck is. The last round is `free: true`: no target, the learner picks among `focus` (the repair plus at least three decoys), `goal` says when it is repaired, `decoys` give a dead end its `why`, and the run's `config` is what 看一種解法 applies. Cases of one environment share options and `focus`, so neither gives the answer away; the reveal names the bottleneck (`answer`) |
| Metric of the comparison table | `METRICS` in `missions/define.js`; a number beyond its `tolerance` needs a gap text |
| 實測 number | `sim/calibration.js` or `sim/k8s/calibration.js`, plus its row and column in `sim/test/lab-tables.test.js` |
| Topology | one import and one line in `ui/topologies.js`; its knobs then appear by themselves |
| Knob group title | `registerKnobGroup('k8s', { label, order })` |
| Custom control | `registerControl({ key or type, create({ knob, session, id }) -> { el, update(state, goal), covers? } })` |
| One-off button | `actions(view, node)` of the node it acts on, behind `mayTrigger(state, id)`; missions list the id in `actions` |
| Sentence below the canvas | `narrate()` in `ui/narrate.js`, for a cluster `narrateK8s()` in `ui/narrate-k8s.js`; what follows the first 。 waits behind 細節 |
| Message to the learner | `session.notify(text, tone)`; `ui/notice.js` shows it |
| Chart | `registerChart({...})`, fields in `ui/chart-defs.js`; missions list ids in `charts` |
| Node on the canvas | `ui/nodes/<name>.js`: `registerNodeKind({ id, order, instances, chip, figures, busy, about, knobs, ... })`, all fields in `ui/registry.js`; then one import in `ui/extensions.js`. `ui/nodes/database.js` is a short complete example |
| What the inspector shows | fields of the node kind: `about`, `figures(view, node)`, `knobs`, `actions(view, node)`, `remove(view, node)`, `mirror`. A kind that a knob switches on names it in `switch`, so that a round that wants it gone can point at it |
| Block on a card | a figure of the node kind with `gauge: { value, more, level }`, see 'Blocks' |
| Metric tile | `TILES` in `ui/metrics/tile-defs.js`; a mission gets the tiles of its `charts`, the first two of them without 更多 |
| Line between nodes | `registerLinks({ id, links(view, nodes) -> [{ from, to, dashed? }] })` |
| Colours and pace of the lines | `LIGHTS`, `LED` and `GLOW` in `ui/canvas/lights.js`; the legend follows |
| What the message at the end of a round says | `roundSummary()` in `ui/panel/round-summary.js`; its figures are the keys of the mission's `compare` |
| Palette item | `registerPalette({ group, order, items(state) })` in `ui/palette/`, with `picture` (an icon of `ui/palette/pictures.js`), `payload` for the drag, `use(session)` for click and Enter, and `badge` for a live count; a new group with `registerPaletteGroup(id, { label, order })` |
| Drop target on a node | `drops: [{ id, accepts, preview, drop }]` of the node kind; `preview` is the text at the pointer. What only one kind of node takes may be dropped anywhere on the canvas |
| Drop target on the ground | `registerDropTarget({ id, accepts, preview, drop })`; knobs of Kubernetes go through `patchAnywhere()` in `ui/canvas/offers.js`. From the single container it switches the environment (`switchEnvironment()`), takes along what the learner has built and says what had to change |
| Card above a node | `registerAttachment({ id, hosts, create })`, see `ui/nodes/handler-board.js`. The handler has a second editor in the inspector, `ui/nodes/handler-editor.js`; both use `ui/nodes/handler-program.js` |
| Memory and cores of a model | `ui/nodes/resources.js` |
| Strip above the canvas | `registerStrip({ id, order, label, create -> { el, update?, frame?, warns? } })`; `label` is its toggle in the free build |
| Source mirror | `registerMirror({ id, label, order, lang, when, lines(config, state), starts? })`; changed lines are highlighted for you, `starts` says where it opens for a kind of node |
| Live equation above the canvas | `FORMULAS` in `ui/formulas.js`; a mission names one in `formula` |
| Load curve | nothing to add: whenever `load.mode` is `'curve'`, Locust's inspector has the editor and a strip above the canvas shows where the run is (`ui/curve-editor.js`, arithmetic in `ui/curve-math.js`) |
| Other drag and drop | `makeDraggable()` and `addDropZone()` in `ui/dnd.js`; always add a button or a key that does the same |
| Row of tabs | `tabKeys()` and `chooseTab()` in `ui/tabs.js` |
| Start of the free build | `sandbox` of a topology in `ui/topologies.js`. It has to leave room for what the card suggests: a second worker must get its connections |

Styles: `styles.css` has the tokens, base elements, page layout and what lies on the canvas; every other view has its own file
in `ui/css/`. Text colours (`--sync`, `--async`, `--ok`, `--bad`, ...) reach 4.5:1 on the light grounds, which a test checks; the
`*-fill` tones are for shapes and `*-soft` for areas. `data-tone="sync|async|db|ok|warn|bad"` on an element sets `--tone` and `--tone-text`.
