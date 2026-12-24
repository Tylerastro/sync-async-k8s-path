/** HorizontalPodAutoscaler on CPU, with the metrics-server delay in front of it. */
import { K8S_MODEL } from './calibration.js';

const RATE_PERIOD_MS = 15000; // behavior.scaleUp / scaleDown periodSeconds of labs/c3_hpa/manifests/hpa.yaml

export class Hpa {
  /**
   * @param {object} o
   * @param {() => import('./pod.js').Pod[]} o.pods       Pods that are not terminating
   * @param {() => number} o.current                      replicas the Deployment wants now
   * @param {(replicas: number, detail: object) => void} o.scale
   */
  constructor({ sched, config, pods, current, scale }) {
    this.sched = sched;
    this.pods = pods;
    this.current = current;
    this.scale = scale;
    this.config = config;
    /** Average utilization the last sync worked with, in % of requests. null = no metrics yet. */
    this.utilizationPct = null;
    this.desired = null;
    this.lastSyncAt = null;
    this.reason = 'no_metrics';
    this._recommendations = [];
    this._changes = [];
    this._scrape = this._scrape.bind(this);
    this._sync = this._sync.bind(this);
    sched.at(sched.now + K8S_MODEL.metricsScrapeMs, this._scrape);
    sched.at(sched.now + this._syncMs() * 0.7, this._sync);
  }

  _syncMs() {
    return this.config.hpa.syncSec * 1000;
  }

  reconfigure(config) {
    if (config.hpa.enabled !== this.config.hpa.enabled) {
      this._recommendations = [];
      this._changes = [];
      this.desired = null;
    }
    this.config = config;
  }

  /** metrics-server: CPU used since the previous scrape. A new Pod needs two scrapes before it has a value. */
  _scrape() {
    const { now } = this.sched;
    for (const pod of this.pods()) {
      const cpuMs = pod.cpuMs();
      if (pod.scrape) pod.cpuCores = (cpuMs - pod.scrape.cpuMs) / (now - pod.scrape.at);
      pod.scrape = { at: now, cpuMs };
    }
    this.sched.at(now + K8S_MODEL.metricsScrapeMs, this._scrape);
  }

  _sync() {
    const { now } = this.sched;
    this.sched.at(now + this._syncMs(), this._sync);
    const { hpa, k8s } = this.config;
    if (!hpa.enabled) return;
    this.lastSyncAt = now;
    const current = this.current();
    const pods = this.pods();
    const measured = pods.filter((p) => p.cpuCores !== null && p.everReady);
    let wanted = current;
    if (measured.length === 0) {
      this.utilizationPct = null;
      this.reason = 'no_metrics';
    } else {
      const sum = measured.reduce((total, p) => total + (100 * p.cpuCores) / k8s.cpuRequest, 0);
      this.utilizationPct = sum / measured.length;
      const tolerance = hpa.tolerancePct / 100;
      let ratio = this.utilizationPct / hpa.targetCpuPct;
      let count = measured.length;
      const missing = pods.length - count;
      if (Math.abs(ratio - 1) > tolerance && missing > 0) {
        // Pods without a value count as 0% before scaling up and as exactly on target before scaling down.
        const total = ratio > 1 ? sum : sum + missing * hpa.targetCpuPct;
        const conservative = total / pods.length / hpa.targetCpuPct;
        const flipped = (ratio > 1) !== (conservative > 1);
        ratio = flipped ? 1 : conservative;
        count = pods.length;
      }
      if (Math.abs(ratio - 1) <= tolerance + 1e-9) {
        this.reason = 'within_tolerance';
      } else {
        wanted = Math.ceil(ratio * count - 1e-9);
        this.reason = ratio > 1 ? 'above_target' : 'below_target';
      }
    }
    this.desired = this._limit(current, Math.min(hpa.max, Math.max(hpa.min, wanted)));
    if (this.desired !== current) {
      this._changes.push({ at: now, from: current });
      this.scale(this.desired, { from: current, utilizationPct: this.utilizationPct });
    }
  }

  /** Stabilization windows, then at most doubling or +4 Pods per 15 s. */
  _limit(current, wanted) {
    const { now } = this.sched;
    const { hpa } = this.config;
    this._recommendations.push({ at: now, replicas: wanted });
    const longest = Math.max(hpa.scaleUpWindowSec, hpa.scaleDownWindowSec) * 1000;
    this._recommendations = this._recommendations.filter((r) => r.at === now || r.at > now - longest);
    const within = (sec) => this._recommendations.filter((r) => r.at === now || r.at > now - sec * 1000).map((r) => r.replicas);
    this._changes = this._changes.filter((c) => c.at > now - RATE_PERIOD_MS);
    if (wanted > current) {
      const stable = Math.min(...within(hpa.scaleUpWindowSec));
      const base = this._changes[0]?.from ?? current;
      return Math.max(current, Math.min(stable, Math.max(2 * base, base + 4)));
    }
    if (wanted < current) return Math.min(current, Math.max(...within(hpa.scaleDownWindowSec)));
    return current;
  }

  snapshot() {
    const { hpa } = this.config;
    return {
      enabled: hpa.enabled,
      min: hpa.min,
      max: hpa.max,
      targetCpuPct: hpa.targetCpuPct,
      scaleUpAbovePct: hpa.targetCpuPct * (1 + hpa.tolerancePct / 100),
      utilizationPct: this.utilizationPct,
      current: this.current(),
      desired: this.desired,
      reason: this.reason,
      lastSyncAt: this.lastSyncAt,
    };
  }
}
