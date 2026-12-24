/** Runs every registered mission headless and asserts what its text claims. New missions are picked up automatically. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getPath, normalizeConfig } from '../sim/index.js';
import { Runner } from '../ui/runner.js';
import { knobsFor } from '../ui/topologies.js';
import { mergePartials } from '../sim/k8s/index.js';
import { differencePct, meetsGoal, METRICS } from './define.js';
import { GLOSSARY } from './glossary.js';
import { MISSIONS } from './index.js';

const repo = (path) => fileURLToPath(new URL(`../../${path}`, import.meta.url));

function resultOf(mission, run, config = run.config) {
  const runner = new Runner({ config, topology: mission.topology, seconds: run.seconds, timeline: run.timeline });
  runner.advance(Infinity, { auto: true });
  assert.equal(runner.status, 'done');
  return runner.result();
}
/** A lab number as the README may have written it: 1400 is there as 1,400 ms or as 1.4 s. */
const writtenIn = (text, n) => [String(n), n >= 1000 ? `${n / 1000} s` : null, n >= 1000 ? `${n / 1000} 秒` : null].filter(Boolean).some((form) => text.includes(form));

it('the glossary quotes the course', () => {
  const plain = (text) => text.replaceAll('**', '');
  for (const [term, { text, source }] of Object.entries(GLOSSARY)) assert.ok(plain(readFileSync(repo(source), 'utf8')).includes(text), term);
});

describe('missions', () => {
  it('ids are unique', () => {
    assert.equal(new Set(MISSIONS.map((m) => m.id)).size, MISSIONS.length);
  });

  for (const mission of MISSIONS) {
    describe(mission.lab, () => {
      const knobs = knobsFor(mission.topology);

      it('refers to knobs and files that exist', () => {
        const keys = new Set(knobs.map((knob) => knob.key));
        for (const key of [...mission.focus, ...mission.runs.flatMap((run) => run.learner)]) assert.ok(keys.has(key), key);
        for (const path of [mission.links.chapter, ...mission.links.labs]) assert.ok(existsSync(repo(path)), path);
      });

      if (mission.kind === 'diagnose') {
        const base = mission.runs.at(-2);
        const repair = mission.runs.at(-1);

        it('shows a dashboard of numbers the lab wrote down', () => {
          const text = readFileSync(repo(base.measured.source), 'utf8').replaceAll(',', '');
          for (const { key } of mission.signs) for (const n of [base.measured[key]].flat()) assert.ok(writtenIn(text, n), `${key} = ${n}`);
        });

        it('does not give the answer away in its title, and offers more knobs than the repair needs', () => {
          const answer = mission.options.find((option) => option.id === mission.answer).text.replaceAll('`', '');
          assert.ok(!mission.title.includes(answer) && !mission.brief.includes(answer));
          assert.ok(mission.focus.length >= repair.learner.length + 3);
          assert.ok(repair.learner.every((key) => mission.focus.includes(key)));
        });

        it('is not repaired as it is, nor by a decoy, but by the repair it keeps', () => {
          assert.ok(!meetsGoal(repair, resultOf(mission, base)), 'the system as it is reaches the goal');
          assert.ok(meetsGoal(repair, resultOf(mission, repair)), 'the repair does not reach the goal');
          assert.ok(repair.decoys.length >= 2);
          for (const { patch } of repair.decoys) {
            assert.ok(!meetsGoal(repair, resultOf(mission, repair, mergePartials(base.config, patch))), `${JSON.stringify(patch)} reaches the goal`);
            for (const [section, values] of Object.entries(patch)) for (const name of Object.keys(values)) assert.ok(mission.focus.includes(`${section}.${name}`), `${section}.${name} is not on offer`);
          }
        });
      }

      it('every round asks the learner to change something', () => {
        for (let i = 1; i < mission.runs.length; i++) {
          const before = normalizeConfig(mission.runs[i - 1].config, knobs);
          const after = normalizeConfig(mission.runs[i].config, knobs);
          const run = mission.runs[i];
          if (run.timeline.some((item) => item.learner)) continue;
          const changes = run.learner.filter((key) => JSON.stringify(getPath(before, key)) !== JSON.stringify(getPath(after, key)));
          assert.ok(changes.length > 0, `${mission.id}/${run.id}`);
        }
      });

      it('every compared 實測 number appears in its cited source', () => {
        for (const run of mission.runs) {
          if (!run.measured) continue;
          const text = readFileSync(repo(run.measured.source), 'utf8').replaceAll(',', '');
          for (const { key } of mission.compare) {
            // Sent minus succeeded: the README has the two numbers, lab-tables.test.js checks them.
            if ((key === 'failures' || key === 'probeFailures') && run.measured.sent) continue;
            const value = run.measured[key];
            for (const n of [value ?? []].flat()) assert.ok(writtenIn(text, n), `${mission.id}/${run.id}: ${key} = ${n}`);
          }
        }
      });

      it('the simulation supports every claim and comes to what the lab measured', () => {
        const results = {};
        for (const run of mission.runs) results[run.id] = resultOf(mission, run);
        for (const claim of mission.check(results)) assert.ok(claim.ok, `${mission.id}: ${claim.text}`);
        assert.equal(mission.outcome(results), mission.answer);

        for (const { key, runs } of mission.compare) {
          for (const run of mission.runs) {
            if (runs && !runs.includes(run.id)) continue;
            const off = differencePct(METRICS[key], METRICS[key].get(results[run.id]), run.measured?.[key]);
            const missed = off === null ? false : Math.abs(off) > METRICS[key].tolerance;
            if (missed) assert.ok(run.gaps.length > 0, `${mission.id}/${run.id}: ${key} is off by ${Math.round(off)}% and the page does not say why`);
          }
        }
      });
    });
  }
});
