/** Types for sim/program-validator.mjs (used by the widget). */
export declare const PROGRAM_TYPE: 'c8y_SimulationProgram';
export declare const MAX_RATE: number;
export declare const WARN_RATE: number;
/** Checks a simulation program against the schema and the player's rules. */
export declare function validateProgram(program: unknown, schema: object): { errors: string[]; warnings: string[] };
