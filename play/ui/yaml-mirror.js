/**
 * Kubernetes YAML for the current knobs. Same objects, fields and order as k8s/*.yaml; yaml-mirror.test.js compares the
 * two. What the course's manifests do not have (workers, max_overflow) is written the way labkit/k8s.py patches it, or
 * left as a comment.
 */
import { registerMirror } from './registry.js';

/** 1 -> "1", 0.5 -> 500m */
const cpu = (cores) => (Number.isInteger(cores) ? `"${cores}"` : `${Math.round(cores * 1000)}m`);

const probe = (name, path, { periodSec, timeoutSec, failureThreshold }) => [
  `          ${name}:`,
  '            httpGet:',
  `              path: ${path}`,
  '              port: http',
  `            periodSeconds: ${periodSec}`,
  `            timeoutSeconds: ${timeoutSec}`,
  `            failureThreshold: ${failureThreshold}`,
];

function appLines({ server, pool, memory, k8s, readiness, liveness, pgbouncer, hpa }) {
  const rolling = k8s.strategy === 'RollingUpdate';
  return [
    '# k8s/app.yaml',
    'kind: ConfigMap',
    'metadata:',
    '  name: app-config',
    'data:',
    `  DB_POOL_SIZE: "${pool.size}"`,
    ...(pool.maxOverflow > 0 ? [`  # max_overflow=${pool.maxOverflow} 寫在 app/db.py，不是環境變數`] : []),
    `  THREADPOOL_SIZE: "${server.threadpool}"`,
    '---',
    'kind: Deployment',
    'metadata:',
    '  name: app',
    'spec:',
    hpa.enabled ? '  # replicas 不寫，交給 HPA' : `  replicas: ${k8s.replicas}`,
    '  strategy:',
    `    type: ${k8s.strategy}`,
    ...(rolling ? ['    rollingUpdate:', `      maxSurge: ${k8s.maxSurge}`, `      maxUnavailable: ${k8s.maxUnavailable}`] : []),
    `  progressDeadlineSeconds: ${k8s.progressDeadlineSec}`,
    '  template:',
    '    spec:',
    `      terminationGracePeriodSeconds: ${k8s.graceSec}`,
    '      containers:',
    '        - name: app',
    '          image: loadtest-app:stage2',
    ...(server.workers > 1 ? [`          args: ["uvicorn", "app.main:app", "--workers", "${server.workers}"]`] : []),
    '          env:',
    '            - name: DATABASE_URL',
    `              value: postgresql://$(POSTGRES_USER):$(POSTGRES_PASSWORD)@${pgbouncer.enabled ? 'pgbouncer' : 'db'}:5432/social`,
    ...(k8s.preStopSec > 0
      ? ['          lifecycle:', '            preStop:', '              exec:', `                command: ["sleep", "${k8s.preStopSec}"]`]
      : ['          # 沒有 preStop：SIGTERM 馬上送出']),
    ...(readiness.enabled ? probe('readinessProbe', '/readyz', readiness) : ['          # 沒有 readinessProbe：容器一啟動就算 Ready']),
    ...(liveness.enabled ? probe('livenessProbe', '/healthz', liveness) : ['          # 沒有 livenessProbe：卡住也不會重啟']),
    '          resources:',
    '            requests:',
    `              cpu: ${cpu(k8s.cpuRequest)}`,
    '            limits:',
    `              cpu: ${cpu(server.cpuLimit)}`,
    `              memory: ${memory.limitMiB}Mi`,
    '---',
    'kind: Service',
    'metadata:',
    '  name: app',
    'spec:',
    '  type: ClusterIP',
    '  selector:',
    '    app: app',
    '  ports:',
    '    - name: http',
    '      port: 8000',
    '      targetPort: http',
  ];
}

const hpaLines = ({ hpa }) => [
  '---',
  '# k8s/hpa.yaml',
  'kind: HorizontalPodAutoscaler',
  'metadata:',
  '  name: app',
  'spec:',
  '  scaleTargetRef:',
  '    kind: Deployment',
  '    name: app',
  `  minReplicas: ${hpa.min}`,
  `  maxReplicas: ${hpa.max}`,
  '  metrics:',
  '    - type: Resource',
  '      resource:',
  '        name: cpu',
  '        target:',
  '          type: Utilization',
  `          averageUtilization: ${hpa.targetCpuPct}`,
  '  behavior:',
  '    scaleUp:',
  `      stabilizationWindowSeconds: ${hpa.scaleUpWindowSec}`,
  '    scaleDown:',
  `      stabilizationWindowSeconds: ${hpa.scaleDownWindowSec}`,
];

const pgbouncerLines = ({ pgbouncer }) => [
  '---',
  '# k8s/pgbouncer.yaml',
  'kind: Deployment',
  'metadata:',
  '  name: pgbouncer',
  'spec:',
  '  replicas: 1',
  '  template:',
  '    spec:',
  '      containers:',
  '        - name: pgbouncer',
  '          env:',
  '            - name: DB_HOST',
  '              value: db',
  '            - name: POOL_MODE',
  '              value: transaction',
  '            - name: MAX_CLIENT_CONN',
  `              value: "${pgbouncer.maxClientConn}"`,
  '            - name: DEFAULT_POOL_SIZE',
  `              value: "${pgbouncer.defaultPoolSize}"`,
];

const dbLines = ({ db }) => ['---', '# k8s/db.yaml', '      containers:', '        - name: postgres', `          args: ["postgres", "-c", "max_connections=${db.maxConnections}"]`];

export function yamlLines(config) {
  return [...appLines(config), ...(config.hpa.enabled ? hpaLines(config) : []), ...(config.pgbouncer.enabled ? pgbouncerLines(config) : []), ...dbLines(config)];
}

registerMirror({
  id: 'yaml',
  label: 'Kubernetes YAML',
  order: 20,
  lang: 'yaml',
  when: (state) => state.topology === 'k8s',
  lines: yamlLines,
  starts: { deployment: 'kind: Deployment', pod: '  template:', machine: '          resources:', service: 'kind: Service', database: '# k8s/db.yaml', hpa: '# k8s/hpa.yaml', pgbouncer: '# k8s/pgbouncer.yaml' },
});
