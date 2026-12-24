/** Where the paper lies in the window: pan, zoom, fit. DOM-free; scene.js binds pointer, wheel and keys to it. */
export const MIN_ZOOM = 0.3;
export const MAX_ZOOM = 2.6;
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/** What all items cover together at a scale, in px from the paper's origin. */
function extentOf(items, scale) {
  const e = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const { left, right, top, bottom, pad = {} } of items) {
    e.left = Math.min(e.left, left * scale - (pad.left ?? 0));
    e.right = Math.max(e.right, right * scale + (pad.right ?? 0));
    e.top = Math.min(e.top, top * scale - (pad.top ?? 0));
    e.bottom = Math.max(e.bottom, bottom * scale + (pad.bottom ?? 0));
  }
  return e;
}

export class Camera {
  constructor() {
    this.scale = 1;
    this.x = 0;
    this.y = 0;
    this._goal = null;
  }

  toScreen(p) {
    return { x: p.x * this.scale + this.x, y: p.y * this.scale + this.y };
  }

  toPaper(p) {
    return { x: (p.x - this.x) / this.scale, y: (p.y - this.y) / this.scale };
  }

  pan(dx, dy) {
    this._goal = null;
    this.x += dx;
    this.y += dy;
  }

  /** Zoom by a factor and keep the paper under `point` (screen px) where it is. */
  zoom(factor, point) {
    this._goal = null;
    const next = clamp(this.scale * factor, MIN_ZOOM, MAX_ZOOM);
    const real = next / this.scale;
    this.x = point.x - (point.x - this.x) * real;
    this.y = point.y - (point.y - this.y) * real;
    this.scale = next;
  }

  /**
   * The camera that shows every item inside `view` (screen px rect), or, where that would take a zoom below `min`, what comes
   * first of them: from the left, from the top.
   * An item is a paper rect plus `pad`, px around it that do not grow with the zoom (labels, the handler board).
   */
  static fitting(items, view, { min = MIN_ZOOM, max = 1.5 } = {}) {
    if (items.length === 0) return { scale: 1, x: view.left + view.width / 2, y: view.top + view.height / 2 };
    let low = min;
    let high = Math.min(max, MAX_ZOOM);
    for (let i = 0; i < 22; i++) {
      const mid = (low + high) / 2;
      const e = extentOf(items, mid);
      if (e.right - e.left <= view.width && e.bottom - e.top <= view.height) low = mid;
      else high = mid;
    }
    const e = extentOf(items, low);
    return {
      scale: low,
      x: e.right - e.left > view.width + 1 ? view.left - e.left : view.left + (view.width - (e.left + e.right)) / 2,
      y: e.bottom - e.top > view.height + 1 ? view.top - e.top : view.top + (view.height - (e.top + e.bottom)) / 2,
    };
  }

  /**
   * The same, with a corner of the view (its upper right one, a screen px rect) that has to stay free. Most pictures leave it
   * free anyway; the others move away from it, and get smaller if that is not enough.
   */
  static fittingBeside(items, view, corner, limits) {
    const whole = Camera.fitting(items, view, limits);
    if (!corner) return whole;
    const clear = ({ scale, x, y }) => items.every(({ left, right, top, bottom, pad = {} }) => right * scale + x + (pad.right ?? 0) <= corner.left || top * scale + y - (pad.top ?? 0) >= corner.bottom
      || left * scale + x - (pad.left ?? 0) >= corner.right || bottom * scale + y + (pad.bottom ?? 0) <= corner.top);
    for (let { scale } = whole; scale >= MIN_ZOOM; scale *= 0.97) {
      const e = extentOf(items, scale);
      const at = [view.left - e.left, view.top - e.top]; // as far left, as far up as it goes
      const room = [view.width - (e.right - e.left), view.height - (e.bottom - e.top)].map((free) => Math.max(0, free));
      // In the middle if possible, otherwise away from the corner: to the left, down, or both.
      for (const [across, down] of [[0.5, 0.5], [0.5, 0.75], [0.25, 0.5], [0.5, 1], [0, 0.5], [0.25, 1], [0, 1]]) {
        const camera = { scale, x: at[0] + room[0] * across, y: at[1] + room[1] * down };
        if (clear(camera)) return camera;
      }
    }
    return whole;
  }

  /** Go to { scale, x, y }, at once or over the next frames (advance()). */
  moveTo(goal, { animate = false } = {}) {
    if (animate) this._goal = goal;
    else {
      this._goal = null;
      Object.assign(this, { scale: goal.scale, x: goal.x, y: goal.y });
    }
  }

  /** @returns {boolean} whether it moved */
  advance(dt) {
    const goal = this._goal;
    if (!goal) return false;
    const k = 1 - Math.exp(-dt * 11);
    this.scale += (goal.scale - this.scale) * k;
    this.x += (goal.x - this.x) * k;
    this.y += (goal.y - this.y) * k;
    if (Math.abs(goal.x - this.x) + Math.abs(goal.y - this.y) < 0.4 && Math.abs(goal.scale - this.scale) < 0.002) this.moveTo(goal);
    return true;
  }
}
