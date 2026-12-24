"""Browser test of 互動實驗場: uv run --group video python play/test/e2e.py [part of a check's name ...]

Serves the repo under the same subpath as GitHub Pages, on a free port, and drives headless Chrome with real mouse, touch
and keyboard events. What they did is read from the session. Fails on a wrong result, any console error, page error or
failed request, and on any request that leaves the machine for something other than Google Fonts.
"""

import functools
import re
import sys
import threading
import time
import traceback
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import urlopen

from playwright.sync_api import TimeoutError as PlaywrightTimeout
from playwright.sync_api import Browser, BrowserContext, ConsoleMessage, Locator, Page, Request, Response, sync_playwright

REPO = Path(__file__).resolve().parents[2]
PREFIX = "/sync-async-k8s-path/"
FONT_HOSTS = {"fonts.googleapis.com", "fonts.gstatic.com"}
RUN_TIMEOUT = 120_000
LONGEST_TASK_MS = 100


# --- the server and what goes wrong in the page


class SubpathHandler(SimpleHTTPRequestHandler):
    """Only what is below PREFIX exists, so an absolute URL in the page shows up as a 404."""

    def translate_path(self, path: str) -> str:
        if not path.startswith(PREFIX):
            return str(REPO / "no-such-file")
        return super().translate_path("/" + path[len(PREFIX) :])

    def log_message(self, *_args: object) -> None:
        pass


@contextmanager
def serve() -> Iterator[str]:
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(SubpathHandler, directory=str(REPO)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_port}{PREFIX}"
    finally:
        server.shutdown()
        server.server_close()


def fonts_reachable() -> bool:
    """A network that swallows requests would keep every page waiting for its fonts; then the fallbacks are tested."""
    try:
        with urlopen("https://fonts.googleapis.com/css2?family=IBM+Plex+Mono", timeout=3):
            return True
    except (URLError, TimeoutError):
        print("note: Google Fonts does not answer, testing with the fallback fonts", flush=True)
        return False


class Problems:
    """Everything the pages of a browser context complain about."""

    def __init__(self, context: BrowserContext, host: str) -> None:
        self.found: list[str] = []
        self.host = host
        context.on("console", self._console)
        context.on("weberror", lambda e: self.found.append(f"page error: {e.error}"))
        context.on("request", self._request)
        context.on("response", self._response)

    def _console(self, message: ConsoleMessage) -> None:
        if message.type != "error" or urlsplit(message.location.get("url", "")).hostname in FONT_HOSTS:
            return  # without internet access the fonts fail to load; the page works with its fallbacks
        self.found.append(f"console error: {message.text}")

    def _request(self, request: Request) -> None:
        url = urlsplit(request.url)
        if url.scheme not in ("data", "blob") and url.netloc != self.host and url.hostname not in FONT_HOSTS:
            self.found.append(f"unexpected request: {request.url}")

    def _response(self, response: Response) -> None:
        if urlsplit(response.url).netloc == self.host and response.status >= 400:
            self.found.append(f"HTTP {response.status}: {response.url}")

    def take(self) -> list[str]:
        found, self.found = self.found, []
        return found


# --- what is on the screen


@dataclass(frozen=True)
class Point:
    x: float
    y: float

    def by(self, dx: float, dy: float) -> "Point":
        return Point(self.x + dx, self.y + dy)


@dataclass(frozen=True)
class Box:
    left: float
    top: float
    width: float
    height: float

    @property
    def right(self) -> float:
        return self.left + self.width

    @property
    def bottom(self) -> float:
        return self.top + self.height

    @property
    def centre(self) -> Point:
        return Point(self.left + self.width / 2, self.top + self.height / 2)

    def overlaps(self, other: "Box", slack: float = 1) -> bool:
        return min(self.right, other.right) - max(self.left, other.left) > slack and min(self.bottom, other.bottom) - max(self.top, other.top) > slack

    def holds(self, other: "Box", slack: float = 1) -> bool:
        return other.left >= self.left - slack and other.right <= self.right + slack and other.top >= self.top - slack and other.bottom <= self.bottom + slack


@dataclass(frozen=True)
class Label:
    """Something with text on the canvas."""

    name: str
    text: str
    box: Box


@dataclass(frozen=True)
class Camera:
    scale: float
    x: float
    y: float


@dataclass(frozen=True)
class Spot:
    """Where a node stands, in tiles."""

    x: float
    y: float


@dataclass(frozen=True)
class Crowd:
    """What Locust's users are doing, as the simulator reports it."""

    users: int
    waiting: int
    thinking: int
    abandoned: int


@dataclass(frozen=True)
class Light:
    """A line between two nodes: the colour of its row of requests and of its row of answers."""

    start: str
    end: str
    out: str
    back: str


@dataclass(frozen=True)
class Pressure:
    """Who waits in a queue, which nodes have a part that is full, which cards show a red block, and the lines."""

    waiting: int
    full: list[str]
    red: list[str]
    lights: list[Light]


@dataclass(frozen=True)
class CurvePoint:
    t: float
    users: float


def expect(condition: object, what: str) -> None:
    if not condition:
        raise AssertionError(what)


# A point of a node's model that the mouse can reach: no label, board or button on it, and no other model in front.
REACHABLE = """(id) => {
    const r = __play.canvas.rectOf(id);
    const middle = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    const found = [];
    for (let i = 1; i < 16; i++) for (let k = 1; k < 16; k++) {
        const p = { x: r.left + (r.width * i) / 16, y: r.top + (r.height * k) / 16 };
        const top = document.elementFromPoint(p.x, p.y);
        if (!top?.closest('.scene') || top.closest('.node-chip, .attachment, .scene-hud, .scene-corner') || !__play.canvas.isOver(id, p)) continue;
        found.push({ ...p, away: Math.hypot(p.x - middle.x, p.y - middle.y) });
    }
    return found.sort((a, b) => a.away - b.away)[0] ?? null;
}"""

LABELS = """() => [...document.querySelectorAll('.scene [data-card], .scene .attachment, .scene-hud, .scene .scene-corner, .scene .legend-list')]
    .filter((el) => el.offsetWidth > 0 && getComputedStyle(el).visibility !== 'hidden')
    .map((el) => {
        const r = el.getBoundingClientRect();
        const name = el.dataset.card ? `card of ${el.dataset.card}` : el.className;
        return { name, text: el.textContent.slice(0, 40), box: { left: r.left, top: r.top, width: r.width, height: r.height } };
    })"""

# One moment of the canvas: the queues of the simulator, and what the blocks and the lines say about them.
PRESSURE = """() => {
    const { canvas } = __play;
    const QUEUES = ['loop_queue', 'thread_queue', 'pool_queue', 'tx_queue'];
    return {
        waiting: canvas.view.snapshot.requests.filter((req) => QUEUES.includes(req.stage)).length,
        full: canvas.nodes.filter((node) => canvas.levelOf(node.id) === 'full').map((node) => node.id),
        red: [...new Set([...document.querySelectorAll('.scene [data-node] .gauge[data-level="full"]')].map((el) => el.closest('[data-node]').dataset.node))],
        lights: canvas.lights,
    };
}"""

# The two canvases as pictures.
PICTURE = "() => [...document.querySelectorAll('.scene canvas')].map((canvas) => canvas.toDataURL()).join()"

# Two animation frames with the same picture: the camera has arrived and no node is on its way.
STILL = """() => new Promise((done) => {
    const look = () => JSON.stringify([__play.canvas.camera, __play.canvas.nodes.map((n) => [n.id, n.x, n.y])]);
    let before = look();
    let same = 0;
    const tick = () => {
        const now = look();
        same = now === before ? same + 1 : 0;
        before = now;
        if (same >= 3) done(); else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
})"""


class App:
    """The page as somebody sees it who can point, type and read the session."""

    def __init__(self, page: Page, base: str, *, fonts: bool = True) -> None:
        self.page = page
        self.base = base
        self.fonts = fonts

    # reading

    def open(self, address: str) -> None:
        self.page.goto("about:blank")  # a changed fragment alone would not reload
        self.page.goto(f"{self.base}play/#{address}")
        self.ready()

    def ready(self) -> None:
        self.until("() => globalThis.__play?.canvas.nodes.length > 0 && document.querySelector('[data-chip]')?.offsetWidth > 0")
        # Here a round plays to its end, so that each check decides how long it looks. watching() is what a visitor has.
        self.page.evaluate("() => { __play.watchMs ??= __play.session.watchMs; __play.session.watchMs = null; }")
        if self.fonts:  # labels get another size, and the view is fitted once more
            self.until("() => document.querySelector('link[media=print]') === null && document.fonts.status === 'loaded'")
        self.still()

    def still(self) -> None:
        self.page.evaluate(STILL)

    def watching(self) -> None:
        """As a visitor has it: a round is shown for a few seconds, then the rest of it is computed."""
        self.page.evaluate("""() => {
            __play.session.watchMs = __play.watchMs;
            globalThis.__skipped = null;  // simulated ms at which the computing began, of the last round that had it
            __play.store.subscribe((state, prev) => { if (state.finishing && !prev.finishing) __skipped = state.t; });
        }""")

    def until(self, expression: str, arg: Any = None, timeout: int = 10_000) -> None:
        self.page.wait_for_function(expression, arg=arg, timeout=timeout)

    def state(self, path: str) -> Any:
        return self.page.evaluate("path => path.split('.').reduce((node, key) => node?.[key], __play.store.get())", path)

    def config(self, path: str) -> Any:
        return self.state(f"config.{path}")

    def until_config(self, path: str, value: Any) -> None:
        self.until("([path, value]) => JSON.stringify(path.split('.').reduce((n, k) => n?.[k], __play.store.get().config)) === JSON.stringify(value)", [path, value])

    @property
    def program(self) -> list[str]:
        return [block["type"] for block in self.config("endpoint.program")]

    @property
    def curve(self) -> list[CurvePoint]:
        return [CurvePoint(**point) for point in self.config("load.curve")]

    @property
    def node_ids(self) -> list[str]:
        return self.page.evaluate("__play.canvas.nodes.map((node) => node.id)")

    @property
    def pods(self) -> list[str]:
        return self.page.evaluate("__play.canvas.nodes.filter((node) => node.kind.id === 'pod').map((node) => node.id)")

    @property
    def camera(self) -> Camera:
        return Camera(**self.page.evaluate("__play.canvas.camera"))

    def spot(self, node: str) -> Spot:
        return Spot(**self.page.evaluate("id => { const { x, y } = __play.canvas.node(id); return { x, y }; }", node))

    def box(self, target: str | Locator) -> Box:
        found = (self.page.locator(target).first if isinstance(target, str) else target).bounding_box()
        expect(found, f"{target} is not on the page")
        return Box(found["x"], found["y"], found["width"], found["height"])

    def text(self, selector: str) -> str:
        return self.page.locator(selector).first.inner_text()

    def count(self, selector: str) -> int:
        return self.page.locator(selector).count()

    def labels(self) -> list[Label]:
        return [Label(found["name"], found["text"], Box(**found["box"])) for found in self.page.evaluate(LABELS)]

    def lights(self) -> list[Light]:
        return [Light(found["from"], found["to"], found["out"], found["back"]) for found in self.page.evaluate("__play.canvas.lights")]

    def light(self, start: str, end: str) -> Light:
        return next(light for light in self.lights() if light.start == start and light.end == end)

    def pressure(self) -> Pressure:
        found = self.page.evaluate(PRESSURE)
        return Pressure(found["waiting"], found["full"], found["red"], [Light(one["from"], one["to"], one["out"], one["back"]) for one in found["lights"]])

    def block(self, node: str, name: str) -> Locator:
        """The block of one part on the card of a node."""
        return self.page.locator(f'[data-card="{node}"] .gauge').filter(has=self.page.locator(".g-name", has_text=name)).first

    @property
    def figures(self) -> list[str]:
        """The live figures in the inspector, line by line."""
        return self.page.locator("#inspector .figures > div").evaluate_all("(rows) => rows.map((row) => row.textContent)")

    @property
    def values(self) -> dict[str, str]:
        """The same by name."""
        return dict(self.page.locator("#inspector .figures > div").evaluate_all("(rows) => rows.map((row) => [row.querySelector('dt').textContent.trim(), row.querySelector('dd').textContent.trim()])"))

    def reachable(self, selector: str) -> bool:
        """On the screen, and nothing such as a sheet or a fixed bar lies on top of it."""
        return self.page.locator(selector).first.evaluate("""(el) => {
            const r = el.getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && top !== null && el.contains(top);
        }""")

    def no_sideways_scroll(self) -> None:
        wide = self.page.evaluate("document.documentElement.scrollWidth - innerWidth")
        expect(wide <= 0, f"the page is {wide}px wider than the window")

    # pointing

    def open_board(self) -> None:
        """In the free build the endpoint is one line until somebody asks for the board, which then stays open."""
        line = self.page.locator(".board-line")
        if line.is_visible() and self.text(".line-hint") != "收起":
            line.click()
            self.page.locator(".lane.on").wait_for()

    def at(self, selector: str) -> Point:
        self.still()  # the board follows the camera, and the camera follows the board
        if ".lane-" in selector:
            self.open_board()
        target = self.page.locator(selector).first
        target.scroll_into_view_if_needed()
        return self.box(target).centre

    def item(self, item: str) -> Point:
        return self.at(f'[data-item="{item}"]')

    def on(self, node: str) -> Point:
        self.still()
        found = self.page.evaluate(REACHABLE, node)
        expect(found, f"nothing of {node} can be reached with the mouse")
        return Point(found["x"], found["y"])

    def empty_ground(self) -> Point:
        """A point of the canvas without a node or a label."""
        self.still()
        found = self.page.evaluate("""() => {
            const r = document.querySelector('.scene').getBoundingClientRect();
            for (let y = r.bottom - 70; y > r.top + 20; y -= 12) for (let x = r.left + 30; x < r.right - 30; x += 24) {
                const free = [[0, 0], [40, 20], [80, 40]].every(([dx, dy]) => {
                    const p = { x: x + dx, y: y - dy };
                    const top = document.elementFromPoint(p.x, p.y);
                    return top?.closest('.scene') && !top.closest('.node-chip, .attachment, .scene-hud, .scene-corner') && !__play.canvas.nodes.some((n) => __play.canvas.isOver(n.id, p));
                });
                if (free) return { x, y };
            }
            return null;
        }""")
        expect(found, "there is no empty ground on the canvas")
        return Point(found["x"], found["y"])

    def hold(self, start: Point, end: Point) -> None:
        """A drag that has not been let go of yet."""
        mouse = self.page.mouse
        mouse.move(start.x, start.y)
        mouse.down()
        mouse.move(start.x + 8, start.y + 4)
        mouse.move(end.x, end.y, steps=12)
        self.page.wait_for_timeout(120)

    def drag(self, start: Point, end: Point) -> None:
        self.hold(start, end)
        self.page.mouse.up()
        self.page.wait_for_timeout(120)

    def click(self, point: Point) -> None:
        self.page.mouse.click(point.x, point.y)

    def press(self, selector: str, key: str = "Enter") -> None:
        """A key on an element, for checks of what the key does; how the focus gets there is checked in keyboard_mission."""
        if ".lane-" in selector:
            self.open_board()
        self.page.locator(selector).first.focus()
        self.page.keyboard.press(key)
        self.page.wait_for_timeout(120)

    def do(self, what: str) -> None:
        self.page.locator(f'[data-do="{what}"]').first.click()

    def hint(self) -> str:
        """What the pointer says a drop would do."""
        shown = self.page.locator(".drag-ghost .drag-hint")
        return shown.inner_text() if shown.is_visible() else ""

    # running

    def select(self, node: str) -> None:
        self.page.locator(f'[data-chip="{node}"]').click()
        self.until("id => __play.canvas.selected === id", node)

    def speed(self, times: int) -> None:
        self.page.locator("select[name=speed]").select_option(str(times))

    def play_until(self, ms: int) -> None:
        if self.state("phase") != "running":
            self.do("play")
        self.until("ms => __play.store.get().t > ms", ms, RUN_TIMEOUT)

    def finish_round(self, done: int) -> None:
        """Compute the current round to its end. `done`: how many rounds have a result afterwards."""
        self.do("finish")
        self.until("n => Object.keys(__play.store.get().results).length === n", done, RUN_TIMEOUT)


