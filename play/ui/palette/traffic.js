/** More users. The exact number is in Locust's inspector. */
import { mayChange } from '../canvas/offers.js';
import { formatNumber } from '../format.js';
import { addUsers, userStep } from '../nodes/locust.js';
import { registerPalette, registerPaletteGroup } from '../registry.js';

registerPaletteGroup('traffic', { label: '流量', order: 10 });

registerPalette({
  group: 'traffic',
  order: 10,
  items(state) {
    const { users, mode } = state.config.load;
    return [{
      id: 'users',
      offered: mayChange(state, 'load.users'),
      label: '使用者',
      note: `加 ${formatNumber(userStep(users))} 人`,
      hint: '拖到畫布上，或點一下，讓更多 user 同時送請求',
      tone: 'leaf',
      enabled: mode !== 'curve' && users < 5000,
      reason: mode === 'curve' ? '現在人數由負載曲線決定。要直接加人，先把流量模式換成「固定人數」。' : 'users 最多 5,000。',
      mini(pen) {
        pen.buddy({ x: -0.1, y: -0.1 }, { tone: 'leaf', mood: 'calm', size: 1.05 });
        pen.buddy({ x: -0.05, y: 0.65 }, { tone: 'leaf', mood: 'busy', size: 1, look: 0.5 });
        pen.buddy({ x: 0.65, y: 0.0 }, { tone: 'leaf', mood: 'busy', size: 1, look: -0.5 });
      },
      miniOptions: { lift: -12, scale: 0.8 },
      payload: { kind: 'users' },
      use: addUsers,
      keys: ['load.users'],
    }];
  },
});
