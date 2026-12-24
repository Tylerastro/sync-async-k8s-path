import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const tokens = Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map(([, name, value]) => [name, value]));
const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => {
  const [dark, light] = [luminance(tokens[a]), luminance(tokens[b])].sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};

test('text colours reach WCAG AA on every ground they are used on', () => {
  const pairs = [
    ...['--ink', '--muted', '--dim', '--amber', '--sync', '--async', '--ok', '--bad', '--violet', '--cyan'].flatMap((text) => ['--bg', '--surface', '--surface-2'].map((ground) => [text, ground])),
    ...['sync', 'async', 'ok', 'bad', 'violet', 'cyan', 'amber'].map((name) => [`--${name}`, `--${name}-soft`]),
    ...['--desk', '--mat'].flatMap((ground) => [['--ink', ground], ['--muted', ground]]),
    ['--amber-ink', '--amber-fill'],
  ];
  const poor = pairs.map(([text, ground]) => [text, ground, contrast(text, ground).toFixed(2)]).filter(([, , ratio]) => ratio < 4.5);
  assert.deepEqual(poor, []);
});
