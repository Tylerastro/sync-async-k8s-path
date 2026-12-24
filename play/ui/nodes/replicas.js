/** What the canvas, the palette and the inspector do to the number of Pods. DOM-free. */

/** Change the number of Pods by one. With an HPA the number is not ours to choose. */
export function changeReplicas(session, step) {
  const { config } = session.state;
  if (config.hpa.enabled) {
    session.notify('HPA 開著，Pod 數由它決定。要自己控制，先把 HPA 關掉。', 'ask');
    return false;
  }
  return session.set('k8s.replicas', config.k8s.replicas + step);
}

/**
 * Take out this very Pod: delete it first, then lower replicas so that the Deployment does not replace it. Both reach the
 * engine before it takes its next step.
 */
export function removePod(session, name) {
  const { config, phase } = session.state;
  if (config.hpa.enabled || config.k8s.replicas === 0) {
    changeReplicas(session, 0);
    return;
  }
  if (phase === 'running' || phase === 'paused') session.trigger({ type: 'deletePod', podId: name });
  changeReplicas(session, -1);
}
