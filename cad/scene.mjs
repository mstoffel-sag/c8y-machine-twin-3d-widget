#!/usr/bin/env node
// Builds a GLB from a scene: a schematic 3D model made of boxes and cylinders, for machines without
// CAD data (schema: cad/scene.schema.json). One GLB node per scene node, named as in the scene, so
// a rig can move them by name prefix.
//
// Usage:
//   node cad/scene.mjs validate <scene.json>                    check against the schema
//   node cad/scene.mjs build <scene.json> [-o <model.glb>]      validate, then write the GLB
//                                                                (default: next to the scene)
//
// No dependencies: Node 18 or newer. For real CAD data use tools/step2glb.py (STEP) or
// tools/urdf2rig.py (URDF) instead.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSchema } from '../lib/schema-check.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEMA = JSON.parse(readFileSync(join(HERE, 'scene.schema.json'), 'utf8'));

// ---------------------------------------------------------------- validation

export function validateScene(scene) {
  const errors = checkSchema(scene, SCHEMA);
  if (errors.length) return { errors, warnings: [] };
  const warnings = [];
  const seen = new Set();
  scene.nodes.forEach((n, i) => {
    if (seen.has(n.name)) errors.push(`nodes[${i}]: duplicate name "${n.name}"`);
    seen.add(n.name);
    n.shapes.forEach((s, j) => {
      const at = `nodes[${i}] "${n.name}".shapes[${j}]`;
      if (s.box) {
        const [x0, x1, y0, y1, z0, z1] = s.box;
        if (!(x1 > x0 && y1 > y0 && z1 > z0)) errors.push(`${at}: box needs x1 > x0, y1 > y0 and z1 > z0`);
      }
      if (s.cylinder && s.cylinder.from === s.cylinder.to) errors.push(`${at}: cylinder has zero length`);
    });
  });
  const tris = scene.nodes.reduce((a, n) => a + n.shapes.reduce((b, s) => b + (s.box ? 12 : 4 * (s.cylinder.segments ?? 24)), 0), 0);
  if (tris > 500_000) warnings.push(`${tris} triangles; large models load slowly on dashboards`);
  return { errors, warnings, triangles: tris };
}

// ---------------------------------------------------------------- geometry

const RAD = Math.PI / 180;

/** Rotation matrix for degrees about x, then y, then z. */
function rotation([rx, ry, rz] = [0, 0, 0]) {
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(rx * RAD), Math.sin(rx * RAD), Math.cos(ry * RAD), Math.sin(ry * RAD), Math.cos(rz * RAD), Math.sin(rz * RAD)];
  const X = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
  const Y = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
  const Z = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  const mul = (a, b) => a.map((r, i) => [0, 1, 2].map(j => r[0] * b[0][j] + r[1] * b[1][j] + r[2] * b[2][j]));
  return mul(Z, mul(Y, X));
}

class Mesh {
  pos = [];
  nrm = [];
  idx = [];
  constructor(R, t) {
    this.R = R;
    this.t = t;
  }
  xf(p) {
    const R = this.R;
    return [0, 1, 2].map(i => R[i][0] * p[0] + R[i][1] * p[1] + R[i][2] * p[2] + this.t[i]);
  }
  rot(n) {
    const R = this.R;
    return [0, 1, 2].map(i => R[i][0] * n[0] + R[i][1] * n[1] + R[i][2] * n[2]);
  }
  face(pts, n) {
    const base = this.pos.length / 3;
    const nn = this.rot(n);
    for (const p of pts) {
      this.pos.push(...this.xf(p));
      this.nrm.push(...nn);
    }
    if (pts.length === 4) this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else this.idx.push(base, base + 1, base + 2);
  }
}

function addBox(m, [x0, x1, y0, y1, z0, z1]) {
  const P = (x, y, z) => [x, y, z];
  m.face([P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), P(x1, y0, z0)], [0, 0, -1]);
  m.face([P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1)], [0, 0, 1]);
  m.face([P(x0, y0, z0), P(x1, y0, z0), P(x1, y0, z1), P(x0, y0, z1)], [0, -1, 0]);
  m.face([P(x0, y1, z0), P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0)], [0, 1, 0]);
  m.face([P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0)], [-1, 0, 0]);
  m.face([P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(x1, y0, z1)], [1, 0, 0]);
}

function addCylinder(m, { axis, center: [c0, c1], radius: r, from: a0, to: a1, segments = 24 }) {
  // u, v radial and w along the axis, mapped to x, y, z
  const map = (u, v, w) => (axis === 'z' ? [u, v, w] : axis === 'y' ? [u, w, v] : [w, u, v]);
  const P = (u, v, w) => {
    const [x, y, z] = map(u, v, w);
    return axis === 'z' ? [c0 + x, c1 + y, z] : axis === 'y' ? [c0 + x, y, c1 + z] : [x, c0 + y, c1 + z];
  };
  for (let i = 0; i < segments; i++) {
    const t0 = (2 * Math.PI * i) / segments;
    const t1 = (2 * Math.PI * (i + 1)) / segments;
    const [u0, v0, u1, v1] = [r * Math.cos(t0), r * Math.sin(t0), r * Math.cos(t1), r * Math.sin(t1)];
    const tm = (t0 + t1) / 2;
    m.face([P(u0, v0, a0), P(u1, v1, a0), P(u1, v1, a1), P(u0, v0, a1)], map(Math.cos(tm), Math.sin(tm), 0));
    m.face([P(0, 0, a1), P(u0, v0, a1), P(u1, v1, a1)], map(0, 0, 1));
    m.face([P(0, 0, a0), P(u1, v1, a0), P(u0, v0, a0)], map(0, 0, -1));
  }
}

