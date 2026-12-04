#!/usr/bin/env node
// Rigs for the Machine Twin 3D widget: validate (optionally against the GLB), and print as an
// inventory object for go-c8y-cli. Talking to the tenant is go-c8y-cli's job (see README).
//
// A rig is a JSON document (schema: cad/rig.schema.json) that says which parts of a GLB model move
// about which axis. The tenant keeps a rig library (managed objects of type "c8y_RigDefinition",
// one per rig name) that the widget's settings pick from.
//
// Usage:
//   node cad/rig.mjs validate <rig.json>... [--model <model.glb>]   schema + rules; with a model also
//                                                                   checks that the parts exist in it
//   node cad/rig.mjs body <rig.json>                                validate, then print the managed object:
//     node cad/rig.mjs body <rig.json> | c8y inventory create --template "input.value"
//
// Exits with 1 on errors; warnings don't fail. Messages go to stderr, the body to stdout.
// No dependencies: Node 18 or newer.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RIG_TYPE, checkRigAgainstModel, glbNodeNames, validateRig } from './rig-validator.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = JSON.parse(readFileSync(join(HERE, 'rig.schema.json'), 'utf8'));

function load(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: ${e.message}`);
  }
}

function report(file, { errors, warnings, info = [] }, log) {
  for (const e of errors) log(`${file}: error: ${e}`);
  for (const w of warnings) log(`${file}: warning: ${w}`);
  for (const i of info) log(`${file}: ${i}`);
  if (!errors.length) log(`${file}: valid${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})` : ''}`);
  return errors.length === 0;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const mi = rest.indexOf('--model');
  const model = mi >= 0 ? rest[mi + 1] : undefined;
  const files = mi >= 0 ? rest.filter((_, i) => i !== mi && i !== mi + 1) : rest;

  if (cmd === 'validate' && files.length) {
    const nodes = model ? glbNodeNames(readFileSync(model)) : undefined;
    let ok = true;
    for (const f of files) {
      const rig = load(f);
      const r = validateRig(rig, SCHEMA);
      if (!r.errors.length && nodes) {
        const m = checkRigAgainstModel(rig, nodes);
        r.errors.push(...m.errors);
        r.warnings.push(...m.warnings);
        r.info = m.info;
      }
      ok = report(f, r, console.log) && ok;
    }
    if (!ok) process.exit(1);
  } else if (cmd === 'body' && files.length === 1) {
    const rig = load(files[0]);
    const r = validateRig(rig, SCHEMA);
    if (!rig.name) r.errors.push('a rig needs a "name" to be stored in the library');
    if (!report(files[0], r, console.error)) process.exit(1);
    const { $schema, ...clean } = rig; // the editor hint stays out of the inventory
    console.log(JSON.stringify({ name: clean.name, type: RIG_TYPE, [RIG_TYPE]: clean }));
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