def record_crowd(app: App) -> None:
    app.page.evaluate("""() => {
        globalThis.__crowd = [];
        __play.engine.onFrame(({ snapshot }) => {
            const { users, waiting, thinking, abandoned } = snapshot.topology.attacker;
            __crowd.push({ users, waiting, thinking, abandoned });
        });
    }""")


# --- missions


def repair_round(app: App, done: int) -> None:
    """A diagnosis' free round: nothing is marked and nothing is done for the learner. As it is the system falls short; the repair on offer works."""
    expect(app.count(".node.is-wanted, .item.is-wanted") == 0, "a repair round marks where to go")
    expect(not app.page.locator("[data-do=step]").is_visible() and not app.page.locator("[data-do=show-me]").is_visible(), "the banner offers to do the repair")
    expect(len(app.text(".step-text")) <= 20, f"the step is {app.text('.step-text')}")
    app.do("reset")  # 再跑一次 would be the round before once more
    app.do("play")
    app.do("finish")
    app.until("() => __play.store.get().phase === 'done'", timeout=RUN_TIMEOUT)
    expect(app.state("lastRun.recorded") is False and app.count(".attempt .miss") >= 1, "the system as it is counts as repaired")
    expect("什麼都沒改" in app.text(".attempt") and app.count("#notice .notice-card") == 0, "the card does not say that nothing was changed, or a message says it twice")
    app.do("stuck")
    app.do("solution")
    expect("一種解法" in app.text("#notice"), "nothing says what the repair is")
    app.page.locator("[data-do=step]").wait_for()
    app.do("step")
    app.until("() => ['running', 'done'].includes(__play.store.get().phase)")
    app.finish_round(done + 1)


def walk_mission(app: App, mission: str) -> None:
    """Every round and the reveal, through the banner, with nothing asked first. Every step says where it is to be done."""
    app.open(mission)
    expect(app.state("mission.id") == mission, "opened another mission")
    expect(app.state("mode") == "mission" and not app.page.locator("#share").is_visible(), "a mission is not a setup to share")
    rounds = app.page.evaluate("__play.store.get().mission.runs.length")
    expect(app.count("#card input") == 0, "the card asks for an answer")
    for done in range(rounds):
        if app.page.evaluate("__play.session.run.free === true"):
            repair_round(app, done)
            continue
        if app.page.evaluate("__play.session.remaining().length") > 0:
            expect(app.count(".node.is-wanted, .item.is-wanted") > 0, f"round {done + 1}: nothing on the canvas is marked")
            app.do("show-me")
            shown = app.page.evaluate("document.activeElement.closest('#inspector :is([data-knob], [data-action]), .item.is-wanted, .handler-board') !== null")
            expect(shown, f"round {done + 1}: 帶我去 leads nowhere")
            app.do("step")  # 幫我調好
            expect(app.page.evaluate("__play.session.remaining().length") == 0, f"round {done + 1}: 幫我調好 left something")
        app.page.locator("[data-do=step]").wait_for()
        app.do("step")  # 跑第 n 輪
        app.until("() => ['running', 'done'].includes(__play.store.get().phase)")
        app.finish_round(done + 1)
    app.do("step")  # 對照實測
    reveal = app.page.locator(".reveal")
    reveal.wait_for()
    claims = app.page.evaluate("__play.store.get().revealed.claims.filter((claim) => !claim.ok).map((claim) => claim.text)")
    expect(not claims, f"claims not supported: {claims}")
    expect(app.state("revealed.outcome") == app.state("mission.answer"), "the simulation comes to something else than the lab")
    expect(reveal.locator(".compare tbody tr").count() >= rounds, "the comparison table is incomplete")
    if app.state("mission.kind") == "diagnose":
        expect(app.count(".signs > div") >= 3 and "這次用的解法" in app.text(".repair"), "the dashboard or the repair is missing")
    expect(reveal.locator(".source a").count() >= 1, "no source for the 實測 numbers")
    expect(app.page.evaluate("id => JSON.parse(localStorage.getItem('play.progress.v1'))[id].done", mission) is True, "the progress was not kept")
    cut = app.page.evaluate("[...document.querySelectorAll('.tile-title, .tile-value')].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent)")
    expect(not cut, f"wider than their tile: {cut}")
    app.no_sideways_scroll()


def diagnosis_by_hand(app: App) -> None:
    """dx1 as somebody does it who tries the wrong knob first: the card does not name the bottleneck, a dead end says why, the own repair counts."""
    app.open("dx1")
    expect([app.text(".signs dd"), app.count(".signs > div")] == ["153", 3], "the dashboard of the lab is not there")
    expect("連線池" not in app.text("#card h1") and app.count("#strips .strip > *:visible") == 0, "something gives the bottleneck away before a round ran")
    app.do("step")
    app.finish_round(1)
    expect(app.text(".step-text") == "選一個旋鈕，動手修" and app.state("config.pool.size") == 10, f"round 2 begins with {app.text('.step-text')}")
    app.select("app")
    names = app.page.locator("#inspector [data-knob]:visible").evaluate_all("(slots) => slots.map((slot) => slot.dataset.knob)")
    expect({"pool.size", "server.threadpool", "server.layer", "server.cpuLimit", "endpoint.kind"} <= set(names), f"the knobs on offer are {names}")
    expect(app.count("#inspector .knob-slot.wanted") == 0 and not app.page.locator("#inspector [data-do=goal]:visible").count(), "the inspector says which knob it is")
    app.page.locator("#knob-server-threadpool").fill("160")
    app.page.keyboard.press("Enter")
    app.until_config("server.threadpool", 160)
    expect(app.text(".step-text") == "改好了，跑跑看", f"after a change the banner says {app.text('.step-text')}")
    app.do("step")
    app.do("finish")
    app.until("() => __play.store.get().phase === 'done'", timeout=RUN_TIMEOUT)
    expect(app.state("results.repair") is None and app.state("attempts.repair.tries") == 1, "a dead end was recorded")
    expect("threadpool" in app.text("#notice"), "behind the inspector, nothing says why the try fell short")
    app.page.locator("#tab-card").click()
    expect("threadpool" in app.text(".attempt .why"), f"the dead end says {app.text('.attempt')}")
    expect(app.text(".step-text") == "還沒修好，換個做法" and not app.page.locator("[data-do=step]").is_visible(), "the banner offers the same run again")
    app.page.locator("#tab-inspector").click()  # the container is still selected
    app.page.locator("#knob-pool-size").fill("50")
    app.page.keyboard.press("Enter")
    app.until_config("pool.size", 50)
    app.do("step")
    app.finish_round(2)
    app.do("step")
    reveal = app.page.locator(".reveal")
    reveal.wait_for()
    expect("你的修法" in app.text(".repair") and "pool_size" in app.text(".repair") and "threadpool" in app.text(".repair"), f"the reveal says {app.text('.repair')}")
    expect("連線池" in app.text(".verdict"), "the reveal does not name the bottleneck")
    expect(reveal.locator(".symptoms li").count() == 1, "the row of the course's table is missing")


def mission_by_hand(app: App) -> None:
    """A3 as its tasks say it, with the mouse only: replace the block, take it to the other lane, replace it again."""
    app.open("a3")
    app.finish_round(1)
    expect("平均" in app.text('[data-tile="rps"]'), "the RPS of a finished round is not its average")
    app.do("play")  # 再跑一次 is the same round again, whatever the next one needs
    expect(app.state("tainted") is False and app.state("runIndex") == 0 and app.program == ["awaitIO"], "再跑一次 runs something else")
    app.do("finish")
    app.until("() => __play.store.get().phase === 'done'", timeout=RUN_TIMEOUT)
    app.drag(app.item("blockingIO-1000"), app.at(".lane-async .chip"))
    expect(app.program == ["blockingIO"] and app.page.evaluate("__play.session.remaining().length") == 0, f"round 2: {app.config('endpoint')}")
    app.finish_round(2)
    app.drag(app.item("blockingIO-1000"), app.at(".lane-sync"))
    expect(app.config("endpoint.kind") == "sync" and app.page.evaluate("__play.session.remaining().length") == 0, f"round 3: {app.config('endpoint')}")
    app.finish_round(3)
    app.drag(app.item("cpu-84"), app.at(".lane-async"))
    app.finish_round(4)
    app.do("reveal")
    expect(app.page.locator(".reveal").is_visible(), "no reveal")


def mission_by_click(app: App) -> None:
    """The same without dragging: a click takes the place of the wrong block, and a block too many can be found."""
    app.open("a3")
    app.finish_round(1)
    app.page.locator('[data-item="blockingIO-1000"]').click()
    expect(app.program == ["blockingIO"] and "換掉" in app.text("#notice"), f"a click on the block: {app.program}, {app.text('#notice')}")
    app.page.evaluate("__play.session.set('endpoint.program', [{ type: 'awaitIO', ms: 1000 }, { type: 'blockingIO', ms: 1000 }])")
    app.page.locator(".chip.surplus").wait_for()
    expect("多了積木" in app.text(".step-text") and app.count(".chip.surplus") == 1, f"the banner says {app.text('.step-text')}")
    app.do("show-me")
    app.page.keyboard.press("Enter")
    expect(app.program == ["blockingIO"], f"帶我去 does not lead to the block that is too many: {app.program}")


def prompt_on_canvas(app: App) -> None:
    """B4 stops in the middle of a round. The Deployment is marked, and its own button goes on."""
    app.open("b4")
    app.speed(20)
    app.do("step")
    app.until("() => __play.store.get().phase === 'waiting'", timeout=30_000)
    expect(app.count('.node.is-wanted[data-node="deployment"]') == 1, "the Deployment is not marked")
    expect(app.text("[data-do=step]") == app.text("[data-do=prompt]") == "換版", "the buttons are not called like the one on the Deployment")
    app.click(app.on("deployment"))
    app.page.locator("#inspector [data-action=rollout]").click()
    app.until("() => __play.store.get().phase === 'running'")
    expect(app.state("tainted") is False, "doing the step by hand made the run not comparable")
    app.until("() => __play.canvas.view.topo.deployment.rollout.status === 'progressing'")
    app.finish_round(1)


def not_comparable(app: App) -> None:
    """A knob that moves during a run counts at once, and the run is not held against the lab."""
    app.open("a1")
    app.do("step")
    app.play_until(1000)
    app.select("locust")
    app.page.locator("#knob-load-users").fill("40")
    app.page.keyboard.press("Enter")
    app.until("() => __play.store.get().tainted")
    app.until("() => __play.canvas.view.topo.attacker.users === 40")
    expect("不會和實測比較" in app.text(".step-text") and app.state("phase") == "running", f"the banner says {app.text('.step-text')}")
    app.do("finish")
    app.until("() => __play.store.get().phase === 'done'", timeout=RUN_TIMEOUT)
    expect(app.state("results") == {} and app.state("lastRun.recorded") is False, "the run was recorded")
    expect("不列入比較" in app.text(".step-text"), "nothing says that the run does not count")
    app.do("step")
    app.do("step")
    app.finish_round(1)


