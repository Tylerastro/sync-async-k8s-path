/**
 * The endpoint as a list in the inspector: async def or def, a time per block, up, down, remove, add. The same edits as
 * dragging on the board (handler-board.js), for keyboard, touch and handlers with many blocks. It takes the place of the
 * plain switch for endpoint.kind, because the two only make sense together.
 */
import { BLOCK_TYPES } from '../../sim/index.js';
import { blocksOffered, mayChange } from '../canvas/offers.js';
import { h } from '../dom.js';
import { formatBlock } from '../format.js';
import { registerControl } from '../registry.js';
import { keepFocus, timeField } from './handler-fields.js';
import { addBlock, blockTime, KINDS, MAX_BLOCKS, moveBlock, removeBlock } from './handler-program.js';

registerControl({
  key: 'endpoint.kind',
  create({ session, id }) {
    let goingTo = [];
    const kinds = Object.entries(KINDS).map(([kind, { title, where }]) => h('label', { class: 'seg' },
      h('input', { type: 'radio', name: `${id}-kind`, value: kind, onchange: () => { if (!session.set('endpoint.kind', kind)) check(session.state); } }),
      h('span', {}, h('code', {}, title), h('small', {}, where))));
    const list = h('ol', { class: 'program' });
    const add = h('div', { class: 'program-add', role: 'group', 'aria-label': '加一個積木' });
    const count = h('small', { class: 'program-count' });
    const el = h('fieldset', { class: 'knob handler-editor' }, h('legend', { class: 'knob-label' }, '端點寫法'), h('div', { class: 'segs' }, kinds),
      h('p', { class: 'program-head' }, '每個請求依序做', count), list, add);

    const check = ({ config }) => {
      for (const label of kinds) label.firstChild.checked = label.firstChild.value === config.endpoint.kind;
    };

    function row(block, index, total) {
      const { label } = BLOCK_TYPES[block.type];
      const step = (text, name, key, enabled, run) => h('button', { type: 'button', class: 'program-btn', 'aria-label': `第 ${index + 1} 個，${label}，${name}`, title: name, disabled: !enabled, dataset: { key }, onclick: run }, text);
      const move = (to) => () => {
        goingTo = [to < index ? `up-${to}` : `down-${to}`, to < index ? `down-${to}` : `up-${to}`];
        moveBlock(session, index, to);
      };
      return h('li', { class: `program-row b-${block.type}`, dataset: { block: block.type, index } },
        h('span', { class: 'program-name' }, label),
        h('span', { class: 'program-time' }, timeField({ session, index, key: `ms-${index}` }), h('small', {}, 'ms')),
        step('↑', '往前移', `up-${index}`, index > 0, move(index - 1)),
        step('↓', '往後移', `down-${index}`, index < total - 1, move(index + 1)),
        step('×', '移除', `cut-${index}`, true, () => removeBlock(session, index)));
    }

    let shown = '';
    return {
      covers: ['endpoint.program'],
      el,
      update(state, goal) {
        const { kind, program } = state.config.endpoint;
        const offered = blocksOffered(state);
        const wanted = !!goal && JSON.stringify(goal.endpoint) !== JSON.stringify(state.config.endpoint);
        el.classList.toggle('wanted', wanted);
        check(state);
        const now = JSON.stringify([kind, program, offered, mayChange(state, 'endpoint.kind')]);
        if (now === shown) return;
        shown = now;
        count.textContent = offered ? `${program.length} / ${MAX_BLOCKS}` : '';
        keepFocus(el, () => {
          list.replaceChildren(...(program.length === 0 ? [h('li', { class: 'program-empty' }, '什麼都不做，直接回應。')]
            : program.map((block, i) => (offered ? row(block, i, program.length) : h('li', { class: `program-row b-${block.type}` }, h('span', { class: 'program-name' }, formatBlock(block)))))));
          add.hidden = !offered;
          add.replaceChildren(...(offered ?? []).map((item, i) => h('button', {
            type: 'button', class: `program-new b-${item.type}`, disabled: program.length >= MAX_BLOCKS, dataset: { key: `new-${i}`, add: item.type }, onclick: () => addBlock(session, item),
          }, `＋ ${BLOCK_TYPES[item.type].label}`, h('small', {}, item.note ?? blockTime(item)))));
        }, goingTo);
        goingTo = [];
      },
    };
  },
});
