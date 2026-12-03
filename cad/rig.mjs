#!/usr/bin/env node
// Rigs for the Machine Twin 3D widget: validate, upload, list, pull.
//
// A rig is a JSON document (schema: cad/rig.schema.json) that says which parts of a GLB model move
// about which axis. The tenant keeps a rig library (managed objects of type "c8y_RigDefinition",
// one per rig name) that the widget's settings pick from.
//
// Usage:
//   node cad/rig.mjs validate <rig.json> [--model <model.glb>]   schema + rules; with a model also
//                                                                 checks that the parts exist in it
//   node cad/rig.mjs upload <rig.json>...                        validate, then create or replace by name
//   node cad/rig.mjs list                                        rigs in the tenant's library
//   node cad/rig.mjs pull <name> [rig.json]                      download a rig
//
// validate exits with 1 on errors; warnings don't fail. upload/list/pull read the session from the
// env vars that `eval $(c8y sessions set)` exports. No dependencies: Node 18 or newer.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RIG_TYPE, checkRigAgainstModel, glbNodeNames, validateRig } from './rig-validator.mjs';
import { HOST, listByType, upsert } from '../lib/c8y.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = JSON.parse(readFileSync(join(HERE, 'rig.schema.json'), 'utf8'));

function load(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: ${e.message}`);
  }
}

function report(file, { errors, warnings, info = [] }) {
  for (const e of errors) console.log(`${file}: error: ${e}`);
  for (const w of warnings) console.log(`${file}: warning: ${w}`);
  for (const i of info) console.log(`${file}: ${i}`);
  if (!errors.length) console.log(`${file}: valid${warnings.length ? ` (${warnings.length} warning${warnings.length > 1 ? 's' : ''})` : ''}`);
  return errors.length === 0;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const mi = rest.indexOf('--model');
  const model = mi >= 0 ? rest[mi + 1] : undefined;
  const args = mi >= 0 ? rest.filter((_, i) => i !== mi && i !== mi + 1) : rest;

  if (cmd === 'validate' || cmd === 'upload') {
    if (!args.length) throw new Error(`usage: rig.mjs ${cmd} <rig.json>...${cmd === 'validate' ? ' [--model <model.glb>]' : ''}`);
    const nodes = model ? glbNodeNames(readFileSync(model)) : undefined;
    let ok = true;
    const docs = args.map(f => [f, load(f)]);
    for (const [f, rig] of docs) {
      const r = validateRig(rig, SCHEMA);
      if (!r.errors.length && nodes) {
        const m = checkRigAgainstModel(rig, nodes);
        r.errors.push(...m.errors);
        r.warnings.push(...m.warnings);
        r.info = m.info;
      }
      if (cmd === 'upload' && !rig.name) r.errors.push('a rig needs a "name" to be stored in the library');
      ok = report(f, r) && ok;
    }
    if (!ok) process.exit(1);
    if (cmd === 'validate') return;
    const existing = await listByType(RIG_TYPE);
    for (const [f, rig] of docs) {
      const { $schema, ...clean } = rig;
      const mo = existing.find(m => m.name === clean.name);
      const id = await upsert(RIG_TYPE, mo?.id, clean.name, clean);
      console.log(`${f}: ${mo ? 'replaced' : 'created'} "${clean.name}" (id ${id})`);
    }
  } else if (cmd === 'list') {
    for (const m of await listByType(RIG_TYPE)) {
      const r = m[RIG_TYPE];
      console.log(`id ${String(m.id).padEnd(10)} ${String(r.joints?.length ?? 0).padStart(2)} joints  ${m.name}`);
    }
  } else if (cmd === 'pull') {
    const [name, file] = args;
    if (!name) throw new Error('usage: rig.mjs pull <name> [rig.json]');
    const mo = (await listByType(RIG_TYPE)).find(m => m.name === name);
    if (!mo) throw new Error(`no rig named "${name}" on ${HOST}`);
    const out = file ?? join(HERE, `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.rig.json`);
    writeFileSync(out, JSON.stringify({ $schema: './rig.schema.json', ...mo[RIG_TYPE] }, null, 2) + '\n');
    console.log(`wrote ${out}`);
  } else {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 16).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(cmd ? 1 : 0);
  }
}

main().catch(e => {
  console.error(e.message);
  process.exit(1);
});
