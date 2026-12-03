import type { Group, Object3D, Vector3 } from 'three';

/** A model ready to move: joint groups, their axes and value conventions, built from a rig. */
export interface RuntimeRig {
  root: Group;
  /** Joint pivots in kinematic order; each rotates about its axis in its parent's frame. */
  joints: Object3D[];
  /** Unit rotation axis per joint, in the joint's local frame. */
  axes: Vector3[];
  /** Optional per-joint sign (default 1) and offset (default 0; degrees, or measured units for linear joints). */
  signs?: number[];
  offsets?: number[];
  /** Joint kind per joint (default 'rotary'). Linear joints translate along their axis. */
  kinds?: Array<'rotary' | 'linear'>;
  /** Linear joints: model units per measured unit (default 1). */
  scales?: number[];
  /** Optional [min, max] per joint, applied after sign and offset. */
  limits?: Array<[number, number]>;
  /** Optional per-joint period (0 = none): the value wraps into (0, period], easing moves forward. */
  periods?: number[];
  /** Optional per-joint snap threshold (0 = none): larger changes are applied without easing. */
  snaps?: number[];
  /** Joint positions at zero, needed to translate linear joints. */
  basePositions?: Vector3[];
  /** Tool center point, for the path trail. */
  tcp: Object3D;
  dispose(): void;
}
