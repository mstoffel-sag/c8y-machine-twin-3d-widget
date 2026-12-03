// Validator for rigs (schema: cad/rig.schema.json), shared by cad/rig.mjs (Node) and the widget
// (browser). Pure JavaScript, no dependencies, no I/O: pass the schema and model data in.

import { checkSchema } from '../lib/schema-check.mjs';

/** Inventory type (and fragment) of a rig in the tenant's rig library. */
export const RIG_TYPE = 'c8y_RigDefinition';

/**
 * Checks a rig against the schema and the rules a schema can't express.
 * Returns readable errors (the widget can't use it) and warnings (it works, but check it).
 */
export function validateRig(rig, schema) {
  const errors = checkSchema(rig, schema);
  if (errors.length) return { errors, warnings: [] };
  const warnings = [];
  const names = [];
  const owner = new Map(); // prefix -> first rule that names it
  for (const p of rig.base ?? []) owner.set(p, 'base');
  rig.joints.forEach((j, i) => {
    const at = `joints[${i}] "${j.name}"`;
    if (names.includes(j.name)) errors.push(`${at}: duplicate joint name`);
    if (j.parent !== undefined && j.parent !== 'base' && !names.includes(j.parent))
      errors.push(`${at}: parent "${j.parent}" must be "base" or the name of an earlier joint`);
    names.push(j.name);
    if (j.axis.every(n => n === 0)) errors.push(`${at}: axis must not be [0, 0, 0]`);
    if (j.scale === 0) errors.push(`${at}: scale 0 would freeze the joint`);
    if (j.min !== undefined && j.max !== undefined && j.min > j.max) errors.push(`${at}: min ${j.min} is above max ${j.max}`);
    if (j.period && j.snap) warnings.push(`${at}: has both period and snap; usually only one applies`);
    if (j.period && (j.min !== undefined || j.max !== undefined))
      warnings.push(`${at}: min/max on a periodic joint apply to the value in (0, period]`);
    for (const p of j.parts) {
      if (owner.has(p)) warnings.push(`${at}: part prefix "${p}" is already claimed by ${owner.get(p)}; it stays there`);
      else owner.set(p, `joint "${j.name}"`);
    }
  });
  return { errors, warnings };
}

const sanitize = s => s.replace(/[^A-Za-z0-9_-]+/g, '_');
const matches = (name, prefix) => name.startsWith(prefix) || sanitize(name).startsWith(sanitize(prefix));

/**
 * Checks a rig against the node names of its model (see glbNodeNames). Mirrors the widget: a node
 * goes to the first rule that matches it (base, then joints in order); unmatched nodes stay fixed.
 */
export function checkRigAgainstModel(rig, nodeNames) {
  const errors = [];
  const warnings = [];
  const info = [];
  const claimed = new Set();
  const claim = prefixes => {
    const mine = nodeNames.filter(n => !claimed.has(n) && prefixes.some(p => matches(n, p)));
    mine.forEach(n => claimed.add(n));
    return mine;
  };
  const unused = (prefixes, where) => {
    for (const p of prefixes) if (!nodeNames.some(n => matches(n, p))) warnings.push(`${where}: part prefix "${p}" matches no node in the model`);
  };
  if (rig.base?.length) {
    unused(rig.base, 'base');
    info.push(`base: ${claim(rig.base).length} nodes`);
  }
  let moving = 0;
  rig.joints.forEach((j, i) => {
    const at = `joints[${i}] "${j.name}"`;
    unused(j.parts, at);
    const mine = claim(j.parts);
    moving += mine.length;
    if (!mine.length) warnings.push(`${at}: moves no node of the model (only joints riding on it move)`);
    info.push(`${j.name}: ${mine.length} nodes`);
  });
  if (!moving) errors.push('no joint matches any node of the model, so nothing would move');
  info.push(`fixed: ${nodeNames.length - claimed.size} of ${nodeNames.length} nodes`);
  return { errors, warnings, info };
}

/** Names of all named nodes in a GLB file (ArrayBuffer or Uint8Array). Throws if it is no GLB. */
export function glbNodeNames(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error('not a GLB file (no glTF header)');
  if (view.getUint32(4, true) !== 2) throw new Error(`unsupported glTF version ${view.getUint32(4, true)}`);
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a) throw new Error('GLB has no JSON chunk');
  const gltf = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
  const names = new Set();
  for (const n of gltf.nodes ?? []) if (n.name) names.add(n.name);
  for (const m of gltf.meshes ?? []) if (m.name) names.add(m.name);
  return [...names];
}