# --- from the palette to the canvas


def block_drags(app: App) -> None:
    """A new block goes where the mark is, and takes the place of another only after saying 替換."""
    app.open("sandbox?endpoint.program=db:100~cpu:2")
    chips = app.page.locator(".lane-async .chip")

    def beside(index: int, dx: float) -> Point:
        app.at(f".lane-async .chip >> nth={index}")
        box = app.box(chips.nth(index))
        return Point(box.left + dx if dx < 0 else box.right + dx, box.centre.y)

    def name(index: int) -> Point:
        return app.at(f".lane-async .chip >> nth={index} >> .chip-name")

    app.hold(app.item("blockingIO"), beside(0, -3))
    expect(app.page.locator(".insert-mark").is_visible(), "no mark where the block goes in")
    expect("最前面" in app.hint() and app.count(".will-replace") == 0, f"the pointer says {app.hint()}")
    app.page.mouse.up()
    expect(app.program == ["blockingIO", "db", "cpu"], f"before the first: {app.program}")
    expect(app.count(".insert-mark, .drag-ghost") == 0, "the drag left something behind")
    app.drag(app.item("awaitIO"), beside(1, 3))
    expect(app.program == ["blockingIO", "db", "awaitIO", "cpu"], f"between two: {app.program}")
    app.drag(app.item("db"), beside(3, 5))
    expect(app.program == ["blockingIO", "db", "awaitIO", "cpu", "db"], f"after the last: {app.program}")
    front = beside(0, -3)
    app.drag(name(3), front)  # both are in sight, so nothing scrolls in between
    expect(app.program == ["cpu", "blockingIO", "db", "awaitIO", "db"], f"moved to the front: {app.program}")

    app.hold(app.item("blockingIO"), app.at(".lane-async .chip >> nth=2"))
    expect(app.page.locator(".will-replace").get_attribute("data-block") == "db" and "替換" in app.hint(), f"the pointer says {app.hint()}")
    app.page.keyboard.press("Escape")
    app.page.mouse.up()
    expect(app.count(".will-replace") == 0 and app.program[2] == "db", "Escape did not cancel the drag")
    app.drag(app.item("blockingIO"), app.at(".lane-async .chip >> nth=2"))
    expect(app.program == ["cpu", "blockingIO", "blockingIO", "awaitIO", "db"], f"on another block: {app.program}")

    app.drag(name(0), app.at(".lane-sync"))
    expect(app.config("endpoint.kind") == "async" and "await" in app.text("#notice"), "`await` got into a `def`")
    app.open_board()
    chips.nth(3).locator(".chip-x >> nth=-1").click()
    app.drag(name(0), app.at(".lane-sync"))
    expect(app.config("endpoint.kind") == "sync" and len(app.program) == 4, "a block did not take the handler along to the other lane")
    app.hold(app.item("awaitIO"), app.at(".lane-async"))
    expect("只留這個積木" in app.hint(), f"the pointer says {app.hint()}")
    app.page.mouse.up()
    expect(app.config("endpoint") == {"kind": "async", "program": [{"type": "awaitIO", "ms": 1000}]}, f"the other lane: {app.config('endpoint')}")
    app.drag(app.item("cpu"), app.on("app"))
    expect(app.program == ["awaitIO", "cpu"], f"on the container: {app.program}")


def block_buttons(app: App) -> None:
    """The same edits without dragging: on the board, in the palette and in the inspector."""
    app.open("sandbox?endpoint.program=db:100")
    app.press('[data-item="cpu"]')
    app.page.locator('[data-item="awaitIO"]').click()
    expect(app.program == ["db", "cpu", "awaitIO"], f"added: {app.program}")
    app.press('.lane-async .chip[data-index="1"] button[aria-label$="往前移"]')
    expect(app.program == ["cpu", "db", "awaitIO"], f"moved: {app.program}")
    app.press('.lane-async .chip[data-index="2"] button[aria-label$="移除"]')
    expect(app.program == ["cpu", "db"], f"removed: {app.program}")
    app.press(".lane-sync .lane-title")
    expect(app.config("endpoint.kind") == "sync", "the title of the lane")
    app.page.locator(".lane-sync .chip input").first.fill("7")
    app.page.keyboard.press("Enter")
    expect(app.config("endpoint.program")[0] == {"type": "cpu", "ms": 7}, "the time of a block")
    app.page.keyboard.press("Escape")
    expect(not app.page.locator(".lane.on").is_visible(), "Escape does not close the board")

    app.select("app")
    editor = "#inspector .handler-editor"
    app.press(f'{editor} [data-key="down-0"]')
    expect(app.program == ["db", "cpu"], f"moved in the inspector: {app.program}")
    app.press(f'{editor} [data-key="cut-1"]')
    app.press(f'{editor} [data-add="blockingIO"]')
    expect(app.program == ["db", "blockingIO"], f"changed in the inspector: {app.program}")
    app.page.locator(f'{editor} input[type=radio][value="async"]').check(force=True)
    expect(app.config("endpoint.kind") == "async", "the switch in the inspector")
    code = app.page.locator('#inspector .mirror-code[data-mirror="handler"]').inner_text()
    expect("async def posts" in code and "time.sleep" in code, "the code does not show the handler")


def many_blocks(app: App) -> None:
    """As many blocks as fit: the board stays on the canvas, every block can be reached, a run still starts."""
    app.open("sandbox")
    before = app.camera
    for _ in range(14):
        app.page.locator('[data-item="awaitIO"]').click()
    expect(len(app.program) == 12 and "最多" in app.text("#notice"), f"{len(app.program)} blocks")
    app.open_board()
    app.still()
    expect(app.camera == before, f"the blocks moved the picture from {before} to {app.camera}")
    expect(app.box(".scene").holds(app.box(".handler-board")), "the board sticks out of the canvas")
    expect(app.box(".lane-async").holds(app.box(app.page.locator(".lane-async .chip >> nth=11"))), "the block that was just added is out of sight")
    first = app.page.locator(".lane-async .chip >> nth=0")
    first.scroll_into_view_if_needed()
    expect(app.box(".lane-async").holds(app.box(first)), "the first block cannot be reached")
    app.play_until(1000)


def worker(app: App) -> None:
    app.open("sandbox")
    app.hold(app.item("worker"), app.on("app"))
    expect(app.count('[data-node="app"][data-drop-state="over"]') == 1, "the container does not show that it takes a worker")
    app.page.mouse.up()
    app.until_config("server.workers", 2)
    app.press('[data-item="worker"]')
    app.until_config("server.workers", 3)
    app.hold(app.item("worker"), app.on("db"))
    expect("容器 app" in app.hint() and "3 改成 4" in app.hint(), f"nothing says that the container takes it: {app.hint()}")
    app.page.mouse.up()
    app.until_config("server.workers", 4)
    app.click(app.item("worker"))
    expect(app.config("server.workers") == 4 and "最多 4 個" in app.text("#notice"), "a fifth worker")
    app.play_until(5000)
    expect(app.page.evaluate("__play.canvas.view.bucket.failRps") == 0, "the connections of the free build are not enough for its workers")


def users(app: App) -> None:
    app.open("sandbox")
    first = app.config("load.users")
    app.hold(app.item("users"), app.at(".palette-title"))
    expect("畫布" in app.hint(), "nothing says where it goes")
    app.page.mouse.up()
    expect(app.config("load.users") == first, "a drop beside the canvas counts")
    app.hold(app.item("users"), app.empty_ground())
    expect("Locust：" in app.hint() and app.count('[data-node="locust"][data-drop-state="over"]') == 1, f"on the ground the pointer says {app.hint()}")
    app.page.mouse.up()
    before = app.config("load.users")
    expect(before > first, "a drop on the ground does nothing")
    app.hold(app.item("users"), app.on("locust"))
    expect("改成" in app.hint(), f"the pointer says {app.hint()}")
    app.page.mouse.up()
    dropped = app.config("load.users")
    app.press('[data-item="users"]')
    pressed = app.config("load.users")
    app.select("locust")
    app.page.locator("[data-action=more-users]").click()
    expect(before < dropped < pressed < app.config("load.users"), "one of the ways did not add users")


def pod(app: App) -> None:
    """Add by drag, click and key; remove by button and key."""
    app.open("sandbox?env=k8s")
    app.play_until(1000)
    app.hold(app.item("pod"), app.empty_ground())
    expect(app.page.locator(".ground-drop").is_visible() and "replicas 2 改成 3" in app.hint(), f"the pointer says {app.hint()}")
    app.page.mouse.up()
    app.until_config("k8s.replicas", 3)
    app.until("() => __play.canvas.nodes.filter((node) => node.kind.id === 'pod').length === 3")
    app.press('[data-item="pod"]')
    app.until_config("k8s.replicas", 4)
    app.page.locator('[data-item="pod"]').click()
    app.until_config("k8s.replicas", 5)
    app.still()
    app.click(app.on(app.pods[1]))
    app.page.locator("#inspector [data-action=remove]").click()
    app.until_config("k8s.replicas", 4)
    app.press(f'[data-chip="{app.pods[0]}"]', "Delete")
    app.until_config("k8s.replicas", 3)
    app.until("() => __play.canvas.view.topo.pods.filter((pod) => !pod.terminating).length === 3", timeout=60_000)
    app.select("deployment")
    expect("replicas: 3" in app.text("#inspector .mirror-code"), "the YAML does not show the replicas")


def pgbouncer_and_hpa(app: App) -> None:
    app.open("sandbox?env=k8s")
    app.drag(app.item("pgbouncer"), app.on("db"))
    expect(app.config("pgbouncer.enabled") is True, "PgBouncer was not added")
    app.until("() => __play.canvas.node('pgbouncer') !== null")
    app.still()
    app.click(app.on("pgbouncer"))
    app.page.locator("#inspector [data-action=remove]").click()
    app.until("() => __play.canvas.node('pgbouncer') === null")
    expect(app.config("pgbouncer.enabled") is False and app.count("#inspector .figures") == 0, "PgBouncer was not removed")
    app.press('[data-item="pgbouncer"]')
    app.until("() => __play.canvas.node('pgbouncer') !== null")
    app.press('[data-chip="pgbouncer"]', "Delete")
    expect(app.config("pgbouncer.enabled") is False, "Delete did not remove PgBouncer")

    app.drag(app.item("hpa"), app.empty_ground())
    expect(app.config("hpa.enabled") is True, "HPA was not added")
    app.until("() => __play.canvas.node('hpa') !== null")
    app.click(app.item("pod"))
    expect("HPA" in app.text("#notice"), "nothing says why there is no further Pod")
    app.press(f'[data-chip="{app.pods[0]}"]', "Delete")
    expect(app.config("k8s.replicas") == 2 and "HPA" in app.text("#notice"), "a Pod was removed under the HPA")
    app.press('[data-chip="hpa"]', "Delete")
    expect(app.config("hpa.enabled") is False, "Delete did not remove the HPA")
    app.press('[data-item="hpa"]')
    expect(app.config("hpa.enabled") is True, "Enter did not add the HPA")
    app.press('[data-chip="db"]', "Delete")
    expect("拿不掉" in app.text("#notice"), "nothing says why the database stays")


def into_kubernetes(app: App) -> None:
    """A Kubernetes item in the single-container setup switches the environment and keeps what applies."""
    for item, key, value in (("pod", "k8s.replicas", 2), ("pgbouncer", "pgbouncer.enabled", True), ("hpa", "hpa.enabled", True)):
        app.open("sandbox?load.users=300&pool.size=7&endpoint.program=db:30~cpu:3")
        app.hold(app.item(item), app.on("app"))
        expect("Kubernetes" in app.hint(), f"{item}: the pointer says {app.hint()}")
        app.page.mouse.up()
        app.until("() => __play.store.get().topology === 'k8s'")
        expect(app.config(key) == value, f"{item} was not added")
        expect((app.config("load.users"), app.config("pool.size"), app.program) == (300, 7, ["db", "cpu"]), f"{item}: the settings were lost")
        app.until("() => __play.canvas.node('deployment') !== null && __play.canvas.node('app') === null")
    app.open("sandbox?server.workers=3&server.cpuLimit=3&memory.limitMiB=512&endpoint.program=db:100")
    app.page.locator('[data-item="hpa"]').click()
    app.until("() => __play.store.get().topology === 'k8s'")
    kept = app.config("server.workers"), app.config("server.cpuLimit"), app.config("memory.limitMiB"), app.config("endpoint.program")
    expect(kept == (3, 3, 512, [{"type": "db", "holdMs": 100}]), f"after a click: {kept}")
    notice = app.text("#notice")
    expect("重新開始計時" in notice and "pool_size" in notice, f"what changed on the way is not said: {notice}")


