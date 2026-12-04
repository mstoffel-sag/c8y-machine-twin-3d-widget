#!/usr/bin/env node
// Simulation programs for the generic RigSimulator EPL app: validate, and print as an inventory
// object for go-c8y-cli. Talking to the tenant is go-c8y-cli's job (see README).
//
// A program is a JSON document (schema: sim/simulation-program.schema.json) that describes one
// machine's simulated measurements. RigSimulator plays any valid program; a new machine needs a
// new program, never new code. Programs live in the tenant's inventory as managed objects of
// type "c8y_SimulationProgram" and are matched by their "key".
//
// Usage:
//   node sim/program.mjs validate <file.json>...   check against the schema and the player's rules
//   node sim/program.mjs body <file.json>          validate, then print the managed object to create:
//     node sim/program.mjs body <file.json> | c8y inventory create --template "input.value"
//
// Exits with 1 on errors; warnings don't fail. Messages go to stderr, the body to stdout.
// No dependencies: Node 18 or newer.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROGRAM_TYPE, validateProgram } from './program-validator.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = JSON.parse(readFileSync(join(HERE, 'simulation-program.schema.json'), 'utf8'));

function load(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: ${e.message}`);
  }
}

/** Prints errors and warnings (to stderr when the body goes to stdout); true when valid. */
function report(file, { errors, warnings }, log) {
  for (const e of errors) log(`${file}: error: ${e}`);
  for (const w of warnings) log(`${file}: warning: ${w}`);
  if (!errors.length) log(`${file}: valid${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})` : ''}`);
  return errors.length === 0;
}

function main() {
  const [cmd, ...files] = process.argv.slice(2);
  if (cmd === 'validate' && files.length) {
    const docs = files.map(f => [f, load(f)]);
    const ok = docs.map(([f, p]) => report(f, validateProgram(p, SCHEMA), console.log)).every(Boolean);
    const keys = docs.map(([, p]) => p.key);
    if (new Set(keys).size !== keys.length) throw new Error('two files use the same key');
    if (!ok) process.exit(1);
  } else if (cmd === 'body' && files.length === 1) {
    const program = load(files[0]);
    if (!report(files[0], validateProgram(program, SCHEMA), console.error)) process.exit(1);
    const { $schema, ...clean } = program; // the editor hint stays out of the inventory
    console.log(JSON.stringify({ name: clean.name, type: PROGRAM_TYPE, [PROGRAM_TYPE]: clean }));
  } else {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 17).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(cmd ? 1 : 0);
  }
}

try {
  main();
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
