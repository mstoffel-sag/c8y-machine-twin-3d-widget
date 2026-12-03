// Validator for simulation programs, shared by sim/program.mjs (Node) and the widget's settings
// (browser). Pure JavaScript, no dependencies, no I/O: pass the schema in.

import { checkSchema } from '../lib/schema-check.mjs';

/** Inventory type (and fragment) of a stored program. */
export const PROGRAM_TYPE = 'c8y_SimulationProgram';

/** Above this many measurements per second (all groups) a program is refused; above WARN_RATE it warns. */
export const MAX_RATE = 10;
export const WARN_RATE = 5;

// ---------------------------------------------------------------- rules the schema can't express

function rules(p) {
  const errors = [];
  const warnings = [];
  const episodes = new Set();
  (p.episodes ?? []).forEach((e, i) => {
    if (episodes.has(e.name)) errors.push(`episodes[${i}]: duplicate name "${e.name}"`);
    episodes.add(e.name);
    for (const k of ['first', 'every', 'duration']) {
      const r = e[k];
      if (r?.length === 2 && r[0] > r[1]) errors.push(`episodes[${i}].${k}: min ${r[0]} is above max ${r[1]}`);
    }
    if (Math.max(...e.every) <= 0) errors.push(`episodes[${i}].every: must allow a pause > 0 s`);
  });
  const known = (where, values) => {
    for (const name of Object.keys(values ?? {}))
      if (!episodes.has(name)) errors.push(`${where}: "${name}" is not a defined episode`);
  };
  known('quality.during', p.quality?.during);

  let rate = 0;
  const groupKeys = new Set();
  (p.groups ?? []).forEach((g, gi) => {
    const at = `groups[${gi}]`;
    rate += 1 / g.every;
    const gk = `${g.type}/${g.fragment}`;
    if (groupKeys.has(gk)) errors.push(`${at}: another group already sends type "${g.type}" with fragment "${g.fragment}"`);
    groupKeys.add(gk);
    const names = new Set();
    (g.series ?? []).forEach((s, si) => {
      const sat = `${at}.series[${si}] "${s.name}"`;
      if (names.has(s.name)) errors.push(`${sat}: duplicate series name in this group`);
      names.add(s.name);
      if (s.keyframes) keyframeRules(s.keyframes, p.cycle, !!s.wraps, sat, errors, warnings);
      if (s.segments) segmentRules(s, g.every / p.cycle, sat, errors, warnings);
      if (s.noise) known(`${sat}.noise.during`, s.noise.during);
      if (s.metric && !p.quality) errors.push(`${sat}: metric "${s.metric}" needs a "quality" section`);
    });
  });
  if (rate > MAX_RATE) errors.push(`groups: ${rate.toFixed(1)} measurements/s in total; the limit is ${MAX_RATE}/s (raise "every")`);
  else if (rate > WARN_RATE) warnings.push(`groups: ${rate.toFixed(1)} measurements/s in total, ${Math.round(rate * 3600)} per hour when stored`);
  return { errors, warnings };
}

function keyframeRules(k, cycle, wraps, at, errors, warnings) {
  if (k.t.length !== k.v.length) errors.push(`${at}.keyframes: t has ${k.t.length} entries, v has ${k.v.length}`);
  if (k.ease && k.ease.length !== k.t.length) errors.push(`${at}.keyframes: ease has ${k.ease.length} entries, t has ${k.t.length}`);
  for (let i = 1; i < k.t.length; i++)
    if (k.t[i] < k.t[i - 1]) errors.push(`${at}.keyframes.t[${i}]: ${k.t[i]} is before ${k.t[i - 1]}; times must ascend`);
  if (k.t.some(t => t > cycle)) errors.push(`${at}.keyframes.t: times must be within the cycle (0..${cycle})`);
  if (k.t.length > 1 && k.t[0] !== 0) warnings.push(`${at}.keyframes: first frame at ${k.t[0]} s; the value holds v[0] before it`);
  if (k.t.length > 1 && k.t.at(-1) !== cycle) warnings.push(`${at}.keyframes: last frame at ${k.t.at(-1)} s, cycle is ${cycle} s; the value holds until the cycle ends`);
  if (k.v.length > 1 && k.v[0] !== k.v.at(-1) && !k.step && !wraps)
    warnings.push(`${at}: jumps from ${k.v.at(-1)} to ${k.v[0]} when the cycle restarts; fine only for a rig joint with "period": ${Math.abs(k.v.at(-1) - k.v[0])} (then set "wraps": "period")`);
}

function segmentRules(s, phasePerSend, at, errors, warnings) {
  let end = -1;
  s.segments.forEach((g, i) => {
    if (!(g[1] > g[0])) errors.push(`${at}.segments[${i}]: p1 (${g[1]}) must be after p0 (${g[0]})`);
    if (g[0] < end) errors.push(`${at}.segments[${i}]: starts at ${g[0]}, before the previous move ends (${end}); sort them and don't overlap`);
    end = Math.max(end, g[1]);
  });
  // value at the very end of a cycle vs. just after the restart
  const first = s.segments[0];
  const start = first && first[0] === 0 ? first[2] : (s.initial ?? 0);
  const last = s.segments.at(-1);
  const finish = last ? last[3] : (s.initial ?? 0);
  if (s.wraps && start !== finish) {
    const jump = Math.abs(finish - start);
    const ease = g => (g.length < 5 || (g[4] !== false && g[4] !== 0) ? 1.5 : 1); // smoothstep peaks at 1.5x
    const step = Math.max(...s.segments.map(g => (Math.abs(g[3] - g[2]) / (g[1] - g[0])) * ease(g))) * phasePerSend;
    if (s.wraps === 'period' && step >= jump / 2)
      // the widget eases a periodic joint the short way round, so a big step looks like moving backwards
      errors.push(`${at}: moves up to ${step.toFixed(1)} per send but repeats every ${jump}; it must stay below ${jump / 2}. Send more often ("every") or slow the move down`);
    if (s.wraps === 'handover') {
      if (step >= jump) errors.push(`${at}: moves up to ${step.toFixed(1)} per send, as much as the hand-over jump (${jump}); no rig "snap" can tell them apart`);
      else warnings.push(`${at}: hand-over; give the rig joint a "snap" between ${Math.ceil(step)} and ${jump}, e.g. ${Math.round((step + jump) / 2)}`);
    }
  }
  if (start !== finish && !s.wraps)
    warnings.push(`${at}: ends the cycle at ${finish} and restarts at ${start}; fine only for a rig joint with "period": ${Math.abs(finish - start)} (then set "wraps": "period") or a part that is handed over (rig "snap"; then "wraps": "handover")`);
}

/**
 * Checks a program against the schema (sim/simulation-program.schema.json) and the player's rules.
 * Returns readable errors (the program can't be used) and warnings (it works, but check it).
 */
export function validateProgram(program, schema) {
  const schemaErrors = checkSchema(program, schema);
  if (schemaErrors.length) return { errors: schemaErrors, warnings: [] };
  return rules(program);
}