def delete_key(app: App) -> None:
    """Delete takes away what is selected, also when its model was clicked and nothing has the focus. In a field it is a key like any other."""
    app.open("sandbox?env=k8s&k8s.replicas=3&pgbouncer.enabled=on")
    app.click(app.on(app.pods[0]))
    app.page.keyboard.press("Delete")
    app.until_config("k8s.replicas", 2)
    app.click(app.on("pgbouncer"))
    field = app.page.locator('#inspector input[type="number"]').first
    field.focus()
    app.page.keyboard.press("Delete")
    expect(app.config("pgbouncer.enabled") is True, "Delete in a number field removed the node")
    app.click(app.on("pgbouncer"))
    app.click(app.empty_ground())
    app.click(app.on("pgbouncer"))
    app.page.keyboard.press("Delete")
    app.until_config("pgbouncer.enabled", False)


# --- what the canvas shows against what the engine has


def queues_show(app: App) -> None:
    """Whoever waits makes a block red and the line into that node yellow, at every speed. Lines to the other nodes stay green."""
    for address in ("sandbox?load.users=100&pool.size=5&endpoint.program=db:50", "sandbox?env=k8s&load.users=200&pgbouncer.enabled=on&endpoint.program=db:100"):
        for speed in (1, 5, 20):
            app.open(address)
            app.speed(speed)
            app.play_until(6000)
            now = app.pressure()
            where = f"{address} at {speed}x: {now}"
            expect(now.waiting > 20 and now.full, f"nobody waits, or no part is full: {where}")
            expect(set(now.red) == set(now.full), f"a full part without a red block: {where}")
            lit = [light for light in now.lights if light.out != "idle"]
            expect(len(lit) >= 2 and all((light.out == "wait") == (light.end in now.full) for light in lit), f"the lines say something else: {where}")
            expect(all(light.back == "ok" for light in lit), f"answers come back, but a line does not say so: {where}")


def lights_follow(app: App) -> None:
    """Dark before a run, lit while requests go, dark again when nobody sends any. The glow moves with the run and stops with it."""
    app.open("sandbox")
    expect(app.lights() and all(light.out == light.back == "idle" for light in app.lights()), f"lit before anything runs: {app.lights()}")
    for speed in (1, 20):
        app.open("sandbox")
        app.speed(speed)
        app.play_until(3000)
        expect(all(light.out in ("ok", "wait") and light.back == "ok" for light in app.lights()), f"at {speed}x: {app.lights()}")
        before = app.page.evaluate(PICTURE)
        app.page.wait_for_timeout(300)
        expect(app.page.evaluate(PICTURE) != before, f"at {speed}x the lights stand still")
    app.do("play")
    app.page.wait_for_timeout(300)
    before = app.page.evaluate(PICTURE)
    app.page.wait_for_timeout(700)
    expect(app.page.evaluate(PICTURE) == before, "the lights move while the run is paused")
    expect(all(light.out != "idle" for light in app.lights()), "a pause switches the lights off")
    app.page.evaluate("() => { __play.session.set('load.users', 0); }")
    app.do("play")
    app.until("() => __play.canvas.lights.every((light) => light.out === 'idle' && light.back === 'idle')", timeout=20_000)


def failures_come_back_red(app: App) -> None:
    """A container or a Pod is killed: the way back from it is red, as far as to Locust, and green again once somebody answers."""
    for address, pod in (("sandbox?load.users=200", False), ("sandbox?env=k8s&load.users=200", True)):
        app.open(address)
        app.speed(5)
        app.play_until(5000)
        expect(not [light for light in app.lights() if light.back == "fail"], f"{address}: red although nothing failed: {app.lights()}")
        victim = app.pods[0] if pod else "app"
        app.page.evaluate("(event) => { __play.session.trigger(event); }", {"type": "kill", "podId": victim} if pod else {"type": "kill"})
        ways = [("locust", "service"), ("service", victim)] if pod else [("locust", "app")]
        app.until("(ways) => ways.every(([from, to]) => __play.canvas.lights.some((light) => light.from === from && light.to === to && light.back === 'fail'))", ways)
        if not pod:  # nobody brings a container back; a Deployment does that for its Pods
            app.select("app")
            app.page.locator("[data-action=restart]").click()
        app.speed(20)
        app.until("() => __play.canvas.lights.every((light) => light.back !== 'fail')", timeout=60_000)
        expect(app.light("locust", "service" if pod else "app").back == "ok", f"{address}: nothing comes back: {app.lights()}")


# What every card shows against what its node says right now. A card without room for all its blocks has the worst ones.
STALE_CARDS = """() => [...document.querySelectorAll('[data-card]')].filter((card) => {
    const node = __play.canvas.node(card.dataset.card);
    const real = node.kind.figures(__play.canvas.view, node).filter((figure) => figure.gauge).map(({ gauge }) => `${gauge.value}|${gauge.level}`);
    const shown = [...card.querySelectorAll('.gauge')].map((el) => `${el.querySelector('.g-value').textContent}|${el.dataset.level}`);
    const whole = !card.classList.contains('planned');
    return shown.length === 0 || shown.some((one) => !real.includes(one)) || (whole && shown.length !== real.length);
}).map((card) => card.dataset.card)"""


def blocks_tell_the_truth(app: App) -> None:
    """A block says what the simulator says: how full the part is, how many wait for it, and that nobody uses it."""
    app.open("sandbox?load.users=1000&load.spawnRate=1000&endpoint.kind=sync&endpoint.program=db:50")
    app.play_until(6000)
    app.do("play")
    app.page.wait_for_timeout(400)
    threads = app.page.evaluate("__play.canvas.view.topo.containers[0].processes[0].threads")
    block = app.block("app", "threadpool")
    said = block.inner_text()
    expect(threads["queued"] > 20 and block.get_attribute("data-level") == "full" and "100%" in said and f"{threads['queued']:,}" in said, f"{threads['queued']} wait for a thread, the block says {said!r}")
    stale = app.page.evaluate(STALE_CARDS)
    expect(not stale, f"cards that do not show the snapshot: {stale}")

    app.open("sandbox?endpoint.program=awaitIO:100")
    app.play_until(3000)
    idle = app.block("app", "threadpool")
    expect(idle.get_attribute("data-level") == "off", f"nobody uses the threadpool, and its block says {idle.inner_text()!r}")
    loop = app.block("app", "event loop")
    expect(loop.get_attribute("data-level") == "ok", f"the event loop has room, and its block says {loop.inner_text()!r}")
    app.page.locator('[data-item="blockingIO"]').click()
    app.until("() => document.querySelector('[data-card=\"app\"] .gauge[data-level=\"full\"] .g-name')?.textContent === 'event loop'", timeout=8000)


def pods_keep_their_way(app: App) -> None:
    """PgBouncer switched on during a run: an old Pod stays connected to PostgreSQL until it is replaced."""
    app.open("sandbox?env=k8s&endpoint.program=db:100")
    app.speed(5)
    app.play_until(5000)
    app.speed(1)
    seen = set()
    for enabled in (True, False):
        app.page.evaluate("(on) => { __play.session.set('pgbouncer.enabled', on); }", enabled)
        until = app.state("t") + 400
        app.until("(ms) => __play.store.get().t > ms", until)
        app.do("play")
        app.page.wait_for_timeout(300)
        ways = app.page.evaluate("""() => {
            const { view, tracks } = __play.canvas;
            const has = (from, to) => tracks.some((track) => track.from === from && track.to === to);
            return view.topo.pods.filter((pod) => pod.status === 'Running' && pod.phase === 'Running').map((pod) => ({ name: pod.name, real: pod.viaPgbouncer, pgbouncer: has(pod.name, 'pgbouncer'), db: has(pod.name, 'db') }));
        }""")
        expect(ways and all(way["pgbouncer"] == way["real"] and way["db"] != way["real"] for way in ways), f"drawn other than connected: {ways}")
        seen |= {way["real"] for way in ways}
        app.do("play")
        app.speed(20)
        app.until("() => { const { pods } = __play.canvas.view.topo; return pods.length === 2 && pods.every((pod) => pod.ready && pod.viaPgbouncer === __play.store.get().config.pgbouncer.enabled); }", timeout=60_000)
        app.speed(1)
    expect(seen == {True, False}, "both ways should have been seen")


def uneven_pods(app: App) -> None:
    """C3, round 2: how many connections each Pod has is what the round asks about, so it stands in the Pod's own label."""
    app.open("c3")
    app.page.evaluate("() => { __play.shell.panel && __play.shell.sheets.matches && __play.shell.showPanel(null); __play.session.selectRun(1); __play.session.play(); }")
    app.speed(20)
    app.until("() => { const { pods } = __play.canvas.view.topo; return pods.length === 2 && pods.every((pod) => pod.ready); }", timeout=60_000)
    app.do("play")
    app.page.wait_for_timeout(300)
    for name, connections in app.page.evaluate("__play.canvas.view.topo.pods.map((pod) => [pod.name, pod.connections])"):
        figure = app.page.locator(f'[data-chip="{name}"] .chip-figure')
        expect(figure.is_visible() and f"{connections:,} 條" in figure.inner_text(), f"{name} has {connections} connections, its card says {figure.inner_text()}")
        cut_off = figure.evaluate("(el) => el.scrollWidth > el.clientWidth + 1")
        expect(not cut_off, f"{name}: the figure does not fit beside the name")


# --- the canvas


def move_and_arrange(app: App) -> None:
    app.open("sandbox")
    home = app.spot("db")
    start = app.on("db")
    app.drag(start, start.by(-60, 70))
    moved = app.spot("db")
    expect(moved != home and app.state("mode") == "sandbox" and app.page.evaluate("__play.canvas.selected") is None, "the node did not move, or moving it selected it")
    app.do("arrange")
    app.still()
    expect(app.spot("db") == home, "整理 did not bring it back")
    label = app.at('[data-chip="locust"]')
    before = app.spot("locust")
    app.drag(label, label.by(50, -30))
    expect(app.spot("locust") != before and app.page.evaluate("__play.canvas.selected") is None, "the label does not move its node")
    before = app.spot("app")
    app.press('[data-chip="app"]', "ArrowRight")
    app.still()
    expect(app.spot("app") != before, "the arrow keys do not move a node")
    app.do("arrange")
    app.still()

    app.open("sandbox?env=k8s")
    machine, pod = app.spot("machine"), app.spot(app.pods[0])
    start = app.on("machine")
    app.drag(start, start.by(40, 40))
    expect(app.spot("machine") != machine and app.spot(app.pods[0]) == pod, "the card of the machine does not move, or takes the Pods along")


def pan_zoom_fit(app: App) -> None:
    app.open("sandbox")
    fitted = app.camera
    ground = app.empty_ground()
    app.drag(ground, ground.by(60, -30))
    panned = app.camera
    expect(abs(panned.x - fitted.x - 60) < 3 and abs(panned.y - fitted.y + 30) < 3 and panned.scale == fitted.scale, f"panned from {fitted} to {panned}")
    middle = app.box(".scene").centre
    app.page.mouse.move(middle.x, middle.y)
    app.page.mouse.wheel(0, -240)
    app.page.wait_for_timeout(100)
    expect(app.camera.scale > panned.scale, "the wheel does not zoom")
    zoomed = app.camera.scale
    app.do("zoom-out")
    expect(app.camera.scale < zoomed, "the button does not zoom out")
    app.do("zoom-in")
    app.do("fit")
    app.still()
    now = app.camera
    expect(abs(now.scale - fitted.scale) < 0.01 and abs(now.x - fitted.x) < 2 and abs(now.y - fitted.y) < 2, f"看全部: {now} instead of {fitted}")
    app.page.locator('[data-chip="locust"]').focus()
    app.page.keyboard.press("+")
    expect(app.camera.scale > now.scale, "the + key does not zoom")
    app.page.keyboard.press("0")
    app.still()
    # A longer sentence below the canvas or another strip above it must not take the view away from the learner.
    app.drag(app.empty_ground(), app.empty_ground().by(40, 0))
    mine = app.camera
    app.play_until(4000)
    expect(app.camera == mine, "the view moved on its own")


# A figure of the inspector against the snapshot itself, not against the function that made it.
FROM_SNAPSHOT = """(id) => {
  const { snapshot, topo } = __play.canvas.view;
  const n = (value) => value.toLocaleString('en-US');
  if (id === 'locust') return ['users', n(topo.attacker.users)];
  if (id === 'app') return ['連線池', `${n(topo.containers[0].processes[0].pools[0].inUse)} / `];
  if (id === 'db') return ['開著的連線', `${n(topo.database.connections)} / `];
  if (id === 'service') return ['現在的後端', `${n(topo.service.endpoints.length)} / `];
  const pod = topo.pods?.find((one) => one.name === id);
  return pod ? ['連線', `${n(pod.connections)} 條`] : null;
}"""

FOLLOWS = """([id, before]) => {
  const node = __play.canvas.node(id);
  const real = node.kind.figures(__play.canvas.view, node).map(({ label, value }) => `${label}${value}`);
  const shown = [...document.querySelectorAll('#inspector .figures > div')].map((row) => row.textContent);
  return real.join() === shown.join() && (before === null || shown.join() !== before);
}"""


