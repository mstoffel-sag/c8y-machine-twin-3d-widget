/** Types for cad/rig-validator.mjs (used by the widget). */
export declare const RIG_TYPE: 'c8y_RigDefinition';
/** Checks a rig against the schema and the rules a schema can't express. */
export declare function validateRig(rig: unknown, schema: object): { errors: string[]; warnings: string[] };
/** Checks a rig against the node names of its model. */
export declare function checkRigAgainstModel(
  rig: any,
  nodeNames: string[],
): { errors: string[]; warnings: string[]; info: string[] };
/** Names of all named nodes in a GLB file. Throws if it is no GLB. */
export declare function glbNodeNames(data: ArrayBuffer | Uint8Array): string[];
