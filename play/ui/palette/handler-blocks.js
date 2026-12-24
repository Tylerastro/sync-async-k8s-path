/** What an endpoint can do: the four blocks of a handler. They go on the handler board (nodes/handler-board.js). */
import { BLOCK_TYPES } from '../../sim/index.js';
import { blocksOffered } from '../canvas/offers.js';
import { addBlock, BLOCK_NAMES, blockTime } from '../nodes/handler-program.js';
import { registerPalette, registerPaletteGroup } from '../registry.js';

registerPaletteGroup('handler', { label: '端點裡做的事', order: 20 });

/** Colour and picture of a block: the colour is the one its chip has on the endpoint. */
const BLOCK_MODELS = {
  awaitIO: { tone: 'blue', picture: 'io', hint: '等待時讓出 event loop，別的請求可以先走' },
  blockingIO: { tone: 'orange', picture: 'wait', hint: '乾等，等的時候還佔著 thread 或整個 event loop' },
  cpu: { tone: 'amber', picture: 'cpu', hint: '真的在算，同一個 process 裡別人都要等' },
  db: { tone: 'violet', picture: 'database', hint: '借一條連線，等 PostgreSQL 回來' },
};

registerPalette({
  group: 'handler',
  order: 20,
  items(state) {
    return (blocksOffered(state) ?? []).map((item) => {
      const { tone, hint, picture } = BLOCK_MODELS[item.type];
      const time = item[BLOCK_TYPES[item.type].field];
      return {
        id: time === undefined ? item.type : `${item.type}-${time}`,
        label: BLOCK_NAMES[item.type],
        note: item.note && item.note !== blockTime(item) ? `${item.note}，${blockTime(item)}` : blockTime(item),
        hint: `${hint}。拖進端點，或直接點一下`,
        tone,
        picture,
        payload: { kind: 'new-block', item },
        use: (session) => addBlock(session, item),
      };
    });
  },
});