def inspectors(app: App) -> None:
    """Every node opens an inspector with its figures, by its model and by its label, and the figures live."""
    for address in ("sandbox?load.users=80", "sandbox?env=k8s&pgbouncer.enabled=on&hpa.enabled=on&load.users=300"):
        app.open(address)
        app.play_until(1500)
        app.still()
        for node in app.node_ids:
            app.click(app.on(node))
            app.until("id => __play.canvas.selected === id", node)
            expect(app.page.locator("#inspector").is_visible(), f"{node}: no inspector")
            title = app.text("#inspector h2")
            expect(title == app.text(f'[data-chip="{node}"] b'), f"{node}: the inspector is about {title}")
            app.until("() => document.querySelectorAll('#inspector .figures > div').length > 0")
            figures, values = app.figures, app.values
            expect(len(values) == len(figures) and all(values.values()), f"{node}: a figure without a value: {values}")
            expect(app.count("#inspector [data-knob]") > 0 or node in ("service", "machine"), f"{node}: no knob")
            busy = node == "app" or node in app.pods  # its CPU never stands still; elsewhere a steady load means steady figures
            app.page.wait_for_timeout(300)
            app.until(FOLLOWS, [node, ",".join(figures) if busy else None])
        app.do("play")
        app.page.wait_for_timeout(400)
        for node in app.node_ids:
            app.select(node)
            app.page.wait_for_timeout(300)
            if real := app.page.evaluate(FROM_SNAPSHOT, node):
                expect(real[1] in app.values.get(real[0], ""), f"{node}: the snapshot says {real}, the inspector {app.values}")
        app.click(app.empty_ground())
        expect(app.page.evaluate("__play.canvas.selected") is None, "a click on the ground does not deselect")


def pod_actions(app: App) -> None:
    app.open("sandbox?env=k8s")
    app.speed(10)
    app.play_until(1000)
    topology = "__play.canvas.view.topo"
    first, second = app.pods
    app.select(first)
    app.page.locator("[data-action=crash-pod]").click()
    app.until(f"id => {topology}.pods.some((pod) => pod.name === id && pod.restarts === 1 && pod.lastReason === 'crashed')", first)
    app.select(second)
    app.page.locator("[data-action=delete-pod]").click()
    app.until(f"id => !{topology}.pods.some((pod) => pod.name === id)", second, 60_000)
    app.select(first)
    app.page.locator("[data-action=kill-pod]").click()
    app.until(f"id => !{topology}.pods.some((pod) => pod.name === id)", first, 60_000)
    app.until(f"() => {topology}.pods.length === 2 && {topology}.deployment.ready === 2", timeout=60_000)
    app.select("deployment")
    app.page.locator("[data-action=rollout]").click()
    app.until(f"() => {topology}.deployment.revision === 2 && {topology}.deployment.rollout.status === 'complete'", timeout=60_000)
    app.page.locator("[data-action=rollback]").click()
    app.until(f"() => {topology}.deployment.revision === 1 && {topology}.deployment.rollout.status === 'complete'", timeout=60_000)

    app.open("sandbox")
    app.speed(5)
    app.play_until(1000)
    app.select("app")
    app.page.locator("[data-action=inject-block]").click()
    app.until("() => document.querySelector('[data-node=\"app\"]').dataset.status === 'bad'")
    app.page.locator("[data-action=restart]").click()
    app.until("() => __play.canvas.view.topo.containers[0].restarts === 1")


def cards_apart(app: App, missions: tuple[str, ...] = ("a1", "a3", "b4", "c3")) -> None:
    """No card covers another, lies under a button or leaves the canvas, at any moment of a run."""
    for mission in missions:
        app.open(mission)
        app.speed(20)
        for index in range(app.page.evaluate("__play.store.get().mission.runs.length")):
            app.page.evaluate("(i) => { __play.session.selectRun(i); __play.session.play(); }", index)
            for _ in range(9):
                app.page.wait_for_timeout(350)
                if app.state("phase") == "waiting":
                    app.do("step")
                labels, scene = app.labels(), app.box(".scene")
                pairs = [f"{a.name} [{a.text}] / {b.name} [{b.text}]" for i, a in enumerate(labels) for b in labels[i + 1 :] if a.box.overlaps(b.box)]
                expect(not pairs, f"{mission} round {index + 1} at {app.state('t') / 1000:.0f} s, on top of each other: {pairs}")
                outside = [label.name for label in labels if not scene.holds(label.box, 2)]
                expect(not outside, f"{mission} round {index + 1}: cut off: {outside}")


def small_window(app: App) -> None:
    """The canvas keeps its room, every model can be reached, and nothing runs out of the strips."""
    for address in ("a5", "c3", "sandbox", "sandbox?env=k8s"):
        app.open(address)
        app.play_until(1500)
        app.still()
        app.no_sideways_scroll()
        expect(app.box(".scene").height >= 330, f"{address}: the canvas is only {app.box('.scene').height} px high")
        for node in app.node_ids:
            app.on(node)
        out = app.page.evaluate("""() => {
            const strips = document.getElementById('strips');
            const box = strips.getBoundingClientRect();
            return [...strips.querySelectorAll('*')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1); }).map((el) => el.textContent.slice(0, 30));
        }""")
        expect(not out, f"{address}: runs out of its strip: {out}")


def small_window_cards(app: App) -> None:
    cards_apart(app, ("a5", "c3"))


def cards(app: App) -> None:
    """Every node is a card that follows the run, can be selected, and takes what is dropped on it. There is one view only."""
    app.open("sandbox?env=k8s")
    expect(app.count(".node-card") == len(app.node_ids) and app.count("input[name=view]") == 0, "not every node has a card, or the switch to another view is back")
    expect(all(app.count(f'[data-card="{node}"] .gauge') > 0 for node in app.node_ids), "a card without a block")
    app.play_until(2000)
    pod = next(node for node in app.node_ids if node.startswith("app-"))  # its CPU never stands still, Locust's figures may
    before = app.text(f'[data-card="{pod}"]')
    app.until("([id, before]) => document.querySelector(`[data-card=\"${id}\"]`).innerText !== before", [pod, before])
    app.do("play")
    app.page.wait_for_timeout(400)
    stale = app.page.evaluate(STALE_CARDS)
    expect(not stale, f"cards that do not show the snapshot: {stale}")
    app.click(app.on("db"))
    expect(app.page.evaluate("__play.canvas.selected") == "db", "a card cannot be selected")
    app.drag(app.item("pgbouncer"), app.on("db"))
    expect(app.config("pgbouncer.enabled") is True, "a drop on a card does nothing")


@dataclass(frozen=True)
class CardText:
    """A text on a card, as large as it is on the screen."""

    card: str
    text: str
    height: float  # of its element
    letters: float  # font size


# offsetHeight does not know about transforms, the rect does: their ratio is how much the card is scaled.
CARD_TEXTS = """() => [...document.querySelectorAll('.node')].flatMap((node) => [...node.querySelectorAll('.node-card :is(.g-name, .g-value, .g-more), .node-chip :is(b, .chip-figure)')]
    .filter((el) => el.textContent.trim() && el.offsetHeight > 0)
    .map((el) => {
        const { height } = el.getBoundingClientRect();
        return { card: node.dataset.node, text: el.textContent, height, letters: (parseFloat(getComputedStyle(el).fontSize) * height) / el.offsetHeight };
    }))"""

SMALLEST_TEXT = 11
CLUSTERS = {
    "2 Pods": "sandbox?env=k8s",
    "3 Pods, PgBouncer": "sandbox?env=k8s&k8s.replicas=3&pgbouncer.enabled=on",
    "8 Pods, PgBouncer, HPA": "sandbox?env=k8s&k8s.replicas=8&pool.size=5&pgbouncer.enabled=on&hpa.enabled=on&hpa.min=8&hpa.max=8",
}


def card_text(app: App) -> None:
    """In the view that shows everything, every text on every card can be read, up to the largest cluster."""
    for name, address in CLUSTERS.items():
        app.open(address)
        app.play_until(4000)
        app.still()
        texts = [CardText(**found) for found in app.page.evaluate(CARD_TEXTS)]
        expect({text.card for text in texts} == set(app.node_ids), f"{name}: cards without text")
        small = [text for text in texts if min(text.height, text.letters) < SMALLEST_TEXT]
        expect(not small, f"{name}: smaller than {SMALLEST_TEXT} px: {small[:4]}")
        scene = app.box(".scene")
        boxes = {node: app.box(f'[data-card="{node}"]') for node in app.node_ids}
        outside = [node for node, box in boxes.items() if not scene.holds(box)]
        expect(not outside, f"{name}: out of sight: {outside}")
        covered = [label.name for label in app.labels() if not label.name.startswith("card of") for box in boxes.values() if box.overlaps(label.box, 3)]
        expect(not covered, f"{name}: cards under {covered}")
        nodes = list(boxes)
        pairs = [f"{a} / {b}" for i, a in enumerate(nodes) for b in nodes[i + 1 :] if boxes[a].overlaps(boxes[b])]
        expect(not pairs, f"{name}: on top of each other: {pairs}")
        cut_off = app.page.locator(".scene .node-card :is(.g-name, .g-value)").evaluate_all("(list) => list.filter((el) => el.offsetWidth > 0 && el.scrollWidth > el.clientWidth + 1).map((el) => `${el.closest('[data-node]').dataset.node}: ${el.textContent}`)")
        expect(not cut_off, f"{name}: does not fit into its block: {cut_off[:6]}")


def beyond_the_canvas(app: App) -> None:
    """Where the cards do not fit they keep their size; the finger and the keyboard bring the others into view."""
    app.open(CLUSTERS["8 Pods, PgBouncer, HPA"])
    app.page.set_viewport_size({"width": 390, "height": 600})
    app.page.wait_for_timeout(300)
    app.still()
    expect(min(CardText(**found).letters for found in app.page.evaluate(CARD_TEXTS)) >= SMALLEST_TEXT, "the text shrinks with the window")
    scene = app.box(".scene")
    last = '[data-card="machine"]'
    expect(app.box(last).bottom > scene.bottom, "nothing is out of sight here, so this tests nothing")
    app.page.locator('[data-chip="service"]').focus()
    for _ in range(20):
        if app.page.evaluate("document.activeElement.dataset.chip") == "machine":
            break
        app.page.keyboard.press("Tab")
    app.still()
    expect(scene.holds(app.box(last), 2), "the keyboard focus is on a card that is out of sight")
    before = app.box(last)
    start = app.box('[data-card="db"]').centre
    fingers = Fingers(app.page)
    fingers.down(start)
    fingers.move(start.by(0, 72))
    fingers.up()
    app.still()
    expect(app.box(last).top > before.top + 40, "a finger on a card does not move the view")
    expect(app.page.evaluate("__play.canvas.selected") is None, "moving the view selected a card")
    app.page.set_viewport_size({"width": 390, "height": 844})


def crowded_cluster(app: App) -> None:
    """The largest free build on a wide window: large enough, nothing on a card, and the board opens when it is needed."""
    app.open("sandbox?env=k8s&k8s.replicas=4&pgbouncer.enabled=on&hpa.enabled=on")
    app.play_until(6000)
    app.still()
    expect(app.camera.scale >= 0.55, f"the picture is small: {app.camera.scale:.2f}")
    models = {node: Box(**app.page.evaluate("id => __play.canvas.rectOf(id)", node)) for node in app.node_ids if node != "machine"}
    covers = [f"{label.name} on {node}" for label in app.labels() for node, model in models.items() if label.name != f"card of {node}" and label.box.overlaps(Box(model.centre.x - 2, model.centre.y - 2, 4, 4))]
    expect(not covers, f"in the middle of a card: {covers}")

    lanes = app.page.locator(".handler-board .lane-async")
    line = app.page.locator(".board-line")
    here = app.camera
    expect(line.is_visible() and not lanes.is_visible(), "the board does not make room")
    app.page.mouse.move(*(lambda p: (p.x, p.y))(app.box(line).centre))
    lanes.wait_for(state="visible", timeout=2000)
    app.page.mouse.move(app.box(".scene").left + 30, app.box(".scene").bottom - 80)
    lanes.wait_for(state="hidden", timeout=2000)
    line.focus()
    app.page.keyboard.press("Enter")
    expect(lanes.is_visible() and line.get_attribute("aria-expanded") == "true", "Enter does not open the board")
    app.page.keyboard.press("Tab")
    expect(app.page.evaluate("document.activeElement.closest('.lane') !== null"), "the open board is not next in line for the keyboard")
    app.page.keyboard.press("Escape")
    expect(not lanes.is_visible() and app.page.evaluate("document.activeElement.className") == "board-line", "Escape does not close the board")
    app.hold(app.item("sleep") if app.count('[data-item="sleep"]') else app.item("cpu"), app.box(line).centre)
    expect(lanes.is_visible(), "a block cannot be dropped on the folded board")
    app.page.mouse.move(app.box(lanes).centre.x, app.box(lanes).bottom - 20, steps=4)
    app.page.mouse.up()
    expect(len(app.program) == 2, f"the drop did not arrive: {app.program}")
    app.until("document.querySelectorAll('.board-line .mini').length === 2")  # the line says what the endpoint does
    lanes.wait_for(state="hidden", timeout=4000)

    app.still()
    expect(app.camera == here, f"opening the board moves the picture from {here} to {app.camera}")
    app.do("open-budget")
    app.still()
    print(f"      with the budget above it the picture goes from {here} to {app.camera}", flush=True)
    expect(app.camera.scale > here.scale * 0.9, "the budget takes too much of the canvas")
    scene = app.box(".scene")
    out = [node for node in app.node_ids if not scene.holds(Box(**app.page.evaluate("id => __play.canvas.rectOf(id)", node)), 2)]
    expect(not out, f"the budget pushes models out of sight: {out}")
    here = app.camera
    details = app.page.locator(".budget-more")
    details.click()
    expect(app.page.locator(".budget .bt small").first.is_visible() and details.get_attribute("aria-expanded") == "true", "細節 shows nothing")
    app.page.keyboard.press("Escape")
    expect(not app.page.locator(".budget .bt small").first.is_visible(), "Escape does not close the budget")
    app.still()
    expect(app.camera == here, "opening the details of the budget moves the picture")