/** Builds the meshes of all nodes: [{ name, color: [r,g,b,a], pos, nrm, idx }]. */
export function buildScene(scene) {
  return scene.nodes.map(n => {
    const all = { pos: [], nrm: [], idx: [] };
    for (const s of n.shapes) {
      const m = new Mesh(rotation(s.rotate), s.at ?? [0, 0, 0]);
      if (s.box) addBox(m, s.box);
      else addCylinder(m, s.cylinder);
      const base = all.pos.length / 3;
      all.pos.push(...m.pos);
      all.nrm.push(...m.nrm);
      all.idx.push(...m.idx.map(i => i + base));
    }
    const hex = n.color.slice(1);
    const rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
    return { name: n.name, color: [...rgb, n.opacity ?? 1], ...all };
  });
}

// ---------------------------------------------------------------- GLB writer

export function writeGlb(nodes, extras) {
  const views = [];
  const accessors = [];
  const chunks = [];
  let offset = 0;
  const view = (buf, target) => {
    const pad = (4 - (buf.byteLength % 4)) % 4;
    chunks.push(Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength), Buffer.alloc(pad));
    views.push({ buffer: 0, byteOffset: offset, byteLength: buf.byteLength, target });
    offset += buf.byteLength + pad;
    return views.length - 1;
  };
  const meshes = [];
  const materials = [];
  nodes.forEach((n, i) => {
    const count = n.pos.length / 3;
    const min = [0, 1, 2].map(a => Math.min(...n.pos.filter((_, j) => j % 3 === a)));
    const max = [0, 1, 2].map(a => Math.max(...n.pos.filter((_, j) => j % 3 === a)));
    const posAcc = accessors.push({ bufferView: view(new Float32Array(n.pos), 34962), componentType: 5126, count, type: 'VEC3', min, max }) - 1;
    const nrmAcc = accessors.push({ bufferView: view(new Float32Array(n.nrm), 34962), componentType: 5126, count, type: 'VEC3' }) - 1;
    const small = count < 65536;
    const idx = small ? new Uint16Array(n.idx) : new Uint32Array(n.idx);
    const idxAcc = accessors.push({ bufferView: view(idx, 34963), componentType: small ? 5123 : 5125, count: n.idx.length, type: 'SCALAR' }) - 1;
    const mat = { name: n.name, pbrMetallicRoughness: { baseColorFactor: n.color, metallicFactor: 0.1, roughnessFactor: 0.5 } };
    if (n.color[3] < 1) Object.assign(mat, { alphaMode: 'BLEND', doubleSided: true });
    materials.push(mat);
    meshes.push({ name: n.name, primitives: [{ attributes: { POSITION: posAcc, NORMAL: nrmAcc }, indices: idxAcc, material: i }] });
  });
  const gltf = {
    asset: { version: '2.0', generator: 'c8y machine twin cad/scene.mjs' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes: nodes.map((n, i) => ({ name: n.name, mesh: i })),
    meshes,
    materials,
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: offset }],
    extras,
  };
  let json = Buffer.from(JSON.stringify(gltf));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const bin = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  const chunk = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([header, chunk(json.length, 0x4e4f534a), json, chunk(bin.length, 0x004e4942), bin]);
}

// ---------------------------------------------------------------- CLI

function report(file, { errors, warnings }) {
  for (const e of errors) console.log(`${file}: error: ${e}`);
  for (const w of warnings) console.log(`${file}: warning: ${w}`);
  return errors.length === 0;
}

async function main() {
  const [cmd, file, ...rest] = process.argv.slice(2);
  if ((cmd !== 'validate' && cmd !== 'build') || !file) {
    console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 13).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
    process.exit(cmd ? 1 : 0);
  }
  const scene = JSON.parse(readFileSync(file, 'utf8'));
  const result = validateScene(scene);
  if (!report(file, result)) process.exit(1);
  if (cmd === 'validate') {
    console.log(`${file}: valid, ${scene.nodes.length} nodes, ${result.triangles} triangles`);
    return;
  }
  const oi = rest.indexOf('-o');
  const out = oi >= 0 ? rest[oi + 1] : file.replace(/(\.scene)?\.json$/, '.glb');
  const glb = writeGlb(buildScene(scene), { source: `cad/scene.mjs from ${file.split('/').pop()}`, name: scene.name, description: scene.description });
  writeFileSync(out, glb);
  console.log(`${out}: ${scene.nodes.length} nodes, ${result.triangles} triangles, ${(glb.length / 1e6).toFixed(2)} MB`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(e => {
    console.error(e.message);
    process.exit(1);
  });
}
