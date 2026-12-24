/** Pod, PgBouncer and HPA. From the single-container environment, putting one down moves the setup to Kubernetes. */
import { K8S_KNOBS } from '../../sim/k8s/index.js';
import { inEnvironment, mayChange, patchAnywhere } from '../canvas/offers.js';
import { changeReplicas } from '../nodes/replicas.js';
import { registerDropTarget, registerPalette, registerPaletteGroup } from '../registry.js';

registerPaletteGroup('k8s', { label: 'Kubernetes', order: 40 });

const switches = (state) => !inEnvironment(state, 'k8s.replicas');
/** What the knob allows. */
const MOST = K8S_KNOBS.find((knob) => knob.key === 'k8s.replicas').max;
const SWITCH = '換到 Kubernetes 環境，';

function addPod(session) {
  if (switches(session.state)) return patchAnywhere(session, { k8s: { replicas: 2 } });
  return changeReplicas(session, 1);
}
const addPgbouncer = (session) => patchAnywhere(session, { pgbouncer: { enabled: true } });
const addHpa = (session) => patchAnywhere(session, { hpa: { enabled: true } });

const ITEMS = [
  {
    id: 'pod', key: 'k8s.replicas', kind: 'pod', label: 'Pod', tone: 'wood', add: addPod,
    note: ({ config }) => `replicas ${config.k8s.replicas}`,
    badge: ({ config }) => `${config.k8s.replicas}`,
    effect: ({ config }) => `replicas ${config.k8s.replicas} 改成 ${config.k8s.replicas + 1}`,
    blocked: ({ config }) => (config.hpa.enabled ? 'HPA 開著，Pod 數由它決定。要自己控制，先把 HPA 關掉。' : config.k8s.replicas >= MOST ? `最多 ${MOST} 個 Pod。` : null),
    mini(pen) {
      pen.block({ x: -0.9, y: -0.75, w: 1.8, d: 1.5, h: 0.3, r: 0.2, tone: 'wood' });
      pen.paint({ x: -0.75, y: -0.6, z: 0.3, w: 1.5, d: 1.2, r: 0.12, tone: 'paper' });
      pen.buddy({ x: 0, y: 0, z: 0.3 }, { tone: 'blue', mood: 'calm', size: 1 });
    },
    miniOptions: { lift: -8, scale: 0.5 },
  },
  {
    id: 'pgbouncer', key: 'pgbouncer.enabled', kind: 'pgbouncer', label: 'PgBouncer', tone: 'violet', add: addPgbouncer,
    note: () => '共用資料庫連線',
    effect: () => '放在 app 和 PostgreSQL 中間，app 會換版重連',
    blocked: ({ config }) => (config.pgbouncer.enabled ? 'PgBouncer 已經在了。' : null),
    mini(pen) {
      pen.block({ x: -0.8, y: -0.5, w: 1.6, d: 1, h: 0.36, r: 0.2, tone: 'violet' });
      pen.cylinder({ x: 0, y: 0, z: 0.36, r: 0.34, h: 0.34, tone: 'slate' });
    },
  },
  {
    id: 'hpa', key: 'hpa.enabled', kind: 'hpa', label: 'HPA', tone: 'slate', add: addHpa,
    note: () => '依 CPU 加減 Pod',
    effect: () => '開啟自動擴縮，之後 Pod 數由 HPA 決定',
    blocked: ({ config }) => (config.hpa.enabled ? 'HPA 已經開了。' : null),
    mini(pen) {
      pen.block({ x: -0.6, y: -0.6, w: 1.2, d: 1.2, h: 0.24, r: 0.2, tone: 'slate' });
      pen.cylinder({ x: 0, y: 0, z: 0.24, r: 0.4, h: 0.16, tone: 'paper' });
      pen.ring({ x: 0, y: 0, z: 0.4, r: 0.27, tone: 'amber', width: 4.5, from: 0.5, to: 1.15 });
    },
  },
];

registerPalette({
  group: 'k8s',
  order: 40,
  items(state) {
    const away = switches(state);
    return ITEMS.map((item) => {
      const reason = away ? null : item.blocked(state);
      return {
        id: item.id,
        offered: mayChange(state, item.key),
        label: item.label,
        note: away ? '' : item.note(state),
        badge: away ? null : item.badge?.(state) ?? null,
        hint: away ? `${SWITCH}加上 ${item.label}` : item.effect(state),
        tone: item.tone,
        mini: item.mini,
        miniOptions: item.miniOptions,
        enabled: reason === null,
        reason,
        payload: { kind: item.kind },
        use: item.add,
        keys: [item.key],
      };
    });
  },
});

for (const item of ITEMS) {
  registerDropTarget({
    id: item.id,
    accepts: (payload, view) => payload.kind === item.kind && (switches(view.state) ? view.state.mode === 'sandbox' : item.blocked(view.state) === null),
    preview: (payload, view) => (switches(view.state) ? `${SWITCH}加上 ${item.label}` : item.effect(view.state)),
    drop: (payload, view) => item.add(view.session),
  });
}