# --- knobs


def users_slider(app: App) -> None:
    app.open("sandbox")
    app.select("locust")
    slider = app.page.locator('[data-knob="load.users"] input[type=range]')
    slider.scroll_into_view_if_needed()
    before, box = app.config("load.users"), app.box(slider)
    share = slider.evaluate("(el) => (el.value - el.min) / (el.max - el.min)")
    app.drag(Point(box.left + 6 + share * (box.width - 12), box.centre.y), Point(box.left + box.width * 0.75, box.centre.y))
    after = app.config("load.users")
    expect(after > before, f"users stayed at {before}")
    expect(app.page.locator("#knob-load-users").input_value() == str(after), "the number field shows something else")
    app.press('[data-knob="load.users"] input[type=range]', "ArrowLeft")
    expect(app.config("load.users") < after, "the arrow key does not move the slider")


def load_curve(app: App) -> None:
    """The curve opens from the line above the canvas. Points move with the mouse and with keys, come and go."""
    app.open("sandbox?load.mode=curve")
    app.do("open-curve-strip")
    app.do("curve-open")
    app.page.locator("[data-preset=steps]").click()
    before = app.curve
    start = app.at(".curve-point >> nth=3")
    app.drag(start, start.by(14, -40))
    after = app.curve
    expect(len(after) == len(before) and after[3].users > before[3].users, f"the point did not move: {before[3]} -> {after[3]}")
    app.press(".curve-point >> nth=3", "ArrowDown")
    expect(app.curve[3].users < after[3].users, "the arrow key does not move the point")
    app.do("curve-add")
    expect(len(app.curve) == len(before) + 1, "no point was added")
    app.do("curve-remove")
    expect(len(app.curve) == len(before), "the point was not removed")

    app.open("a8")
    app.page.evaluate("__play.session.selectRun(3); __play.session.set('load.curve', __play.session.missions.find((m) => m.id === 'a8').runs[0].config.load.curve)")
    app.do("show-me")
    app.page.wait_for_timeout(150)
    target = app.state("mission.runs")[3]["config"]["load"]["curve"]
    points = app.page.locator(".curve-point")
    last, one_before = app.box(points.nth(points.count() - 1)).centre, app.box(points.nth(points.count() - 2)).centre
    plot, high = app.box(".curve-plot"), app.curve[-1].users
    # Users go with the square of the height, see curve-math.js. The end is off by a few px: the target pulls it in.
    base = plot.bottom - 20
    wanted = base - (base - last.y) * (target[-1]["users"] / high) ** 0.5
    middle = Point((last.x + one_before.x) / 2, last.y)
    app.drag(middle, Point(middle.x, wanted + 3))
    expect(app.page.evaluate("__play.session.remaining().length") == 0, f"the last level ended at {app.curve[-1].users} users")


def crowd_adds_up(app: App) -> None:
    """Users leave while their requests are on the server: no negative number, and the figures still add up."""
    app.open("sandbox?load.mode=curve")
    app.page.evaluate("() => { __play.session.set('load.curve', [{ t: 0, users: 200 }, { t: 40, users: 5000 }, { t: 50, users: 3000 }, { t: 70, users: 3000 }]); }")
    record_crowd(app)
    app.speed(20)
    app.select("locust")
    app.play_until(52_000)
    app.do("play")
    app.page.wait_for_timeout(500)
    shown = {name: int(re.search(rf"^{name}\D*?(-?[\d,]+)", "\n".join(app.figures), re.M)[1].replace(",", "")) for name in ("users", "等回應", "間隔中", "已離開")}
    expect(shown["users"] == shown["等回應"] + shown["間隔中"] and min(shown.values()) >= 0, f"the inspector does not add up: {shown}")
    card = app.text('[data-node="locust"]')
    expect(f"{shown['users']:,}" in card and not re.search(r"[-−]\d", card), f"the card of Locust has a negative number, or not its users: {card!r}")
    crowd = [Crowd(**moment) for moment in app.page.evaluate("__crowd")]
    expect(any(moment.abandoned > 0 for moment in crowd), "nobody left")
    wrong = [m for m in crowd if min(m.users, m.waiting, m.thinking, m.abandoned) < 0 or m.waiting + m.thinking != m.users]
    expect(not wrong, f"inconsistent: {wrong[:3]}")


def charts(app: App) -> None:
    """Every tile opens the drawer at its own chart. Focus returns when it closes."""
    app.open("a3")
    app.speed(10)
    app.play_until(5000)
    app.do("play")
    app.do("tiles-more")
    for tile in app.page.locator("[data-tile]").evaluate_all("(tiles) => tiles.map((tile) => tile.dataset.tile)"):
        app.page.locator(f'[data-tile="{tile}"]').click()
        expect(app.page.locator("#drawer").is_visible() and app.count("#drawer .chart") > 0, f"{tile}: no chart")
        app.page.keyboard.press("Escape")
        expect(not app.page.locator("#drawer").is_visible(), "Escape does not close the charts")
        expect(app.page.evaluate("document.activeElement.dataset.tile") == tile, f"{tile}: the focus is lost")


# --- quiet by default, detail on demand


# Characters that somebody sees below each root: of text whose element has a size, lies in the window and is not hidden.
SEEN = """(roots) => {
    const seen = (root) => {
        const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let count = 0;
        while (texts.nextNode()) {
            const text = texts.currentNode.data.replace(/\\s/g, '');
            const el = texts.currentNode.parentElement;
            if (!text || el.closest('script, style, noscript')) continue;
            const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
            const { display, visibility } = getComputedStyle(el);
            if (width > 0 && height > 0 && right > 0 && bottom > 0 && left < innerWidth && top < innerHeight && display !== 'none' && visibility !== 'hidden') count += [...text].length;
        }
        return count;
    };
    return Object.fromEntries(roots.map((root) => [root, seen(document.querySelector(root))]));
}"""


@dataclass(frozen=True)
class Quiet:
    """The most characters a view may show at 1440x900, all of it and by part."""

    address: str
    running: bool
    most: dict[str, int]


QUIET = [
    Quiet("sandbox", False, {"body": 380, "#card": 90, "#canvas": 120, "#palette": 70, "#strips": 0}),
    Quiet("sandbox", True, {"body": 450, "#card": 90, "#palette": 70, "#strips": 0}),
    Quiet(CLUSTERS["3 Pods, PgBouncer"], True, {"body": 640, "#card": 90, "#palette": 70, "#strips": 0}),  # a block for every part of every Pod
    Quiet("a3", False, {"body": 420}),
    Quiet("c3", False, {"body": 480}),
]


def quiet_by_default(app: App) -> None:
    """How much there is to read before anybody has asked for anything."""
    for view in QUIET:
        app.open(view.address)
        if view.running:
            app.play_until(4000)
        seen = app.page.evaluate(SEEN, list(view.most))
        name = f"{view.address}{', running' if view.running else ''}"
        print(f"      {name}: {seen}", flush=True)
        expect(all(seen[root] <= most for root, most in view.most.items()), f"{name}: {seen} is more than {view.most}")
        tiles = app.page.locator("[data-tile]:visible").count()
        expect(3 <= tiles <= 5, f"{name}: {tiles} tiles")
        expect(not app.page.locator("#legend-list").is_visible(), f"{name}: the legend is open")
        expect(app.text("#metrics .sim-label") == "模擬", f"{name}: nothing says that the figures are simulated")
    app.open("a3")
    brief = re.sub(r"[\s`]", "", app.state("mission.brief"))
    expect(re.sub(r"\s", "", app.page.locator("body").inner_text()).count(brief) == 1, "what the mission shows is not there exactly once")
    expect(app.count('[data-item="db"], [data-item="pod"]') == 0, "the palette lists what this question does not use")


def opens_and_closes(app: App, opener: str, shown: str) -> None:
    """With the mouse and with the keyboard, and it goes again the same way."""
    button, detail = app.page.locator(opener).first, app.page.locator(shown).first
    for way, use in (("a click", button.click), ("Enter", lambda: app.press(opener))):
        for state in ("visible", "hidden"):
            use()
            try:
                detail.wait_for(state=state, timeout=2000)
            except PlaywrightTimeout as late:
                raise AssertionError(f"{way} on {opener}: {shown} is not {state}") from late


def everything_opens(app: App) -> None:
    """All that is folded away by default is one click, or one key, from the screen."""
    page = app.page
    app.open(CLUSTERS["3 Pods, PgBouncer"])
    for opener, shown in (
        ('[data-do="open-budget"]', ".budget"), ('[data-do="open-formula-strip"]', ".formula-strip"), ('[data-do="legend"]', "#legend-list [data-light]"),
        ('[data-do="tiles-more"]', '[data-tile="p50"]'), ('#card [data-do="ideas"]', ".ideas li"), ('#card [data-do="take"]', '#card details:has(> [data-do="take"]) button'), (".board-line", ".lane.on"),
    ):
        opens_and_closes(app, opener, shown)
    app.play_until(4000)
    page.locator('[data-do="narration-more"]').wait_for()
    said = app.text("#narration")
    app.do("narration-more")
    expect(len(app.text("#narration")) > len(said) + 5, "細節 says no more than before")
    app.press('[data-do="narration-more"]')
    expect(len(app.text("#narration")) < len(said) + 5, "收起 does not take it back")
    app.do("legend")
    page.reload()
    app.ready()
    expect(page.locator("#legend-list").is_visible(), "the legend forgot that it was open")
    app.do("legend")

    app.open("sandbox?load.mode=curve")
    opens_and_closes(app, '[data-do="open-curve-strip"]', ".curve-line")

    # What an item says beside its name.
    app.open("sandbox")
    for item in page.locator("[data-item]").evaluate_all("(items) => items.map((item) => item.dataset.item)"):
        page.locator(f'[data-item="{item}"]').hover()
        page.locator(".tip").wait_for(timeout=2000)
        expect(len(app.text(".tip")) >= 6, f"{item}: its tip says {app.text('.tip')}")
        page.mouse.move(700, 20)
        page.locator(".tip").wait_for(state="hidden", timeout=2000)
    page.locator('[data-item="users"]').focus()
    page.keyboard.press("Tab")
    expect(page.locator(".tip").is_visible(), "the keyboard gets no tip")
    page.keyboard.press("Escape")
    expect(not page.locator(".tip").is_visible(), "Escape does not close the tip")

    # A question: its words, and all that the reveal folds.
    app.open("one-core")
    opens_and_closes(app, '#card [data-do="terms"]', "#card details.terms dd")
    for done in range(page.evaluate("__play.store.get().mission.runs.length")):
        page.evaluate("() => { __play.session.applyTarget(); }")
        app.finish_round(done + 1)
    app.do("reveal")
    expect(page.locator(".reveal table").first.is_visible() and page.locator(".reveal .source a").first.is_visible(), "the comparison or its source is folded")
    folds = page.locator(".reveal summary").evaluate_all("(list) => list.map((el) => el.dataset.do)")
    expect(len(folds) >= 3, f"only {folds}")
    for fold in folds:
        opens_and_closes(app, f'.reveal [data-do="{fold}"]', f'.reveal details:has(> [data-do="{fold}"]) > :not(summary)')


def only_trouble_is_coloured(app: App) -> None:
    """On a calm canvas every block and every line is green. The part in trouble turns red and stays red; a strip comes when it has a warning."""
    app.open("sandbox?load.users=20&load.waitMin=1&load.waitMax=2")
    app.play_until(3000)
    loud = app.page.locator('.scene [data-node] .gauge:is([data-level="warn"], [data-level="full"])')
    for _ in range(10):
        expect(loud.count() == 0, f"nothing is wrong, but the canvas says {loud.all_inner_texts()}")
        expect(all(light.out == light.back == "ok" for light in app.lights()), f"nothing is wrong, but the lines say {app.lights()}")
        app.page.wait_for_timeout(150)
    app.page.locator('[data-item="blockingIO"]').click()
    alarm = app.block("app", "event loop")
    app.until("() => document.querySelector('[data-card=\"app\"] .gauge[data-level=\"full\"] .g-name')?.textContent === 'event loop'", timeout=8000)
    app.until("() => __play.canvas.lights.find((light) => light.to === 'app').out === 'wait'")
    for _ in range(10):
        expect(alarm.get_attribute("data-level") == "full" and app.light("locust", "app").out == "wait", "the block or the line flickers")
        app.page.wait_for_timeout(150)

    app.open("sandbox?env=k8s")
    app.page.wait_for_timeout(300)
    expect(not app.page.locator(".budget").is_visible(), "the budget is open although it fits")
    app.page.evaluate("__play.session.set('pool.size', 50)")
    app.page.locator(".budget").wait_for(timeout=2000)
    app.do("open-budget")
    app.page.wait_for_timeout(400)
    expect(not app.page.locator(".budget").is_visible(), "the budget comes back although somebody has closed it")


