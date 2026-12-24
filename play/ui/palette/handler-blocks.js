/** What an endpoint can do: the four blocks of a handler. They go on the handler board (nodes/handler-board.js). */
import { BLOCK_TYPES } from '../../sim/index.js';
import { blocksOffered } from '../canvas/offers.js';
import { addBlock, BLOCK_NAMES, blockTime } from '../nodes/handler-program.js';
import { registerPalette, registerPaletteGroup } from '../registry.js';

registerPaletteGroup('handler', { label: '端點裡做的事', order: 20 });

/** Each shape says what the block does to others: an arch lets them pass, a boulder does not. */
const BLOCK_MODELS = {
  awaitIO: {
    tone: 'blue', hint: '等待時讓出 event loop，別的請求可以先走',
    mini(pen) {
      pen.block({ x: -0.85, y: -0.3, w: 0.5, d: 0.6, h: 0.5, r: 0.12, tone: 'blue' });
      pen.block({ x: 0.35, y: -0.3, w: 0.5, d: 0.6, h: 0.5, r: 0.12, tone: 'blue' });
      pen.block({ x: -0.85, y: -0.3, z: 0.5, w: 1.7, d: 0.6, h: 0.28, r: 0.12, tone: 'blue' });
    },
  },
  blockingIO: {
    tone: 'orange', hint: '乾等，等的時候還佔著 thread 或整個 event loop',
    mini(pen) {
      pen.block({ x: -0.65, y: -0.65, w: 1.3, d: 1.3, h: 0.62, r: 0.36, tone: 'orange' });
      pen.face({ x: 0.45, y: 0.45, z: 0.42 }, { mood: 'sleep', size: 1.05, ink: '#7a3410' });
      pen.zzz({ x: -0.1, y: -0.3, z: 0.75 }, { phase: 0.35, color: '#873a10' });
    },
  },
  cpu: {
    tone: 'amber', hint: '真的在算，同一個 process 裡別人都要等',
    mini(pen) {
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + 0.2;
        pen.block({ x: Math.cos(a) * 0.68 - 0.16, y: Math.sin(a) * 0.68 - 0.16, w: 0.32, d: 0.32, h: 0.3, r: 0.08, tone: 'amber' });
      }
      pen.cylinder({ x: 0, y: 0, r: 0.6, h: 0.38, tone: 'amber' });
      pen.cylinder({ x: 0, y: 0, z: 0.38, r: 0.22, h: 0.12, tone: 'slate' });
    },
  },
  db: {
    tone: 'violet', hint: '借一條連線，等 PostgreSQL 回來',
    mini(pen) {
      for (let i = 0; i < 2; i++) pen.cylinder({ x: 0, y: 0, z: i * 0.42, r: 0.58, h: 0.36, tone: 'violet' });
    },
  },
};

registerPalette({
  group: 'handler',
  order: 20,
  items(state) {
    return (blocksOffered(state) ?? []).map((item) => {
      const { tone, hint, mini } = BLOCK_MODELS[item.type];
      const time = item[BLOCK_TYPES[item.type].field];
      return {
        id: time === undefined ? item.type : `${item.type}-${time}`,
        label: BLOCK_NAMES[item.type],
        note: item.note && item.note !== blockTime(item) ? `${item.note}，${blockTime(item)}` : blockTime(item),
        hint: `${hint}。拖進端點，或直接點一下`,
        tone,
        mini,
        payload: { kind: 'new-block', item },
        use: (session) => addBlock(session, item),
      };
    });
  },
});
