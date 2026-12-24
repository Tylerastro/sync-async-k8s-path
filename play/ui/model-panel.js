/** 「模型假設」: what the simulator models and what it does not, and how far it is from the labs. */
import { REPORT_ROWS } from '../sim/calibration-report.js';
import { SIMULATED } from '../sim/calibration-table.js';
import { h, repoLink, rich } from './dom.js';
import { formatAsWritten, formatCompact } from './format.js';

const MODELLED = [
  ['Locust', '每個 user 送出請求、等回應、等完 `wait_time` 再送下一個。Locust 自己也用 CPU，用滿了就送不出更多。'],
  ['event loop 與 GIL', '一個 process 同一時間只跑一段 Python。event loop 是一條先進先出的隊伍，每次 I/O 回來都要重新排隊；thread 之間輪流拿 GIL。'],
  ['threadpool、連線池、交易', '`def` 佔一條 thread；一筆交易從 BEGIN 到 ROLLBACK 佔一條連線，中間每一次來回都要回到 event loop 或 thread。等連線超過 `pool_timeout` 就是 HTTP 500。'],
  ['CPU limit 與記憶體', 'CPU limit 是每 100 ms 一份配額，用完就停。每個進行中的請求都佔記憶體，超過上限先變慢，再超過就被終止。'],
  ['Kubernetes', 'keep-alive 連線固定在同一個 Pod；probe 和一般請求排同一條 event loop；換版、preStop、CrashLoopBackOff、每 15 秒採樣的 HPA、PgBouncer 的 transaction pooling。'],
  ['畫布上的線和區塊', '區塊和所有數字，就是模擬在那一刻的狀態。線不是一個一個的請求：顏色說的是這一段現在的狀況（順暢、在排隊、有失敗），亮點移動的速度固定，和流量大小無關。流量看下面的 RPS。'],
];

const MISSING = [
  '多個節點，以及 Pod 之間搶同一個節點的 CPU。',
  'PostgreSQL 和 PgBouncer 的 CPU 用滿、鎖、慢查詢。lab 從來沒有把它們推到那裡，所以沒有數據可以校準。',
  'Ingress 或任何 HTTP proxy。lab 沒有放，所以這裡不會出現 502、503。',
  '真實的網路抖動和封包遺失。',
];

const ASSUMED = [
  'async 在 CPU 到 100% 之前就變慢（A7）：模型用「閒置後重新啟動的成本」和「垃圾回收的停頓」解釋。這是配出來的說法，lab 沒有直接量到。',
  '記憶體超過上限再加上等量的 swap 就被終止。A8 的容器為什麼消失，實測沒有證實。',
  'Service 沒有後端時，每秒大約只有一個連線會被明確拒絕，其他的一直等。數字來自 B3，原因（核心的 ICMP 限速）是推論。',
  'Pod 建立容器 0.8 秒、app 啟動 1.2 秒。實測只看得到從建立到 Ready 的總時間（B4、C3）。',
  '`max_connections` 調到比已經開的連線還少，等於重啟 PostgreSQL：所有連線斷掉，app 跟著重啟，照新的上限重新連線。真的 PostgreSQL 改這個設定一律要重啟；其他情況模擬器直接套用。',
  '旋鈕一改就生效是模擬器的捷徑。真的服務要重新部署；在 Kubernetes 環境裡，把「設定生效方式」改成換版，就會照真的來。',
];

const TITLES = {
  A1: 'Locust 入門', A2: '攻擊機瓶頸', A3: 'event loop 卡死', A4: 'sync vs async 打真 DB', A5: '連線池', A6: 'threadpool', A7: 'ORM 的成本', A8: '階梯加壓',
  B1: '第一次部署', B2: 'CPU limit', B3: 'probe', B4: '換版', C1: 'replicas', C2: 'PgBouncer', C3: 'HPA',
};

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

/** REPORT_ROWS with the simulated mean and the difference in percent. */
const CALIBRATION = REPORT_ROWS.map((row) => {
  const simulated = mean(SIMULATED[`${row.id}.${row.key}`]);
  return { ...row, simulated, offPct: (simulated / mean([row.measured].flat()) - 1) * 100 };
});

const signed = (percent) => `${Math.round(percent) > 0 ? '+' : ''}${Math.round(percent) || 0}%`;
const NEAR_PCT = 15;
const outside = (row) => Math.abs(row.offPct) > NEAR_PCT;

