/** Line icons for buttons, 16 x 16 in the colour of the text. */
const PATHS = {
  play: '<path d="M4.5 3v10l8-5z" fill="currentColor" stroke-linejoin="round"/>',
  pause: '<path d="M5.2 3.2v9.6M10.8 3.2v9.6" stroke-width="2.6"/>',
  restart: '<path d="M3.2 8a4.8 4.8 0 1 0 1.6-3.6L3 6M3 2.6V6h3.4"/>',
  finish: '<path d="M3 3.4v9.2L9.4 8zM12.4 3.4v9.2" fill="currentColor" stroke-linejoin="round"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  down: '<path d="M4 6.4l4 4 4-4"/>',
  check: '<path d="M3.4 8.6l3 3 6.2-7"/>',
  cross: '<path d="M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2"/>',
  goto: '<path d="M8 2.8v2M8 11.2v2M2.8 8h2M11.2 8h2"/><circle cx="8" cy="8" r="3.4"/>',
};

export function icon(name) {
  const box = document.createElement('span');
  box.className = 'icon';
  box.setAttribute('aria-hidden', 'true');
  box.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${PATHS[name]}</svg>`; // only the constants above
  return box;
}
