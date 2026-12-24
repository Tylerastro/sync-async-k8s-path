/**
 * Pointer drag and drop: mouse, pen and touch through pointer events. Every draggable must also work without dragging, so
 * makeDraggable() takes no keyboard option: give the element a click handler that does the default.
 *
 *   makeDraggable(el, { payload: () => ({ kind: 'pod', away?: text }) | null, ghost?: () => HTMLElement, onEnd?: (dropped) => void })
 *                 `away`: what the pointer says where a drop would do nothing
 *   addDropZone({ rect: () => DOMRect-like in client px, or el, accepts(payload, point), onDrop(payload, point),
 *                 hit?(point) -> boolean     for zones that are not rectangles, tested inside the rect
 *                 onHover?(state),     state: 'ready' (something droppable is being dragged) | 'over' | null
 *                 onMove?(payload, point),   every move over the zone; returns what a drop here would do, shown at the pointer
 *                 layer?: number })          0; what lies under other things has a lower one
 *   onDrag(fn)   fn(payload | null) when a drag begins and ends
 *
 * addDropZone returns a function that removes the zone. When zones overlap, the upper layer wins, and in it the one added last.
 */
import { h } from './dom.js';

const zones = [];
const watchers = new Set();
const THRESHOLD = 5;
const BELOW = 22;

export function addDropZone(zone) {
  const above = zones.findIndex((other) => (other.layer ?? 0) > (zone.layer ?? 0));
  zones.splice(above < 0 ? zones.length : above, 0, zone);
  return () => {
    const at = zones.indexOf(zone);
    if (at >= 0) zones.splice(at, 1);
  };
}

export function onDrag(fn) {
  watchers.add(fn);
  return () => watchers.delete(fn);
}

/** The browser fires a click after a drag; without this it would run the default action of the button under it. Keys still count. */
export function swallowClick() {
  const swallow = (click) => {
    if (click.detail === 0) return;
    click.stopPropagation();
    click.preventDefault();
  };
  addEventListener('click', swallow, { capture: true, once: true });
  setTimeout(() => removeEventListener('click', swallow, { capture: true }));
}

const rectOf = (zone) => (zone.el ? zone.el.getBoundingClientRect() : zone.rect());

function zoneAt(point, payload) {
  for (let i = zones.length - 1; i >= 0; i--) {
    const zone = zones[i];
    const r = rectOf(zone);
    if (!r || r.width === 0) continue;
    if (point.x < r.left || point.x > r.left + r.width || point.y < r.top || point.y > r.top + r.height) continue;
    if (zone.hit && !zone.hit(point)) continue;
    if (zone.accepts(payload, point)) return zone;
  }
  return null;
}

export function makeDraggable(el, { payload, ghost, onEnd }) {
  el.classList.add('draggable');
  el.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || !down.isPrimary || down.target.closest('input, [data-no-drag]')) return;
    let active = null;
    const moved = (e) => {
      if (e.pointerId !== down.pointerId) return;
      const point = { x: e.clientX, y: e.clientY };
      if (!active) {
        if (Math.hypot(point.x - down.clientX, point.y - down.clientY) < THRESHOLD) return;
        const data = payload();
        if (!data) return; // nothing to drag right now; the click handler says why
        const box = el.getBoundingClientRect();
        const hint = h('p', { class: 'drag-hint', hidden: true });
        const image = h('div', { class: 'drag-ghost' }, ghost ? ghost() : el.cloneNode(true), hint);
        document.body.append(image);
        if (!ghost) image.style.setProperty('--w', `${box.width}px`);
        document.body.classList.add('dragging');
        el.classList.add('is-dragged');
        const own = ghost ? { x: image.offsetWidth / 2, y: image.offsetHeight / 2 } : { x: down.clientX - box.left, y: down.clientY - box.top };
        active = { data, image, hint, over: null, dx: own.x, dy: own.y };
        for (const fn of watchers) fn(data);
        for (const zone of zones) if (zone.accepts(data, null)) zone.onHover?.('ready');
      }
      const over = zoneAt(point, active.data);
      if (over !== active.over) {
        active.over?.onHover?.('ready');
        over?.onHover?.('over');
        active.over = over;
      }
      const effect = over?.onMove?.(active.data, point) ?? active.data.away ?? '';
      const { hint, image } = active;
      hint.textContent = effect;
      hint.hidden = effect === '';
      // With something to show at the drop point, the picture hangs below the pointer instead of covering it.
      const left = point.x - active.dx;
      image.style.transform = `translate(${left}px, ${effect ? point.y + BELOW : point.y - active.dy}px)`;
      hint.style.marginLeft = `${Math.min(0, innerWidth - 8 - left - hint.offsetWidth)}px`;
      e.preventDefault();
    };
    const finish = (e) => {
      if (e.pointerId !== undefined && e.pointerId !== down.pointerId) return;
      removeEventListener('pointermove', moved);
      removeEventListener('pointerup', finish);
      removeEventListener('pointercancel', finish);
      removeEventListener('keydown', escape);
      if (!active) return;
      const { data, image } = active;
      image.remove();
      document.body.classList.remove('dragging');
      el.classList.remove('is-dragged');
      for (const zone of zones) zone.onHover?.(null);
      const point = { x: e.clientX, y: e.clientY };
      const target = e.type === 'pointerup' ? zoneAt(point, data) : null;
      if (e.type === 'pointerup') swallowClick();
      active = null;
      target?.onDrop(data, point);
      for (const fn of watchers) fn(null);
      onEnd?.(target !== null);
    };
    const escape = (e) => { if (e.key === 'Escape') finish(e); };
    addEventListener('pointermove', moved, { passive: false });
    addEventListener('pointerup', finish);
    addEventListener('pointercancel', finish);
    addEventListener('keydown', escape);
  });
}
