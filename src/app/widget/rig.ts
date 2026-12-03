import { validateRig } from '../../../cad/rig-validator.mjs';
import RIG_SCHEMA from '../../../cad/rig.schema.json';
import { Box3, Color, Group, Material, Mesh, MeshStandardMaterial, Object3D, Vector3 } from 'three';
import type { RuntimeRig } from './runtime-rig';

/**
 * Describes how the parts of a CAD model move. All coordinates are in model units, in the
 * model's frame with every joint at 0. By default joints form a serial chain (joint i+1 rides on
 * joint i); `parent` builds a tree instead, e.g. for the independent stations of a machine.
 */
export interface RigDefinition {
  name?: string;
  /** Meters per model unit, e.g. 0.001 for a model in mm. Default 0.001. */
  unit?: number;
  /** Which model axis points up. Default 'z' (CAD convention); glTF files are usually 'y'. */
  up?: 'y' | 'z';
  /** Node-name prefixes of the parts that never move. Unlisted parts also stay fixed. */
  base?: string[];
  joints: RigJoint[];
  /** Tool center point at zero pose, in model units; drawn as the path trail. */
  tcp?: [number, number, number];
  /**
   * Part colors: name fragment -> CSS color ("#rrggbb", "rgb(…)", "steelblue"). A key matches every
   * part whose node name contains it (case-insensitive); the longest matching key wins.
   * Parts without a match keep the color stored in the model file.
   */
  colors?: Record<string, string>;
  /**
   * Name fragments of bare-metal parts (aluminium profiles, machined plates, stainless steel):
   * rendered with a metallic finish. Matched like "colors".
   */
  metal?: string[];
}

export interface RigJoint {
  name: string;
  /**
   * 'rotary' (default): the value is an angle in degrees about `axis` through `pivot`.
   * 'linear': the value is a distance along `axis` (for axes, slides, gantries).
   */
  type?: 'rotary' | 'linear';
  /** Rotation axis, or travel direction for linear joints. */
  axis: [number, number, number];
  /** A point on the rotation axis (for linear joints: any point on the moving part). */
  pivot: [number, number, number];
  /** Node-name prefixes of the parts this joint moves directly (later joints' parts move too). */
  parts: string[];
  /** Multiplies the measured value, e.g. -1 when the machine counts the other way. Default 1. */
  sign?: number;
  /** Added after the sign, in measured units (degrees for rotary joints without scale). Default 0. */
  offset?: number;
  /**
   * Converts the value after sign, offset and limits. Linear joints: model units per measured
   * unit (e.g. 1 for mm values on a mm model). Rotary joints: degrees per measured unit
   * (57.29578 for radians). Default 1.
   */
  scale?: number;
  /** Optional limits for the resulting value (after sign and offset). */
  min?: number;
  max?: number;
  /**
   * What this joint rides on: "base" (fixed) or the name of an earlier joint.
   * Default: the previous joint (serial chain), or the base for the first joint.
   */
  parent?: string;
  /**
   * For repeating motion (chains, conveyors, rotors with identical arms): the value after which
   * the parts look the same again, e.g. the chain pitch or 120 for three arms. The value is
   * shown modulo the period in (0, period], and easing always moves forward across the wrap.
   */
  period?: number;
  /** A change larger than this is applied at once instead of eased (e.g. a part handed over). */
  snap?: number;
}

export { RIG_TYPE } from '../../../cad/rig-validator.mjs';

/**
 * Parses and checks a rig JSON string with the shared validator (cad/rig-validator.mjs, schema
 * cad/rig.schema.json), plus color names three.js knows. Returns the rig or readable problems.
 */
export function parseRig(
  text: string | undefined,
  lenient = false,
): { rig?: RigDefinition; errors: string[]; warnings: string[] } {
  if (!text?.trim()) return { errors: ['The rig JSON is empty.'], warnings: [] };
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch (e: any) {
    return { errors: [`Not valid JSON: ${e?.message ?? e}`], warnings: [] };
  }
  let { errors, warnings } = validateRig(raw, RIG_SCHEMA);
  if (lenient) {
    // a saved dashboard keeps working with properties a newer or older schema doesn't know
    warnings = [...warnings, ...errors.filter(e => e.includes('unknown property'))];
    errors = errors.filter(e => !e.includes('unknown property'));
    if (!errors.length && warnings.length && !raw.joints) errors.push('"joints" is missing.');
  }
  for (const [k, v] of Object.entries((raw?.colors ?? {}) as Record<string, unknown>)) {
    if (typeof v === 'string' && /^[a-z]+$/i.test(v) && !(v.toLowerCase() in (Color as any).NAMES))
      errors.push(`colors["${k}"]: "${v}" is not a CSS color name (use e.g. "#a0a8b0").`);
  }
  return errors.length ? { errors, warnings } : { rig: raw as RigDefinition, errors: [], warnings };
}

const sanitize = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '_');

/**
 * Turns a loaded glTF scene plus a rig into a RuntimeRig the viewer can drive.
 * Every mesh keeps its model-frame placement at zero pose; joint groups are nested so that
 * rotating joint i carries all later joints and parts with it.
 */