def round_says_how_it_went(app: App) -> None:
    """A round counts down while it runs. When it is over a message says what it gave, in nobody's way, and goes with the next thing the learner does."""
    page = app.page
    app.open("a5")
    left, bar, message = page.locator(".step-left"), page.locator(".step-bar"), page.locator("#round-result .rr-card")
    expect(not left.is_visible() and not bar.is_visible() and not message.is_visible(), "a countdown or a result before anything ran")
    app.do("step")
    app.play_until(2000)
    seconds = lambda: int(re.search(r"還要 (\d+) 秒", left.inner_text())[1])
    first = seconds()
    expect(bar.is_visible() and 20 <= first <= 28, f"a round of 30 s, 2 s in: {left.inner_text()!r}")
    page.wait_for_timeout(2200)
    expect(seconds() <= first - 2, f"the countdown stands still: {first}, then {seconds()}")
    app.speed(20)
    page.wait_for_timeout(150)
    expect(seconds() <= 2, f"at 20x the rest takes a moment, not {seconds()} s")
    app.until("() => Object.keys(__play.store.get().results).length === 1", timeout=RUN_TIMEOUT)
    message.wait_for(timeout=3000)
    said = message.inner_text()
    rps = app.text("#card .round.done b")
    expect("第 1 輪跑完" in said and rps in said and message.locator(".rr-figures > div").count() == 3 and "上一輪" not in said, f"the message says {said!r}, the card {rps!r}")
    expect(len(message.locator(".rr-said").inner_text()) > 8, "it does not say where the requests stood")
    expect(not left.is_visible() and not bar.is_visible(), "the countdown is still there")
    scene, box = app.box(".scene"), app.box(message)
    expect(scene.holds(box, 2) and not box.overlaps(app.box("#step")) and app.reachable("[data-do=step]"), "the message leaves the canvas, or lies on the step")
    expect(page.evaluate("document.activeElement.closest('#round-result')") is None, "the message took the focus")
    page.keyboard.press("Escape")
    expect(not message.is_visible(), "Escape does not close the message")

    app.do("step")  # 幫我調好
    app.do("step")
    app.until("() => Object.keys(__play.store.get().results).length === 2", timeout=RUN_TIMEOUT)
    message.wait_for(timeout=3000)
    expect("第 2 輪跑完" in message.inner_text() and f"上一輪 {rps}" in message.inner_text(), f"the round before is missing: {message.inner_text()!r}")
    app.select("app")  # anything the learner does next
    expect(not message.is_visible() and app.page.evaluate("__play.canvas.selected") == "app", "the message stays, or it swallowed the click")

    # A round with another setup than the lab's says that it does not count.
    app.page.evaluate("() => { __play.session.set('pool.size', 33); }")
    app.do("play")
    app.speed(20)
    app.until("() => __play.store.get().phase === 'done'", timeout=RUN_TIMEOUT)
    message.wait_for(timeout=3000)
    expect("不列入比較" in message.inner_text() and message.get_attribute("data-tone") == "aside", f"a round that does not count says {message.inner_text()!r}")
    message.locator("[data-do=result-close]").click()
    expect(not message.is_visible(), "知道了 does not close the message")


def a_few_seconds_then_the_result(app: App) -> None:
    """A round is shown for 6 s and the rest of it is computed. Whoever asks sees it in full, and a step of the learner's own is waited for."""
    page = app.page
    left, whole = page.locator(".step-left"), page.locator("[data-do=watch-all]")
    seconds = lambda: int(re.search(r"還要 (\d+) 秒", left.inner_text())[1])
    done = "() => __play.store.get().phase === 'done'"
    app.open("a5")
    app.watching()
    app.do("step")
    app.play_until(1000)
    expect(seconds() <= 6 and whole.is_visible(), f"a round of 30 s says {left.inner_text()!r}")
    app.until(done, timeout=RUN_TIMEOUT)
    skipped = page.evaluate("__skipped")
    expect(skipped is not None and 6000 <= skipped <= 6200, f"6 s are shown, and the rest was computed from {skipped} ms")
    expect(app.state("t") == 30_000 and app.state("lastRun.recorded") is True, f"the round ended at {app.state('t')} ms")
    page.locator("#round-result .rr-card").wait_for(timeout=3000)
    expect(not whole.is_visible() and not left.is_visible(), "the countdown stays after the round")

    app.do("step")  # 幫我調好
    app.do("step")
    app.play_until(1000)
    page.evaluate("__skipped = null")
    whole.click()
    expect(not whole.is_visible() and seconds() > 6, f"看完整段, and it says {left.inner_text()!r}")
    expect(page.evaluate("document.activeElement?.dataset.do") == "play", "the focus went with the button")
    app.play_until(8000)
    app.speed(20)
    app.until("() => Object.keys(__play.store.get().results).length === 2", timeout=RUN_TIMEOUT)
    expect(page.evaluate("__skipped") is None, "the round was to be seen in full")

    app.open("b4")
    app.watching()
    app.do("step")
    app.until("() => __play.store.get().phase === 'waiting'", timeout=RUN_TIMEOUT)
    skipped = page.evaluate("__skipped")
    expect(6000 <= skipped <= 6200 and app.state("t") == 30_000 and app.state("finishing") is False, f"computed from {skipped} ms up to {app.state('t')} ms")
    expect(app.text("[data-do=step]") == "換版" and not left.is_visible(), "the step of the learner is not asked for")
    app.do("step")
    app.until(done, timeout=RUN_TIMEOUT)
    skipped = page.evaluate("__skipped")
    expect(36_000 <= skipped <= 36_200 and app.state("lastRun.recorded") is True, f"after the step another 6 s are shown, not up to {skipped} ms")


def one_step_at_a_time(app: App) -> None:
    """The free build asks for one thing, then for the next one, and then for nothing."""
    app.open("sandbox")
    asked = [app.text(".step-text")]
    app.do("step")
    app.until("() => __play.store.get().phase === 'running'")
    asked.append(app.text(".step-text"))
    app.drag(app.item("worker"), app.on("app"))
    asked.append(app.text(".step-text"))
    expect(len(set(asked)) == 3 and all(0 < len(text) <= 20 for text in asked), f"the steps are {asked}")
    model = app.on("db")
    before = app.box('[data-chip="db"]')
    app.click(model)
    expect(not app.page.locator("#step").is_visible(), "the banner stays")
    app.still()
    now = app.box('[data-chip="db"]')
    expect(abs(now.left - before.left) < 2 and abs(now.top - before.top) < 2, f"the picture jumped when the banner went: {before}, {now}")


# --- the page


def keyboard_mission(app: App) -> None:
    """A1 from the address bar to the reveal without a mouse. Whatever has the focus shows it."""
    page = app.page

    def tab_to(selector: str) -> None:
        for _ in range(120):
            if page.evaluate("s => document.activeElement.matches(s)", selector):
                shown = page.evaluate("""() => {
                    const el = document.activeElement;
                    const ring = (e) => { const c = getComputedStyle(e); return c.outlineStyle !== 'none' && parseFloat(c.outlineWidth) >= 2; };
                    return ring(el) || (el.nextElementSibling !== null && ring(el.nextElementSibling)) || (el.closest('label') !== null && ring(el.closest('label')));
                }""")
                expect(shown, f"{selector} does not show that it has the focus")
                return
            page.keyboard.press("Tab")
        raise AssertionError(f"Tab does not reach {selector}")

    def done(count: int) -> None:
        app.until("n => Object.keys(__play.store.get().results).length === n", count, RUN_TIMEOUT)

    app.open("a1")
    tab_to("[data-do=play]")
    page.keyboard.press("Space")
    expect(app.state("phase") == "running", "the space bar does not start the run")
    tab_to("[data-do=finish]")
    page.keyboard.press("Enter")
    done(1)
    tab_to("[data-do=show-me]")
    page.keyboard.press("Enter")
    expect(page.evaluate("document.activeElement.closest('[data-knob]')?.dataset.knob") == "load.users", "帶我去 does not lead to the knob")
    tab_to("#knob-load-users")
    page.keyboard.press("ControlOrMeta+A")
    page.keyboard.type("100")
    page.keyboard.press("Enter")
    expect(page.evaluate("__play.session.remaining().length") == 0, "the round still wants something changed")
    tab_to("[data-do=finish]")
    page.keyboard.press("Enter")
    done(2)
    tab_to("[data-do=step]")
    page.keyboard.press("Enter")  # 幫我調好
    tab_to("[data-do=finish]")
    page.keyboard.press("Enter")
    done(3)
    tab_to("[data-do=step]")
    page.keyboard.press("Enter")
    page.locator(".reveal").wait_for()
    expect(page.evaluate("document.activeElement.matches('.reveal')"), "the focus did not go to the reveal")
    tab_to("[data-chip][aria-pressed=false]")
    page.keyboard.press("Enter")
    expect(app.page.evaluate("__play.canvas.selected") is not None, "Enter does not select a node")


def tab_keys(app: App) -> None:
    """A row of tabs is one stop for Tab. The arrow keys go through it."""
    app.open("sandbox?env=k8s")
    app.select(app.pods[0])
    for row, first, second in ((".panel-tabs", "tab-card", "tab-inspector"), ("#inspector .mirror-tabs", None, None)):
        tabs = app.page.locator(f"{row} [role=tab]")
        chosen = "(tabs) => tabs.map((tab) => [tab.getAttribute('aria-selected') === 'true', tab.tabIndex === 0, tab === document.activeElement])"
        if first:
            app.page.locator(f"#{first}").click()
        tabs.first.focus()
        app.page.keyboard.press("ArrowRight")
        expect(tabs.evaluate_all(chosen)[1] == [True] * 3 and sum(tab[1] for tab in tabs.evaluate_all(chosen)) == 1, f"{row}: ArrowRight does not go to the next tab: {tabs.evaluate_all(chosen)}")
        if second:
            expect(app.page.locator("#inspector").is_visible(), "the tab does not show its panel")
        app.page.keyboard.press("Home")
        expect(tabs.evaluate_all(chosen)[0] == [True] * 3, f"{row}: Home does not go to the first tab")
        app.page.keyboard.press("ArrowLeft")
        expect(tabs.evaluate_all(chosen)[-1] == [True] * 3, f"{row}: the arrow keys do not go round")


def reproduce(app: App) -> None:
    """The closing table opens the free build with the lab's own setup, not with what the last round left."""
    app.open("one-core")
    for done in range(app.page.evaluate("__play.store.get().mission.runs.length")):
        app.page.evaluate("() => { __play.session.applyTarget(); }")
        app.finish_round(done + 1)
    app.do("reveal")
    app.do("closing")
    app.page.locator("[data-do=setup]").last.click()
    app.until("() => __play.store.get().mode === 'sandbox'")
    same = app.page.evaluate("""async () => {
        const { normalizeConfig } = await import(new URL('sim/index.js', document.baseURI));
        const { config, knobs } = __play.store.get();
        const { setup } = __play.session.missions.find((mission) => mission.id === 'one-core').closing.rows.filter((row) => row.setup).at(-1);
        return JSON.stringify(config) === JSON.stringify(normalizeConfig(setup, knobs));
    }""")
    expect(same and app.config("load.client") == "fast", f"not the lab's setup: {app.config('load')}")


def share_link(app: App) -> None:
    """複製連結 brings somebody else to the same setup. Reload and the back button keep it."""
    app.open("sandbox?env=k8s&k8s.replicas=3&pgbouncer.enabled=on&endpoint.program=db:20~cpu:5")
    expect(app.config("k8s.replicas") == 3 and app.program == ["db", "cpu"], "the link was not read")
    app.page.evaluate("__play.session.set('pool.size', 30)")
    app.until("() => location.hash.includes('pool.size=30')")
    app.page.locator("#share").click()
    app.until("() => document.getElementById('notice').textContent.includes('複製好了')")
    link, mine = app.page.evaluate("navigator.clipboard.readText()"), app.state("config")
    app.page.goto("about:blank")
    app.page.goto(link)
    app.ready()
    expect(app.state("topology") == "k8s" and app.state("config") == mine, "the link leads to another setup")
    app.page.reload()
    app.ready()
    expect(app.state("config") == mine, "reloading lost the setup")
    app.page.locator(".pick-button").click()
    app.page.locator('.scenarios a[href$="#a3"]').click()
    app.until("() => __play.store.get().mission?.id === 'a3'")
    app.page.go_back()
    app.until("() => __play.store.get().mode === 'sandbox' && __play.store.get().config.pool.size === 30")
    app.open("sandbox?no.such=1")
    expect("讀不懂" in app.text("#notice"), "a broken link is not explained")


def model_dialog(app: App) -> None:
    app.open("a1")
    app.page.locator("#model-open").click()
    dialog = app.page.locator("dialog#model")
    expect(dialog.is_visible() and dialog.locator(".cal-lab").count() == 15, "not every lab is in the calibration table")
    app.no_sideways_scroll()
    app.page.keyboard.press("Escape")
    expect(not dialog.is_visible(), "Escape does not close the dialog")
    expect(app.page.evaluate("document.activeElement.id") == "model-open", "the focus did not return to the button")


def every_address(app: App) -> None:
    """Every scenario opens with its step on the screen, and fits the window."""
    app.open("a1")
    for address in [*app.page.evaluate("__play.session.missions.map((m) => m.id)"), "sandbox", "sandbox?env=k8s"]:
        app.open(address)
        app.no_sideways_scroll()
        expect(app.state("mode") == ("sandbox" if address.startswith("sandbox") else "mission"), f"{address} opened something else")
        expect(app.reachable("[data-do=step]") and app.reachable("[data-do=play]"), f"{address}: the step or the run controls cannot be reached")


