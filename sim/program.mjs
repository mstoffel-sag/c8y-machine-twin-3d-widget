#!/usr/bin/env node
// Simulation programs for the generic RigSimulator EPL app: validate, upload, list, pull,
// start and stop.
//
// A program is a JSON document (schema: sim/simulation-program.schema.json) that describes one
// machine's simulated measurements. RigSimulator plays any valid program; a new machine needs a
// new program, never new code. Programs live in the tenant's inventory as managed objects of
// type "c8y_SimulationProgram" and are matched by their "key".
//
// Usage:
//   node sim/program.mjs validate <file.json>...     check against the schema and the player's rules
//   node sim/program.mjs upload <file.json>...       validate, then create or update on the tenant
//   node sim/program.mjs list                        programs on the tenant
//   node sim/program.mjs pull <key> [file.json]      download a program (default sim/programs/<key>.json)
//   node sim/program.mjs start <key> --device <id> [--minutes 30] [--live]
//                                                    start the program on a device (what the widget's
//                                                    Simulate button does); --live: transient, not stored
//   node sim/program.mjs stop --device <id>          stop the device's simulation
//
// validate exits with 1 on errors; warnings don't fail. upload/list/pull/start/stop read the session from the
// env vars that `eval $(c8y sessions set)` exports (C8Y_HOST plus C8Y_TOKEN or user/password).
// No dependencies: Node 18 or newer.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROGRAM_TYPE, validateProgram } from './program-validator.mjs';
import { HOST, c8y, listByType, upsert } from '../lib/c8y.mjs';

/** Control events RigSimulator listens to (type and fragment). */
const CONTROL = 'c8y_SimulationControl';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = JSON.parse(readFileSync(join(HERE, 'simulation-program.schema.json'), 'utf8'));
const TYPE = PROGRAM_TYPE;
const validate = p => validateProgram(p, SCHEMA);
async function tenantPrograms() {
  return (await listByType(TYPE)).filter(m => m[TYPE].key);
}

// ---------------------------------------------------------------- commands

function load(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: ${e.message}`);
  }
}

function report(file, { errors, warnings }) {
  for (const e of errors) console.log(`${file}: error: ${e}`);
  for (const w of warnings) console.log(`${file}: warning: ${w}`);
  if (!errors.length) console.log(`${file}: valid${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})` : ''}`);
  return errors.length === 0;
}

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'validate' || cmd === 'upload') {
    if (!args.length) throw new Error(`usage: program.mjs ${cmd} <file.json>...`);
    const docs = args.map(f => [f, load(f)]);
    const ok = docs.map(([f, p]) => report(f, validate(p))).every(Boolean);
    const keys = docs.map(([, p]) => p.key);
    if (new Set(keys).size !== keys.length) throw new Error('two files use the same key');
    if (!ok) process.exit(1);
    if (cmd === 'validate') return;
    const existing = await tenantPrograms();
    for (const [f, p] of docs) {
      const { $schema, ...program } = p;
      const mo = existing.find(m => m[TYPE].key === program.key);
      const id = await upsert(TYPE, mo?.id, program.name, program);
      console.log(`${f}: ${mo ? 'updated' : 'created'} "${program.key}" (id ${id})`);
    }
  } else if (cmd === 'start' || cmd === 'stop') {
    const opt = name => {
      const i = args.indexOf(`--${name}`);
      return i >= 0 ? args[i + 1] : undefined;
    };
    const device = opt('device');
    const key = cmd === 'start' ? args[0] : undefined;
    if (!device || (cmd === 'start' && (!key || key.startsWith('--'))))
      throw new Error(cmd === 'start' ? 'usage: program.mjs start <key> --device <id> [--minutes 30] [--live]' : 'usage: program.mjs stop --device <id>');
    if (key && !(await tenantPrograms()).some(m => m[TYPE].key === key)) throw new Error(`no program "${key}" on ${HOST}; upload it first`);
    const minutes = Math.min(480, Math.max(1, Number(opt('minutes') ?? 30)));
    const live = args.includes('--live');
    const control =
      cmd === 'start'
        ? { running: true, stopAt: Math.round(Date.now() / 1000 + minutes * 60), program: key, startedBy: 'program.mjs', ...(live ? { transient: true } : {}) }
        : { running: false, stoppedBy: 'program.mjs' };
    const text = cmd === 'start' ? `Simulation "${key}" started for ${minutes} min${live ? ' (live only)' : ''}` : 'Simulation stopped';
    await c8y('POST', '/event/events', { source: { id: device }, type: CONTROL, time: new Date().toISOString(), text, [CONTROL]: control });
    console.log(`${text} on device ${device}`);
  } else if (cmd === 'list') {
    for (const m of await tenantPrograms()) {
      const p = m[TYPE];
      const rate = (p.groups ?? []).reduce((a, g) => a + 1 / (g.every || 1), 0);
      console.log(`${p.key.padEnd(24)} id ${String(m.id).padEnd(10)} cycle ${p.cycle} s, ${p.groups?.length ?? 0} groups, ${rate.toFixed(1)} meas/s  ${m.name}`);
    }
  } else if (cmd === 'pull') {
    const [key, file = join(HERE, 'programs', `${key}.json`)] = args;
    if (!key) throw new Error('usage: program.mjs pull <key> [file.json]');
    const mo = (await tenantPrograms()).find(m => m[TYPE].key === key);
    if (!mo) throw new Error(`no program "${key}" on ${HOST}`);
    writeFileSync(file, JSON.stringify({ $schema: '../simulation-program.schema.json', ...mo[TYPE] }, null, 1) + '\n');
    console.log(`wrote ${file}`);
  } else {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 21).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(cmd ? 1 : 0);
  }
}

main().catch(e => {
  console.error(e.message);
  process.exit(1);
});
