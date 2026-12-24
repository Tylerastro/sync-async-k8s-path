/** Rounds that reproduce a run of labs B1-B4 and C1-C3. */
import { KNOBS, normalizeConfig } from '../sim/index.js';
import { K8S_KNOBS, K8S_SCENARIOS, k8sGapsFor, mergePartials } from '../sim/k8s/index.js';

/** The lab numbers under the names METRICS uses. Repeated runs stay an array; failures are sent minus succeeded. */
function measuredFor({ p95MsRuns, okRpsAt, p95MsAt, ...rest }) {
  return {
    ...rest,
    ...(rest.sent && { failures: rest.sent - rest.ok, probeFailures: rest.probeSent - rest.probeOk }),
    ...(p95MsRuns && { p95Ms: p95MsRuns }),
    ...(okRpsAt && { okRps2000: okRpsAt[1], okRps3000: okRpsAt[2] }),
    ...(p95MsAt && { p95At2000: p95MsAt[1], p95At3000: p95MsAt[2] }),
  };
}

/** Like labRun() in define.js, for K8S_SCENARIOS: config, length, timeline, 實測 and known gaps come with the id. */
export function k8sRun(scenarioId, { measured, ...extra }) {
  const scenario = K8S_SCENARIOS[scenarioId];
  if (!scenario) throw new Error(`unknown scenario: ${scenarioId}`);
  return {
    scenarioId,
    config: scenario.config,
    seconds: scenario.seconds,
    timeline: scenario.timeline ?? [],
    measured: { ...measuredFor(scenario.measured), ...measured },
    gaps: k8sGapsFor(scenarioId).map((gap) => gap.text),
    ...extra,
  };
}

/** A scenario's config with changes on top. */
export const variant = (scenarioId, patch) => mergePartials(K8S_SCENARIOS[scenarioId].config, patch);

/** Every knob of a scenario, with optional changes on top, for taking it to the sandbox. */
export const fullConfig = (scenarioId, patch = {}) => normalizeConfig(variant(scenarioId, patch), [...KNOBS, ...K8S_KNOBS]);
