import { IIdentified } from '@c8y/client';
import type { KPIDetails } from '@c8y/ngx-components/datapoint-selector';

export interface MachineTwinConfig {
  /** Dashboard context device, set by Cockpit. Used as fallback source and selector context. */
  device?: IIdentified & { name?: string };
  /** Joint data points picked with the SDK data point selector. List order = joint order of the rig. */
  datapoints?: KPIDetails[];
  /** Per-joint zero offsets in degrees (comma-separated), added to the measured value. */
  jointOffsets?: string;
  /** Draw the tool center point path. */
  showPath?: boolean;
  /** Show the joint value table over the 3D view. Default true. */
  showValues?: boolean;
  /** Tint all moving parts in the tenant's brand color (CAD models). */
  highlightMoving?: boolean;
  /**
   * Whether the RigSimulator EPL app can simulate this widget's device (adds the Simulate button).
   * The simulation always targets the widget's own device, never another one:
   * - SIM_LIVE: transient measurements, shown live but never stored (for real machines).
   * - SIM_STORED: stored measurements (for demo devices that only ever get simulated data).
   * Older configs may hold a device id: the widget's own id counts as SIM_STORED, any other id as off.
   */
  simulationDeviceId?: string;
  /**
   * Camera view saved with the widget's "Save view" button (world coordinates in meters). Used
   * instead of the automatic framing while the widget shows the same model file.
   */
  view?: SavedView | null;
  /** Initial camera zoom in percent: 100 fits the whole model, 200 is twice as close. */
  zoom?: number;
  /** How long one start of the simulator runs before it stops itself, in minutes. */
  simulationMinutes?: number;
  /** Key of the simulation program the RigSimulator EPL app plays. */
  simulationProgram?: string;
  /** Inventory binary (tenant file) holding the GLB model. */
  modelBinaryId?: string;
  /** File name, for display only. */
  modelName?: string;
  /** Rig as JSON text (schema: cad/rig.schema.json). */
  rigJson?: string;
}

export interface SavedView {
  position: [number, number, number];
  target: [number, number, number];
  /** Model file the view was saved for; another model falls back to automatic framing. */
  model?: string;
}

export const DEFAULT_CONFIG = {
  jointOffsets: '',
  showPath: true,
  showValues: true,
  highlightMoving: false,
  simulationMinutes: 30,
  zoom: 100,
};

/** simulationDeviceId value: simulate on the widget's own device, transient (not stored). The value is kept from older versions. */
export const SIM_LIVE = 'robot';
/** simulationDeviceId value: simulate on the widget's own device, stored. */
export const SIM_STORED = 'stored';

/** The simulation mode of a config; device ids from older configs map to stored or off. */
export function simulationMode(value: string | undefined, ownDeviceId: string | undefined): 'off' | 'live' | 'stored' {
  if (!value) return 'off';
  if (value === SIM_LIVE) return 'live';
  if (value === SIM_STORED) return 'stored';
  return ownDeviceId && value === ownDeviceId ? 'stored' : 'off';
}
/** Fragment the RigSimulator EPL app puts on every simulated measurement. */
export const SIMULATED_FRAGMENT = 'c8y_Simulated';
/** Inventory type of simulation programs (schema: sim/simulation-program.schema.json). */
export const SIM_PROGRAM_TYPE = 'c8y_SimulationProgram';

/**
 * Event type that starts and stops the RigSimulator for a device; the latest one counts.
 * Its SIMULATOR_FRAGMENT holds a SimulatorControl.
 */
export const SIMULATOR_CONTROL_TYPE = 'c8y_SimulationControl';
/** Fragment of the control events (on the event, not on a managed object). */
export const SIMULATOR_FRAGMENT = 'c8y_SimulationControl';

export interface SimulatorControl {
  running: boolean;
  /** Epoch seconds after which the simulator stops by itself. */
  stopAt?: number;
  /** Cycle the simulator plays. */
  program?: string;
  startedBy?: string;
  stoppedBy?: string;
  /** Send the data as transient measurements (live only, not stored). */
  transient?: boolean;
}

/** Where one joint's angle comes from. */
export interface JointSource {
  device: string;
  fragment: string;
  series: string;
  label: string;
}

export function parseOffsets(value: string | undefined, count = 7): number[] {
  const list = (value?.trim() ? value : '').split(',').map(v => Number(v.trim()));
  return Array.from({ length: count }, (_, i) => (Number.isFinite(list[i]) ? list[i] : 0));
}

/**
 * Resolves the joint sources from the picked data points: their list position is the joint
 * number, and inactive or missing entries leave that joint unmapped (null).
 */
export function resolveJointSources(cfg: MachineTwinConfig | undefined, count: number): Array<JointSource | null> {
  const dps = cfg?.datapoints ?? [];
  return Array.from({ length: count }, (_, i) => {
    const dp = dps[i];
    const device = dp?.__target?.id ?? cfg?.device?.id;
    if (!dp || dp.__active === false || !device || !dp.fragment || !dp.series) return null;
    return { device: String(device), fragment: dp.fragment, series: dp.series, label: dp.label || dp.series };
  });
}