export function buildCadRig(scene: Object3D, rig: RigDefinition): { rig: RuntimeRig; unmatched: string[] } {
  const unit = rig.unit ?? 0.001;
  // Upright, metric root. Models with Z up are turned so Z becomes three.js' Y.
  const root = new Group();
  root.scale.setScalar(unit);
  if ((rig.up ?? 'z') === 'z') root.rotation.x = -Math.PI / 2;

  // All top-level parts in model frame (bake any node transforms of the file).
  scene.updateMatrixWorld(true);
  const parts: Object3D[] = [];
  scene.traverse(o => {
    const m = o as Mesh;
    if (m.isMesh) {
      // files from step2glb --no-normals leave normals to the viewer
      if (!m.geometry.getAttribute('normal')) m.geometry.computeVertexNormals();
      parts.push(o);
    }
  });
  const ownerOf = (o: Object3D): string => {
    // match on the mesh, then its ancestors (GLB nodes often wrap meshes)
    let cur: Object3D | null = o;
    const names: string[] = [];
    while (cur && cur !== scene) {
      names.push(cur.userData?.['name'] ?? cur.name, cur.name);
      cur = cur.parent;
    }
    return names.filter(Boolean).join('|');
  };
  const matches = (o: Object3D, prefixes: string[] | undefined) => {
    const n = ownerOf(o);
    return (prefixes ?? []).some(p => n.split('|').some(x => x.startsWith(p) || sanitize(x).startsWith(sanitize(p))));
  };

  // part colors: longest matching name fragment wins
  const colorKeys = Object.keys(rig.colors ?? {}).sort((a, b) => b.length - a.length);
  const colorFor = (o: Object3D): string | undefined => {
    const n = ownerOf(o).toLowerCase();
    const sn = sanitize(n);
    const key = colorKeys.find(k => n.includes(k.toLowerCase()) || sn.includes(sanitize(k.toLowerCase())));
    return key ? rig.colors![key] : undefined;
  };

  const metalKeys = rig.metal ?? [];
  const isMetal = (o: Object3D): boolean => {
    const n = ownerOf(o).toLowerCase();
    const sn = sanitize(n);
    return metalKeys.some(k => n.includes(k.toLowerCase()) || sn.includes(sanitize(k.toLowerCase())));
  };

  const attach = (part: Object3D, parent: Object3D, pivot: Vector3) => {
    const clone = part.clone(false) as Mesh;
    clone.matrixAutoUpdate = true;
    part.matrixWorld.decompose(clone.position, clone.quaternion, clone.scale);
    clone.position.sub(pivot);
    clone.castShadow = clone.receiveShadow = true;
    // own material per part, so colors and highlighting don't leak between parts
    const src = (Array.isArray(clone.material) ? clone.material[0] : clone.material) as Material;
    const mat = (src as MeshStandardMaterial).isMeshStandardMaterial
      ? (src.clone() as MeshStandardMaterial)
      : new MeshStandardMaterial({ color: (src as any)?.color ?? 0xdddddd });
    const custom = colorFor(part);
    if (custom) mat.color.set(custom);
    mat.roughness = Math.min(mat.roughness ?? 0.5, 0.6);
    if (isMetal(part)) {
      mat.metalness = 0.6;
      mat.roughness = 0.35;
    }
    clone.material = mat;
    // see-through parts (hoods, guards) neither cast shadows nor hide what is behind them
    if (mat.transparent) {
      clone.castShadow = false;
      mat.depthWrite = false;
    }
    clone.userData['baseColor'] = mat.color.getHex();
    clone.userData['moving'] = parent !== root;
    parent.add(clone);
  };

  const used = new Set<Object3D>();
  const origin = new Vector3();
  for (const p of parts) {
    if (matches(p, rig.base)) {
      attach(p, root, origin);
      used.add(p);
    }
  }

  const joints: Object3D[] = [];
  const axes: Vector3[] = [];
  const pivots: Vector3[] = [];
  let parent: Object3D = root;
  let parentPivot = origin;
  const unmatched: string[] = [];
  rig.joints.forEach((j, i) => {
    if (j.parent !== undefined) {
      const p = j.parent === 'base' ? -1 : rig.joints.slice(0, i).findIndex(x => x.name === j.parent);
      parent = p < 0 ? root : joints[p];
      parentPivot = p < 0 ? origin : pivots[p];
    }
    const pivot = new Vector3(...j.pivot);
    const g = new Group();
    g.name = j.name;
    g.position.copy(pivot).sub(parentPivot);
    parent.add(g);
    let hit = 0;
    for (const p of parts) {
      if (!used.has(p) && matches(p, j.parts)) {
        attach(p, g, pivot);
        used.add(p);
        hit++;
      }
    }
    if (!hit) unmatched.push(j.name);
    joints.push(g);
    pivots.push(pivot);
    axes.push(new Vector3(...j.axis).normalize());
    parent = g;
    parentPivot = pivot;
  });
  // parts no rule mentions stay with the base
  for (const p of parts) if (!used.has(p)) attach(p, root, origin);

  // without a tcp in the rig, trace the last joint's pivot
  const tcp = new Group();
  if (rig.tcp) tcp.position.copy(new Vector3(...rig.tcp).sub(parentPivot));
  parent.add(tcp);

  // stand the model on the floor (y = 0) and center it, whatever its CAD origin
  root.updateMatrixWorld(true);
  const box = new Box3().setFromObject(root);
  if (!box.isEmpty()) root.position.set(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2);

  return {
    rig: {
      root,
      joints,
      axes,
      signs: rig.joints.map(j => j.sign ?? 1),
      offsets: rig.joints.map(j => j.offset ?? 0),
      kinds: rig.joints.map(j => j.type ?? 'rotary'),
      scales: rig.joints.map(j => j.scale ?? 1),
      limits: rig.joints.map(j => [j.min ?? -Infinity, j.max ?? Infinity] as [number, number]),
      periods: rig.joints.map(j => j.period ?? 0),
      snaps: rig.joints.map(j => j.snap ?? 0),
      basePositions: joints.map(g => g.position.clone()),
      tcp,
      dispose() {
        root.traverse(o => {
          const m = o as Mesh;
          if (m.isMesh) {
            m.geometry?.dispose();
            (Array.isArray(m.material) ? m.material : [m.material]).forEach(x => x?.dispose());
          }
        });
      },
    },
    unmatched,
  };
}
