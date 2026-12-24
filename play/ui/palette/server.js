/** uvicorn worker processes. */
import { inEnvironment, mayChange } from '../canvas/offers.js';
import { workerWarning } from '../nodes/budget.js';
import { registerPalette, registerPaletteGroup } from '../registry.js';

registerPaletteGroup('server', { label: '伺服器', order: 30 });

registerPalette({
  group: 'server',
  order: 30,
  items(state) {
    const { workers } = state.config.server;
    return [{
      id: 'worker',
      offered: inEnvironment(state, 'server.workers') && mayChange(state, 'server.workers'),
      label: 'uvicorn worker',
      note: `現在 ${workers} 個`,
      badge: `${workers}`,
      hint: `拖到畫布上，或點一下，多一個 process：多一條 event loop、一個 threadpool 和一個連線池${workerWarning(state.config, state.topology)}`,
      tone: 'blue',
      enabled: workers < 4,
      reason: '最多 4 個 worker。',
      mini(pen) {
        pen.cylinder({ x: 0, y: 0, r: 0.8, h: 0.2, tone: 'blue' });
        pen.ring({ x: 0, y: 0, z: 0.2, r: 0.6, color: '#fffdf6', width: 6 });
        pen.buddy({ x: 0.05, y: 0.05, z: 0.2 }, { tone: 'blue', mood: 'busy', size: 1.05 });
      },
      miniOptions: { lift: -8 },
      payload: { kind: 'worker' },
      use: (session) => session.set('server.workers', session.state.config.server.workers + 1),
      keys: ['server.workers'],
    }];
  },
});