def home_page(app: App) -> None:
    """The links of the course home page land where they say."""
    app.page.goto(app.base)
    links = app.page.locator('a[href^="play/"]').evaluate_all("(links) => links.map((a) => a.getAttribute('href'))")
    expect({"play/", "play/#a3", "play/#b4", "play/#sandbox?env=k8s"} <= set(links), f"the home page links to {links}")

    def opened(link: str) -> str:
        app.page.goto(app.base)
        app.page.locator(f'a[href="{link}"]').first.evaluate("(a) => a.click()")
        app.page.wait_for_url(f"**/{link}**")
        app.ready()
        if app.state("mode") == "mission":
            return app.state("mission.id")
        return "sandbox?env=k8s" if app.state("topology") == "k8s" else "sandbox"

    for link in dict.fromkeys(links):
        app.page.goto(app.base)
        app.page.evaluate("localStorage.clear()")
        expect(opened(link) == (link.partition("#")[2] or "sandbox"), f"{link} opened something else")
    app.open("a3")
    expect(opened("play/") == "a3", "the second visit does not go on where the first one ended")
    app.page.locator(".pick-button").click()
    app.page.locator('.scenarios a[href$="#a4"]').click()
    app.until("() => __play.store.get().mission?.id === 'a4'")
    app.page.go_back()
    app.until("() => __play.store.get().mission?.id === 'a3'")
    app.page.locator("a.home").click()
    app.page.wait_for_url(app.base)


def smooth(app: App) -> None:
    """10x, 4 Pods, 3,000 users: once everything is under way the main thread is never blocked for long."""
    app.open("sandbox?env=k8s&k8s.replicas=4&load.users=3000&load.spawnRate=1000&load.waitMin=1&load.waitMax=3")
    app.speed(10)
    app.play_until(8000)
    app.page.evaluate("""() => {
        globalThis.__long = [];
        new PerformanceObserver((list) => __long.push(...list.getEntries().map((entry) => Math.round(entry.duration)))).observe({ type: 'longtask' });
    }""")
    before = app.state("t")
    app.page.wait_for_timeout(6000)
    tasks, simulated = app.page.evaluate("__long"), (app.state("t") - before) / 1000
    print(f"      {simulated:.0f} simulated seconds in 6 s, long tasks (ms): {tasks}", flush=True)
    expect(simulated > 12, "the simulation barely moves")
    expect(max(tasks, default=0) <= LONGEST_TASK_MS, "the main thread was blocked")


def reduced_motion(app: App) -> None:
    """Nothing moves on its own: while a calm run goes on, the lines stand still, and no transition is left."""
    app.open("sandbox?load.users=20&load.waitMin=1&load.waitMax=2")
    app.play_until(3000)
    expect(all(light.out == "ok" for light in app.lights()), f"the lines are not lit: {app.lights()}")
    before = app.page.evaluate(PICTURE)
    app.page.wait_for_timeout(700)
    expect(app.state("phase") == "running" and app.page.evaluate(PICTURE) == before, "the lines move")
    longest = app.page.evaluate("Math.max(...[...document.querySelectorAll('*')].map((el) => Math.max(...getComputedStyle(el).transitionDuration.split(',').map(parseFloat))))")
    expect(longest == 0, f"a transition of {longest} s is left")


def without_fonts(app: App) -> None:
    """Google Fonts does not answer: the page is there, and a mission can be played."""
    app.open("a4")
    expect(app.page.evaluate("[...document.fonts].filter((font) => font.status === 'loaded').length") == 0, "the fonts were not blocked")
    app.do("step")
    app.play_until(1500)
    app.finish_round(1)
    app.no_sideways_scroll()


# --- phone


@dataclass
class Fingers:
    """Real touch input: Playwright itself only taps."""

    page: Page
    at: list[Point] = field(default_factory=list)

    def __post_init__(self) -> None:
        self.session = self.page.context.new_cdp_session(self.page)

    def _send(self, kind: str) -> None:
        self.session.send("Input.dispatchTouchEvent", {"type": kind, "touchPoints": [{"x": p.x, "y": p.y, "id": i} for i, p in enumerate(self.at)]})

    def down(self, *points: Point) -> None:
        self.at = list(points)
        self._send("touchStart")

    def move(self, *points: Point, steps: int = 8) -> None:
        start = self.at
        for step in range(1, steps + 1):
            share = step / steps
            self.at = [Point(a.x + (b.x - a.x) * share, a.y + (b.y - a.y) * share) for a, b in zip(start, points, strict=True)]
            self._send("touchMove")
            self.page.wait_for_timeout(16)

    def up(self) -> None:
        self.at = []
        self._send("touchEnd")
        self.page.wait_for_timeout(150)


def phone_mission(app: App, mission: str) -> None:
    """The step, its button and the run controls stay on the screen from the question to the reveal."""
    app.open(mission)
    app.no_sideways_scroll()
    expect(app.reachable("[data-do=step]"), "the first step cannot be reached")
    rounds = app.page.evaluate("__play.store.get().mission.runs.length")
    for done in range(rounds):
        if app.page.evaluate("__play.session.run.free === true"):  # the way out of a repair is in the card, which is a sheet here
            expect(app.reachable(".step-text") and app.reachable("#card-open"), "the step or the way to the question is covered")
            app.page.locator("#card-open").tap()
            app.page.locator("[data-do=stuck]").tap()
            app.page.locator("[data-do=solution]").scroll_into_view_if_needed()
            app.page.locator("[data-do=solution]").tap()
        if app.page.evaluate("__play.session.remaining().length") > 0:
            expect(app.reachable("[data-do=show-me]"), f"round {done + 1}: 帶我去 cannot be reached")
            app.page.locator("[data-do=show-me]").tap()
            app.page.wait_for_timeout(350)
            expect(app.reachable(".item:focus, .handler-board :focus, #inspector :focus"), f"round {done + 1}: 帶我去 shows nothing")
            app.page.locator("[data-do=step]").tap()
        expect(app.reachable("[data-do=step]"), f"round {done + 1} cannot be started")
        app.page.locator("[data-do=step]").tap()
        app.page.wait_for_timeout(350)
        expect(app.state("phase") == "running" and app.page.evaluate("__play.shell.panel") is None, "the sheet still covers the canvas")
        expect(app.reachable(".step-text") and app.reachable("[data-do=play]") and app.reachable("[data-do=finish]"), "the step or the run controls are covered")
        app.no_sideways_scroll()
        app.page.locator("[data-do=finish]").tap()
        app.until("n => Object.keys(__play.store.get().results).length === n", done + 1, RUN_TIMEOUT)
        app.page.locator("#round-result .rr-card").wait_for(timeout=3000)
        expect(app.reachable("[data-do=result-close]") and app.reachable(".step-text"), f"round {done + 1}: its result or the next step cannot be reached")
        app.no_sideways_scroll()
    app.page.locator("[data-do=step]").tap()
    app.page.locator(".reveal").wait_for()
    app.page.wait_for_timeout(300)
    expect(app.reachable(".reveal h2"), "the reveal is off the screen")
    app.no_sideways_scroll()


def phone_touch(app: App) -> None:
    """Tap to add, drag with a finger, pan with one and zoom with two, select a node and close its sheet."""
    app.open("sandbox?env=k8s")
    app.page.locator('[data-item="pod"]').tap()
    app.until_config("k8s.replicas", 3)
    app.page.locator('[data-item="awaitIO"]').tap()
    expect(app.program[-1] == "awaitIO", "a tap did not add the block")
    app.still()

    fingers = Fingers(app.page)
    middle, before = app.box(".scene").centre, app.camera
    fingers.down(middle.by(-30, 0), middle.by(30, 0))
    fingers.move(middle.by(-70, 0), middle.by(70, 0))
    fingers.up()
    expect(app.camera.scale > before.scale * 1.3, "two fingers do not zoom")
    # Now a part of the picture is out of sight, and one finger moves it, on whatever it lands.
    before = app.camera
    fingers.down(middle)
    fingers.move(middle.by(30, -40))
    fingers.up()
    expect(abs(app.camera.x - before.x - 30) < 6 and abs(app.camera.y - before.y + 40) < 6, f"panned from {before} to {app.camera}")
    app.page.locator("[data-do=fit]").tap()
    app.still()

    app.page.locator('[data-item="pgbouncer"]').scroll_into_view_if_needed()
    start = app.item("pgbouncer")
    fingers.down(start)
    fingers.move(app.on("db"), steps=14)
    fingers.up()
    expect(app.config("pgbouncer.enabled") is True, "dragging with a finger does not drop")

    app.still()
    before = app.camera
    app.page.locator('[data-chip="pgbouncer"]').tap()
    app.page.wait_for_timeout(350)
    expect(app.reachable("#inspector h2") and app.reachable(".step-text"), "the sheet does not show the node")
    app.on("pgbouncer")  # above the sheet
    expect(app.reachable('[data-chip="pgbouncer"]'), "the sheet covers the node it is about")
    app.page.locator("#panel-close").tap()
    app.page.wait_for_timeout(350)
    expect(app.page.evaluate("__play.shell.panel") is None and app.reachable("[data-do=play]"), "the sheet did not close")
    app.still()
    now = app.camera
    expect(abs(now.x - before.x) < 1 and abs(now.y - before.y) < 1, f"the picture did not go back: {before}, {now}")
    app.page.locator(".pick-button").tap()
    expect(app.reachable(".pick-home"), "there is no way back to the course")


# --- all of it


@dataclass
class Suite:
    only: list[str]
    fonts: bool = field(default_factory=fonts_reachable)
    failed: list[str] = field(default_factory=list)
    done: int = 0

    def check(self, name: str, problems: Problems, action: Callable[[], None]) -> None:
        if self.only and not any(part in name for part in self.only):
            return
        started = time.monotonic()
        try:
            action()
            found = problems.take()
        except Exception:  # report it and go on with the next check
            found = [traceback.format_exc(limit=4), *problems.take()]
        self.done += 1
        if found:
            self.failed.append(name)
        print(f"{'FAIL' if found else 'ok  '}  {name}  ({time.monotonic() - started:.1f} s)", flush=True)
        for line in found:
            print(f"      {line}", flush=True)

    @contextmanager
    def window(self, browser: Browser, base: str, width: int, height: int, *, fonts: bool = True, **options: Any) -> Iterator[tuple[App, Problems]]:
        """A browser context of its own, with nothing stored."""
        context = browser.new_context(locale="zh-TW", viewport={"width": width, "height": height}, permissions=["clipboard-read", "clipboard-write"], **options)
        if not (self.fonts and fonts):
            context.route(lambda url: urlsplit(url).hostname in FONT_HOSTS, lambda route: route.abort())
        problems = Problems(context, urlsplit(base).netloc)
        try:
            yield App(context.new_page(), base, fonts=self.fonts and fonts), problems
        finally:
            context.close()

    def run(self, app: App, problems: Problems, label: str, actions: list[Callable[[App], None]]) -> None:
        for action in actions:
            self.check(f"{label} {action.__name__}", problems, lambda action=action: action(app))


def main() -> int:
    suite = Suite(only=sys.argv[1:])
    palette = [block_drags, block_buttons, many_blocks, worker, users, pod, pgbouncer_and_hpa, into_kubernetes, delete_key]
    truth = [queues_show, lights_follow, failures_come_back_red, blocks_tell_the_truth, pods_keep_their_way, uneven_pods]
    canvas = [move_and_arrange, pan_zoom_fit, inspectors, pod_actions, cards_apart, cards, card_text, crowded_cluster]
    knobs = [users_slider, load_curve, crowd_adds_up, charts]
    quiet = [quiet_by_default, everything_opens, only_trouble_is_coloured, round_says_how_it_went, a_few_seconds_then_the_result, one_step_at_a_time]
    rest = [diagnosis_by_hand, mission_by_hand, mission_by_click, prompt_on_canvas, not_comparable, keyboard_mission, tab_keys, reproduce, share_link, model_dialog, every_address, home_page]
    with serve() as base, sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            with suite.window(browser, base, 1440, 900) as (app, problems):
                app.open("a1")
                for mission in app.page.evaluate("__play.session.missions.map((m) => m.id)"):
                    suite.check(f"1440x900 mission {mission}", problems, lambda mission=mission: walk_mission(app, mission))
            for action in [*palette, *truth, *canvas, *knobs, *quiet, *rest, smooth]:
                with suite.window(browser, base, 1440, 900) as (app, problems):
                    suite.run(app, problems, "1440x900", [action])
            with suite.window(browser, base, 1440, 900, reduced_motion="reduce") as (app, problems):
                suite.run(app, problems, "1440x900", [reduced_motion])
            with suite.window(browser, base, 1440, 900, fonts=False) as (app, problems):
                suite.run(app, problems, "1440x900", [without_fonts])
            for width, height in ((1440, 780), (1280, 720), (1100, 800)):
                with suite.window(browser, base, width, height) as (app, problems):
                    suite.run(app, problems, f"{width}x{height}", [small_window, small_window_cards, *([card_text] if width == 1100 else [])])
            with suite.window(browser, base, 900, 760) as (app, problems):
                suite.run(app, problems, "900x760", [every_address])
            with suite.window(browser, base, 390, 844, device_scale_factor=2, has_touch=True, is_mobile=True) as (app, problems):
                for mission in ("a1", "a3", "b4", "c2", "dx1"):
                    suite.check(f"390x844 mission {mission}", problems, lambda mission=mission: phone_mission(app, mission))
                suite.run(app, problems, "390x844", [phone_touch, uneven_pods, cards_apart, card_text, beyond_the_canvas, model_dialog, every_address])
        finally:
            browser.close()
    print(f"\n{len(suite.failed)} of {suite.done} failed: {', '.join(suite.failed)}" if suite.failed else f"\nall {suite.done} passed")
    return 1 if suite.failed else 0


if __name__ == "__main__":
    sys.exit(main())