function labTable(lab) {
  const rows = CALIBRATION.filter((row) => row.lab === lab);
  const gaps = [...new Set(rows.flatMap((row) => row.gaps))];
  const unit = (row) => (row.unit ? ` ${row.unit}` : '');
  return h('section', { class: 'cal-lab' },
    h('table', {},
      h('caption', {}, `${lab}　${TITLES[lab]}`, h('a', { href: repoLink(rows[0].source) }, rows[0].source)),
      h('thead', {}, h('tr', {}, ['這一輪', '模擬', '實測', '差'].map((text) => h('th', { scope: 'col' }, text)))),
      h('tbody', {}, rows.map((row) => h('tr', {},
        h('th', { scope: 'row' }, row.label, row.what ? h('small', {}, row.what) : null),
        h('td', {}, formatCompact(row.simulated) + unit(row)),
        h('td', { class: 'lab' }, formatAsWritten(row.measured) + unit(row)),
        h('td', { class: outside(row) ? 'off' : '' }, signed(row.offPct)))))),
    gaps.length > 0 ? h('details', {}, h('summary', {}, `對不上的地方（${gaps.length}）`), h('ul', {}, gaps.map((text) => h('li', {}, text)))) : null);
}

function content(close) {
  const throughput = CALIBRATION.filter((row) => !row.unit);
  // Rounds that only differ in something the model does not feel (CPU limit 1 or 2) or repeat a setup give the same number.
  const distinct = new Set(throughput.map((row) => String(SIMULATED[`${row.id}.${row.key}`]))).size;
  const fit = throughput.filter((row) => !outside(row)).length;
  const labs = [...new Set(CALIBRATION.map((row) => row.lab))];
  const list = (items) => h('ul', {}, items.map((text) => h('li', {}, rich(text))));
  const section = (id, title, ...children) => h('section', { id: `model-${id}`, tabindex: -1 }, h('h3', {}, title), children);
  const sections = [
    section('has', '模擬了什麼', h('dl', {}, MODELLED.map(([name, text]) => h('div', {}, h('dt', {}, name), h('dd', {}, rich(text)))))),
    section('lacks', '沒有模擬什麼', list(MISSING)),
    section('assumes', '這些是假設，不是量到的', list(ASSUMED)),
    section('fit', '怎麼校準的',
      h('p', { class: 'cal-sum' }, h('b', {}, `${fit} / ${throughput.length}`), h('span', {}, `個 RPS 落在實測的 ±${NEAR_PCT}% 以內`)),
      h('p', {}, rich('階段 A（Docker Compose）用一組參數，階段 B、C（Kubernetes）用另一組，因為兩個階段跑在不同的平台和日期，課程本來就不互相比較。**每一組參數都套用到該階段的所有實驗，沒有任何一輪有自己專用的參數。** 所以下表會有對不上的地方，照樣列出來。')),
      h('p', {}, rich('這張表看的是**擬合**，不是驗證：很多參數就是照這些實測配出來的，有幾個主要只看一個 lab。每個請求的 CPU 看 A7，記憶體看 A8，進行中請求的額外 CPU 和記憶體看 A8 與 C3，換版時網路拆除和 Service 更新的時間看 B4，沒有後端時每秒拒絕幾個連線看 B3，PgBouncer 每筆交易的 CPU 看 C2。拿這幾個 lab 去比，對得上是應該的。')),
      h('p', {}, `下表的 ${throughput.length} 個 RPS 裡，模擬只有 ${distinct} 個不同的結果：有些輪的設定一樣，或差別在模擬裡沒有影響，不能當成獨立的證據。每個數字是三個亂數種子的平均；頁面上跑的是第一個種子，所以會差幾個百分點。沒落在 ±${NEAR_PCT}% 以內的標成橘色。延遲和 CPU 沒有校準得這麼準，只看方向。`)),
    section('labs', '每個 lab 的模擬和實測', h('div', { class: 'cal-grid' }, labs.map(labTable))),
  ];
  /** Not links: the address belongs to the missions. */
  const jump = (target) => {
    target.scrollIntoView({ block: 'start' });
    target.focus({ preventScroll: true });
  };
  return [
    h('header', {}, h('h2', { id: 'model-title', tabindex: -1 }, '模型假設'), h('button', { type: 'button', class: 'btn small', dataset: { do: 'close-model' }, onclick: close }, '關閉')),
    h('nav', { class: 'model-nav', 'aria-label': '跳到' }, sections.map((target) => h('button', { type: 'button', class: 'top-link', onclick: () => jump(target) }, target.firstChild.textContent))),
    h('div', { class: 'model-body', tabindex: 0, role: 'region', 'aria-label': '模型假設的內容' },
      h('p', { class: 'model-lede' }, rich('這裡跑的是**模型**，不是你的服務。它算得出方向和量級：誰先撞牆、隊伍排在哪、換一個旋鈕會往哪邊走。它算不出你的機器會打出多少 RPS，那要自己量。')),
      sections),
  ];
}

/** Fill the dialog on first use; the native dialog handles focus and Escape. */
export function mountModelPanel(dialog, opener) {
  const open = () => {
    if (!dialog.firstChild) dialog.append(...content(() => dialog.close()));
    dialog.showModal();
    dialog.querySelector('h2').focus();
  };
  opener.addEventListener('click', open);
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
}
