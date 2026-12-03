import {
  AfterViewInit,
  Component,
  DestroyRef,
  ElementRef,
  NgZone,
  OnDestroy,
  computed,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { EventService, IMeasurement, InventoryService, MeasurementService } from '@c8y/client';
import { AppStateService, DashboardChildComponent, MeasurementRealtimeService } from '@c8y/ngx-components';
import { Subscription, merge } from 'rxjs';
import {
  ACESFilmicToneMapping,
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  GridHelper,
  HemisphereLight,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshStandardMaterial,
  PCFSoftShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  PlaneGeometry,
  Quaternion,
  Scene,
  ShadowMaterial,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { RuntimeRig } from './runtime-rig';
import {
  DEFAULT_CONFIG,
  JointSource,
  MachineTwinConfig,
  SavedView,
  simulationMode,
  SIMULATED_FRAGMENT,
  SIMULATOR_CONTROL_TYPE,
  SIMULATOR_FRAGMENT,
  SimulatorControl,
  parseOffsets,
  resolveJointSources,
} from './widget-config.model';

/** One joint's recorded angles, sorted by time. */
interface Track {
  t: number[];
  v: number[];
}

const DEG = Math.PI / 180;
const PATH_POINTS = 600;
/** Pose shown before any data arrives, in degrees (arm bent, so the model reads as a robot). */
const PLACEHOLDER_POSE = [0, 0, 0, 90, 0, 60, 0];
const PAGE_SIZE = 2000;
const MAX_POINTS_PER_QUERY = 20000;
/** How often the widget re-reads whether the simulator runs (someone else may start or stop it). */
const SIM_POLL_MS = 15_000;

/**
 * The 3D view with live and replay data, path, value table and simulation controls. The model
 * comes from createRig(), which MachineTwinWidgetComponent implements (GLB + rig).
 */
@Component({ template: '' })
export abstract class MotionViewComponent implements AfterViewInit, OnDestroy {
  readonly config = input<MachineTwinConfig>();

  protected readonly zone = inject(NgZone);
  protected readonly destroyRef = inject(DestroyRef);
  private readonly measurements = inject(MeasurementService);
  private readonly realtime = inject(MeasurementRealtimeService);
  private readonly events = inject(EventService);
  private readonly appState = inject(AppStateService);
  private readonly inventory = inject(InventoryService);
  /** The dashboard cell around the widget; knows the widget's id (absent outside dashboards). */
  private readonly dashboardChild = inject(DashboardChildComponent, { optional: true });
  private readonly host = viewChild.required<ElementRef<HTMLDivElement>>('canvasHost');

  readonly cfg = computed(() => ({ ...DEFAULT_CONFIG, ...(this.config() ?? {}) }));
  /** Number of joints of the current rig. */
  readonly jointCount = signal(0);
  /** Display names per joint. */
  readonly jointNames = signal<string[]>(['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7']);
  /** Unit suffix per joint for the readout ('°' for rotary, ' mm' for linear joints). */
  readonly jointUnits = signal<string[]>([]);
  /** Simulator state of the configured simulation device (null: none configured or unknown). */
  readonly simulation = signal<SimulatorControl | null>(null);
  readonly simBusy = signal(false);
  readonly simError = signal('');
  readonly simRunning = computed(() => !!this.simulation()?.running);
  /** The widget's own device: the dashboard's device, else the device of the first data point. */
  readonly ownDeviceId = computed(() => {
    const own = this.config()?.device?.id ?? resolveJointSources(this.config(), this.jointCount()).find(s => !!s)?.device;
    return own ? String(own) : undefined;
  });
  readonly simMode = computed(() => simulationMode(this.config()?.simulationDeviceId, this.ownDeviceId()));
  /** Live-only simulation: transient data, told apart from real data by its c8y_Simulated marker. */
  readonly simLiveOnly = computed(() => this.simMode() === 'live');
  /** Device that gets the simulator's start/stop events and data: always the widget's own device. */
  readonly simControlId = computed(() => (this.simMode() === 'off' ? undefined : this.ownDeviceId()));
  readonly sources = computed(() => resolveJointSources(this.config(), this.jointCount()), {
    equal: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  readonly hasSources = computed(() => this.sources().some(s => !!s));
  /** Tooltip per joint: which data point drives it. */
  readonly sourceTitles = computed(() =>
    this.sources().map((s, i) => {
      const name = this.jointNames()[i] ?? `J${i + 1}`;
      return s ? `${name}: ${s.label} (device ${s.device})` : `${name}: not mapped`;
    }),
  );

  // ---- UI state ----
  readonly mode = signal<'live' | 'replay'>('live');
  readonly status = signal<'idle' | 'loading' | 'waiting' | 'ok' | 'error'>('idle');
  readonly errorText = signal('');
  /** Set when the 3D model cannot be built (e.g. a CAD file fails to load). */
  readonly modelError = signal('');
  readonly modelLoading = signal(false);
  readonly lastTime = signal<number | null>(null);
  readonly readout = signal<number[]>([NaN, NaN, NaN, NaN, NaN, NaN, NaN]);

  // replay
  readonly rangeMinutes = signal(15);
  readonly playing = signal(false);
  readonly speed = signal(1);
  readonly cursor = signal(0); // ms offset from historyStart
  readonly historyStart = signal<number | null>(null);
  readonly historySpan = signal(0);
  readonly hasHistory = computed(() => this.historyStart() !== null && this.historySpan() > 0);
  readonly cursorTime = computed(() => {
    const start = this.historyStart();
    return start === null ? null : start + this.cursor();
  });
  private tracks: Track[] = [];

  // ---- three.js ----
  private renderer?: WebGLRenderer;
  private scene?: Scene;
  private camera?: PerspectiveCamera;
  private controls?: OrbitControls;
  private rig?: RuntimeRig;
  private rigKeyBuilt?: string;
  private rigToken = 0;
  private path?: Line;
  private pathCount = 0;
  private resizeObserver?: ResizeObserver;
  /** Set once the viewer turns or zooms the view; until then size changes re-frame the model. */
  private userMovedCamera = false;
  /** The view differs from the saved (or automatic) one, so it can be saved. */
  readonly viewChanged = signal(false);
  readonly viewSaving = signal(false);
  readonly viewMessage = signal('');
  /** A view saved in this session, used until the widget config reloads with it. */
  private savedLocally?: SavedView | null;
  private frame = 0;
  private lastFrameTs = 0;
  private lastReadoutTs = 0;

  /** Smoothed joint values currently shown, in measured units (offsets applied). */
  private shown = [...PLACEHOLDER_POSE];
  /** Latest raw joint values from data, in measured units (no offsets). */
  private raw = [...PLACEHOLDER_POSE];
  /** Joints that got a value from the current live source (see startLive). */
  private readonly fed = new Set<number>();
  private readonly tmpQ = new Quaternion();

  private liveSub?: Subscription;

  constructor() {
    // (Re)connect whenever the joint sources or the mode change.
    effect(() => {
      const sources = this.sources();
      const mode = this.mode();
      this.simRunning(); // on the robot's device, starting/stopping switches between real and simulated data
      untracked(() => {
        this.liveSub?.unsubscribe();
        if (!sources.some(s => !!s)) {
          this.status.set('idle');
          return;
        }
        if (mode === 'live') this.startLive(sources);
        else this.loadHistory();
      });
    });

    // Tint moving parts on request, without rebuilding the model.
    effect(() => {
      const on = !!this.cfg().highlightMoving;
      untracked(() => this.applyHighlight(on));
    });

    // Re-frame the camera when the zoom setting changes.
    effect(() => {
      this.cfg().zoom;
      untracked(() => this.frameCamera());
    });

    // Rebuild the arm when the model changes, and toggle path visibility.
    effect(() => {
      const key = this.rigKey();
      const showPath = this.cfg().showPath;
      untracked(() => {
        if (this.scene && key !== this.rigKeyBuilt) this.buildRig();
        if (this.path) this.path.visible = showPath;
      });
    });

    // Follow the simulator state of the configured simulation device.
    effect(onCleanup => {
      const id = this.simControlId();
      untracked(() => this.simulation.set(null));
      if (!id) return;
      untracked(() => this.readSimulation(id));
      const timer = setInterval(() => this.readSimulation(id), SIM_POLL_MS);
      onCleanup(() => clearInterval(timer));
    });

    this.destroyRef.onDestroy(() => this.liveSub?.unsubscribe());
  }

  // ======================= simulator =======================

  /** Reads the simulator state from the device's latest control event. */
  private async readSimulation(id: string): Promise<void> {
    try {
      const { data } = await this.events.list({ source: id, type: SIMULATOR_CONTROL_TYPE, pageSize: 1 } as any);
      if (id !== this.simControlId()) return;
      const ctl = (data[0] as any)?.[SIMULATOR_FRAGMENT] as SimulatorControl | undefined;
      // a stopAt in the past means the simulator already stopped (or will on its next tick)
      const running = !!ctl?.running && (ctl.stopAt ?? Infinity) > Date.now() / 1000;
      this.simulation.set({ ...(ctl ?? {}), running });
    } catch (e: any) {
      this.simError.set(`Simulation state of ${id}: ${e?.data?.message || e?.message || e}`);
    }
  }

  /**
   * Starts or stops the cycle simulator with a control event; it runs on the platform, so every
   * viewer sees it, and the events show who ran a simulation when.
   */
  async toggleSimulation(): Promise<void> {
    const id = this.simControlId();
    if (!id || this.simBusy()) return;
    const start = !this.simRunning();
    const minutes = Math.max(1, Number(this.cfg().simulationMinutes) || 30);
    const user = this.appState.currentUser.value?.userName;
    const program = this.cfg().simulationProgram;
    if (start && !program) {
      this.simError.set('Pick a simulation program in the widget settings first.');
      return;
    }
    const ctl: SimulatorControl = start
      ? {
          running: true,
          stopAt: Math.round(Date.now() / 1000 + minutes * 60),
          program,
          startedBy: user,
          ...(this.simLiveOnly() ? { transient: true } : {}),
        }
      : { running: false, program, stoppedBy: user };
    this.simBusy.set(true);
    this.simError.set('');
    try {
      await this.events.create({
        source: { id },
        type: SIMULATOR_CONTROL_TYPE,
        time: new Date().toISOString(),
        text: start
          ? `Cycle simulation started for ${minutes} min${user ? ` by ${user}` : ''}`
          : `Cycle simulation stopped${user ? ` by ${user}` : ''}`,
        [SIMULATOR_FRAGMENT]: ctl,
      } as any);
      this.simulation.set(ctl);
      if (start) this.setMode('live');
    } catch (e: any) {
      this.simError.set(`Could not ${start ? 'start' : 'stop'} the simulation: ${e?.data?.message || e?.message || e}`);
    } finally {
      this.simBusy.set(false);
    }
  }

  ngAfterViewInit(): void {
    this.zone.runOutsideAngular(() => this.initScene());
  }

  // ======================= rig hooks =======================

  /** Identifies the current model; the rig is rebuilt when it changes. Reads signals. */
  protected abstract rigKey(): string;

  /** Builds the 3D rig for the current config. May be async (e.g. loading a CAD file). */
  protected abstract createRig(): Promise<{ rig: RuntimeRig; names: string[] }>;

  ngOnDestroy(): void {
    cancelAnimationFrame(this.frame);
    this.resizeObserver?.disconnect();
    this.controls?.dispose();
    this.rig?.dispose();
    this.path?.geometry.dispose();
    (this.path?.material as LineBasicMaterial | undefined)?.dispose();
    this.scene?.environment?.dispose();
    this.renderer?.dispose();
    this.renderer?.domElement.remove();
  }

  // ======================= data =======================

  private valueOf(m: IMeasurement, src: JointSource): number | null {
    const v = (m as any)?.[src.fragment]?.[src.series]?.value;
    return typeof v === 'number' ? v : null;
  }

  /** Applies a measurement to every joint it carries. Returns true if any joint changed. */
  private applyMeasurement(m: IMeasurement, sources: Array<JointSource | null>): boolean {
    // On the robot's own device, show either the simulated or the real data, never a mix.
    const simulated = !!(m as any)[SIMULATED_FRAGMENT];
    if (this.simLiveOnly() && simulated !== this.simRunning()) return false;
    const deviceId = String(m.source?.id);
    let hit = false;
    sources.forEach((src, i) => {
      if (!src || src.device !== deviceId) return;
      const v = this.valueOf(m, src);
      if (v !== null) {
        this.raw[i] = v;
        this.fed.add(i);
        hit = true;
      }
    });
    if (hit) this.lastTime.set(new Date(m.time).getTime());
    return hit;
  }

  private targetAngles(): number[] {
    const offsets = parseOffsets(this.cfg().jointOffsets, this.raw.length);
    // offsets are entered in degrees; rotary joints that report another unit (radians) convert
    return this.raw.map((v, i) => v + offsets[i] / this.degreesPerUnit(i));
  }

  /** Rotary joints with a rig scale (e.g. 57.29578 for radians) are shown in degrees. */
  private degreesPerUnit(i: number): number {
    return this.rig?.kinds?.[i] === 'linear' ? 1 : (this.rig?.scales?.[i] ?? 1);
  }

  /**
   * Unique (device, fragment, series) triples to query. Per series, because some agents (e.g. the
   * OPC UA gateway) write every series as its own measurement under one shared fragment.
   */
  private queries(sources: Array<JointSource | null>): Array<{ device: string; fragment: string; series: string }> {
    const seen = new Map<string, { device: string; fragment: string; series: string }>();
    for (const s of sources) {
      if (s) seen.set(`${s.device}|${s.fragment}|${s.series}`, { device: s.device, fragment: s.fragment, series: s.series });
    }
    return [...seen.values()];
  }

  private async startLive(sources: Array<JointSource | null>): Promise<void> {
    // data from a different source (e.g. simulation on/off) must not count as already received
    this.lastTime.set(null);
    this.fed.clear();
    this.status.set('loading');
    this.clearPath();

    // Subscribe first, so nothing published during the initial fetch is lost.
    const devices = [...new Set(sources.filter(s => !!s).map(s => s!.device))];
    this.liveSub = merge(...devices.map(d => this.realtime.onCreate$(d))).subscribe(m => {
      if (this.mode() === 'live' && this.applyMeasurement(m, sources)) this.status.set('ok');
    });

    try {
      const latest = await Promise.all(
        this.queries(sources).map(q =>
          this.measurements
            .list({ source: q.device, valueFragmentType: q.fragment, valueFragmentSeries: q.series, dateFrom: '1970-01-01', revert: true, pageSize: 1 } as any)
            .then(res => res.data[0]),
        ),
      );
      if (this.mode() !== 'live') return;
      // oldest first, so the newest value per joint wins
      latest
        .filter((m): m is IMeasurement => !!m)
        .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())
        .forEach(m => this.applyMeasurement(m, sources));
      if (this.lastTime() !== null) {
        // Joints this source has no value for (e.g. E1 after a simulation, the real robot doesn't
        // report it) go to 0 instead of keeping the previous source's last value.
        sources.forEach((src, i) => {
          if (src && !this.fed.has(i)) this.raw[i] = 0;
        });
        this.shown = this.targetAngles();
        this.status.set('ok');
      } else {
        this.status.set('waiting');
      }
    } catch (e: any) {
      this.fail(e);
    }
  }

  async loadHistory(): Promise<void> {
    const sources = this.sources();
    if (!sources.some(s => !!s)) return;
    this.playing.set(false);
    this.status.set('loading');
    try {
      const dateTo = new Date();
      const dateFrom = new Date(dateTo.getTime() - this.rangeMinutes() * 60_000);
      const tracks: Track[] = Array.from({ length: this.jointCount() }, () => ({ t: [], v: [] }));

      await Promise.all(
        this.queries(sources).map(async q => {
          let res = await this.measurements.list({
            source: q.device,
            valueFragmentType: q.fragment,
            valueFragmentSeries: q.series,
            dateFrom: dateFrom.toISOString(),
            dateTo: dateTo.toISOString(),
            revert: false,
            pageSize: PAGE_SIZE,
          } as any);
          let count = 0;
          while (true) {
            for (const m of res.data) {
              const t = new Date(m.time).getTime();
              sources.forEach((src, i) => {
                if (!src || src.device !== q.device || src.fragment !== q.fragment || src.series !== q.series) return;
                const v = this.valueOf(m, src);
                if (v !== null) {
                  tracks[i].t.push(t);
                  tracks[i].v.push(v);
                }
              });
            }
            count += res.data.length;
            if (res.data.length < PAGE_SIZE || count >= MAX_POINTS_PER_QUERY || !res.paging?.next) break;
            res = await res.paging.next();
          }
        }),
      );

      // sort each track by time (pages arrive in order, but be safe across mixed sources)
      for (const tr of tracks) {
        const idx = tr.t.map((_, i) => i).sort((a, b) => tr.t[a] - tr.t[b]);
        tr.t = idx.map(i => tr.t[i]);
        tr.v = idx.map(i => tr.v[i]);
      }
      if (this.mode() !== 'replay') return;

      this.tracks = tracks;
      const firsts = tracks.filter(tr => tr.t.length).map(tr => tr.t[0]);
      const lasts = tracks.filter(tr => tr.t.length).map(tr => tr.t[tr.t.length - 1]);
      this.clearPath();
      if (firsts.length) {
        const start = Math.min(...firsts);
        this.historyStart.set(start);
        this.historySpan.set(Math.max(...lasts) - start);
        this.seek(0);
        this.shown = this.targetAngles();
        this.status.set('ok');
      } else {
        this.historyStart.set(null);
        this.historySpan.set(0);
        this.status.set('waiting');
      }
    } catch (e: any) {
      this.fail(e);
    }
  }

  private fail(e: any): void {
    this.status.set('error');
    this.errorText.set(e?.data?.message || e?.message || 'Could not load measurements');
  }

  // ======================= controls =======================

  setMode(mode: 'live' | 'replay'): void {
    if (mode === this.mode()) return;
    this.playing.set(false);
    this.mode.set(mode); // the connect effect starts live or loads history
  }

  setRange(minutes: number): void {
    this.rangeMinutes.set(minutes);
    this.loadHistory();
  }

  togglePlay(): void {
    if (!this.hasHistory()) return;
    if (!this.playing() && this.cursor() >= this.historySpan()) {
      this.cursor.set(0);
      this.clearPath();
    }
    this.playing.set(!this.playing());
  }

  onScrub(value: number): void {
    this.seek(Number(value));
    this.shown = this.targetAngles();
  }

  /** Sets the replay cursor and interpolates each joint between its neighbouring samples. */
  private seek(offsetMs: number): void {
    const start = this.historyStart();
    if (start === null) return;
    const off = Math.min(Math.max(0, offsetMs), this.historySpan());
    this.cursor.set(off);
    const t = start + off;
    this.tracks.forEach((tr, i) => {
      const n = tr.t.length;
      if (!n) return;
      if (t <= tr.t[0]) {
        this.raw[i] = tr.v[0];
        return;
      }
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (tr.t[mid] <= t) lo = mid;
        else hi = mid - 1;
      }
      const b = Math.min(lo + 1, n - 1);
      const u = tr.t[b] > tr.t[lo] ? (t - tr.t[lo]) / (tr.t[b] - tr.t[lo]) : 0;
      const d = wrapDiff(tr.v[b] - tr.v[lo], this.rig?.periods?.[i]);
      const snap = this.rig?.snaps?.[i];
      // a snapping joint takes the next value as soon as the sample interval starts, like live
      this.raw[i] = snap && Math.abs(d) > snap ? (u > 0 ? tr.v[b] : tr.v[lo]) : tr.v[lo] + d * u;
    });
    this.lastTime.set(t);
  }

  resetView(): void {
    this.userMovedCamera = false;
    this.viewChanged.set(false);
    this.frameCamera();
  }

  // ======================= three.js =======================

  private initScene(): void {
    const host = this.host().nativeElement;
    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFSoftShadowMap;
    // filmic tone mapping keeps white housings from burning out under the environment light
    renderer.toneMapping = ACESFilmicToneMapping;
    host.appendChild(renderer.domElement);
    this.renderer = renderer;

    const scene = new Scene();
    this.scene = scene;
    // soft studio reflections, so metal parts (rig "metal") read as metal
    const pmrem = new PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environmentIntensity = 0.5;
    pmrem.dispose();
    scene.add(new HemisphereLight(0xffffff, 0x8899aa, 1.4));
    scene.add(new AmbientLight(0xffffff, 0.25));
    const sun = new DirectionalLight(0xffffff, 2.2);
    sun.position.set(2, 4, 3);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    sun.shadow.camera.left = sun.shadow.camera.bottom = -2.5;
    sun.shadow.camera.right = sun.shadow.camera.top = 2.5;
    scene.add(sun);

    // invisible floor that only shows the arm's shadow
    const floor = new Mesh(new PlaneGeometry(8, 8), new ShadowMaterial({ opacity: 0.15 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);
    const grid = new GridHelper(4, 40, 0x9aa0a6, 0xc9cdd1);
    (grid.material as any).transparent = true;
    (grid.material as any).opacity = 0.5;
    scene.add(grid);

    this.camera = new PerspectiveCamera(40, 1, 0.01, 50);
    this.controls = new OrbitControls(this.camera, renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.addEventListener('start', () => {
      this.userMovedCamera = true;
      if (!this.viewChanged()) this.zone.run(() => this.viewChanged.set(true));
    });

    // TCP path trail, colored with the tenant's brand color.
    const brand = getComputedStyle(host).getPropertyValue('--c8y-brand-primary').trim() || '#1776bf';
    this.highlightColor = new Color(brand);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(new Float32Array(PATH_POINTS * 3), 3));
    geo.setDrawRange(0, 0);
    this.path = new Line(geo, new LineBasicMaterial({ color: new Color(brand) }));
    this.path.frustumCulled = false;
    this.path.visible = this.cfg().showPath;
    scene.add(this.path);

    this.buildRig();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
    this.lastFrameTs = performance.now();
    this.loop(this.lastFrameTs);
  }

  private async buildRig(): Promise<void> {
    if (!this.scene) return;
    const key = untracked(() => this.rigKey());
    this.rigKeyBuilt = key;
    const token = ++this.rigToken;
    this.zone.run(() => {
      this.modelLoading.set(true);
      this.modelError.set('');
    });
    try {
      const { rig, names } = await this.createRig();
      if (token !== this.rigToken || !this.scene) {
        rig.dispose(); // a newer build superseded this one
        return;
      }
      if (this.rig) {
        this.scene.remove(this.rig.root);
        this.rig.dispose();
      }
      this.rig = rig;
      this.scene.add(rig.root);
      this.resizeJoints(rig.joints.length);
      this.zone.run(() => {
        this.jointNames.set(names);
        this.jointUnits.set(rig.joints.map((_, i) => (rig.kinds?.[i] === 'linear' ? ' mm' : '°')));
        this.jointCount.set(rig.joints.length);
      });
      this.clearPath();
      this.frameCamera();
      this.applyHighlight(!!untracked(() => this.cfg().highlightMoving));
    } catch (e: any) {
      if (token === this.rigToken) this.zone.run(() => this.modelError.set(e?.message || String(e)));
    } finally {
      if (token === this.rigToken) this.zone.run(() => this.modelLoading.set(false));
    }
  }

  private highlightColor = new Color('#1776bf');

  /** Tints parts that ride on a joint (CAD rigs mark them) in the brand color, or restores them. */
  private applyHighlight(on: boolean): void {
    this.rig?.root.traverse(o => {
      const m = o as Mesh;
      if (!m.isMesh || m.userData['baseColor'] === undefined) return;
      const mat = m.material as MeshStandardMaterial;
      if (on && m.userData['moving']) mat.color.copy(this.highlightColor);
      else mat.color.setHex(m.userData['baseColor']);
    });
  }

  /** Keeps per-joint arrays in step with the rig's joint count. */
  private resizeJoints(n: number): void {
    const fit = (a: number[]) => Array.from({ length: n }, (_, i) => a[i] ?? 0);
    if (this.lastTime() === null) {
      // no data yet: the placeholder pose is in degrees, convert for joints measured in other units
      this.raw = fit(PLACEHOLDER_POSE).map((v, i) => v / this.degreesPerUnit(i));
      this.shown = [...this.raw];
    } else {
      this.raw = fit(this.raw);
      this.shown = fit(this.shown);
    }
    this.zone.run(() => this.readout.set(fit(this.readout())));
  }

  /**
   * Frames the whole model from the front-right, a bit above: projects the model's vertices and
   * moves and zooms the camera until their silhouette is centered in the free part of the view
   * (left of the value table) and fills it. The bounding box center alone looks off-center for
   * long machines seen at an angle.
   */
  private frameCamera(): void {
    if (!this.camera || !this.controls) return;
    const camera = this.camera;
    const saved = this.savedView();
    if (saved && this.rig) {
      this.controls.target.set(...saved.target);
      camera.position.set(...saved.position);
      const r = camera.position.distanceTo(this.controls.target) || 1;
      camera.near = r / 400;
      camera.far = r * 100;
      camera.updateProjectionMatrix();
      this.controls.update();
      return;
    }
    const box = new Box3();
    if (this.rig) {
      this.rig.root.updateMatrixWorld(true);
      box.setFromObject(this.rig.root);
    }
    if (box.isEmpty()) box.set(new Vector3(-0.5, 0, -0.5), new Vector3(0.5, 1.2, 0.5));
    const size = box.getSize(new Vector3());
    const r = Math.max(size.x, size.y, size.z, 0.3);
    const zoom = Math.min(10, Math.max(0.1, (Number(untracked(() => this.cfg().zoom)) || 100) / 100));
    const dir = new Vector3(1.25, 0.55, 1.5).normalize();
    const target = box.getCenter(new Vector3());
    let dist = 1.9 * r;
    camera.near = r / 200;
    camera.far = r * 50;

    const points = this.silhouettePoints();
    if (points.length) {
      // free area in normalized device coordinates: x from -1 to xMax (the table covers the rest)
      const xMax = 1 - 2 * this.reservedRight();
      const fill = 0.86;
      const p = new Vector3();
      const right = new Vector3();
      const up = new Vector3();
      for (let pass = 0; pass < 5; pass++) {
        camera.position.copy(target).addScaledVector(dir, dist);
        camera.lookAt(target);
        camera.updateMatrixWorld(true);
        camera.updateProjectionMatrix();
        let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
        for (const q of points) {
          p.copy(q).project(camera);
          x0 = Math.min(x0, p.x);
          x1 = Math.max(x1, p.x);
          y0 = Math.min(y0, p.y);
          y1 = Math.max(y1, p.y);
        }
        // pan the silhouette's center onto the free area's center, then fit its size
        const halfH = dist * Math.tan((camera.fov * Math.PI) / 360);
        const halfW = halfH * camera.aspect;
        right.setFromMatrixColumn(camera.matrixWorld, 0);
        up.setFromMatrixColumn(camera.matrixWorld, 1);
        target.addScaledVector(right, ((x0 + x1) / 2 - (xMax - 1) / 2) * halfW);
        target.addScaledVector(up, ((y0 + y1) / 2) * halfH);
        const scale = Math.max((x1 - x0) / ((xMax + 1) * fill), (y1 - y0) / (2 * fill));
        if (scale > 0 && Number.isFinite(scale)) dist *= scale;
      }
    }
    dist /= zoom;
    this.controls.target.copy(target);
    camera.position.copy(target).addScaledVector(dir, dist);
    camera.updateProjectionMatrix();
    this.controls.update();
  }

  /** The saved view for the current model, if any. */
  private savedView(): SavedView | undefined {
    const v = this.savedLocally !== undefined ? this.savedLocally : untracked(() => this.config()?.view);
    if (!v?.position || !v?.target) return undefined;
    const model = untracked(() => this.config()?.modelBinaryId);
    return !v.model || v.model === model ? v : undefined;
  }

  /**
   * Stores the current camera view in this widget's settings on the dashboard, for everyone.
   * Needs the right to edit the dashboard.
   */
  async saveView(): Promise<void> {
    if (!this.camera || !this.controls || this.viewSaving()) return;
    const round = (v: Vector3) => [v.x, v.y, v.z].map(n => Math.round(n * 1000) / 1000) as [number, number, number];
    const view: SavedView = {
      position: round(this.camera.position),
      target: round(this.controls.target),
      model: this.config()?.modelBinaryId,
    };
    this.viewSaving.set(true);
    this.viewMessage.set('');
    try {
      await this.storeInWidgetConfig({ view });
      this.savedLocally = view;
      this.userMovedCamera = false;
      this.viewChanged.set(false);
      this.viewMessage.set('View saved');
      setTimeout(() => this.viewMessage.set(''), 3000);
    } catch (e: any) {
      this.viewMessage.set(`View not saved: ${e?.data?.message || e?.message || e}`);
    } finally {
      this.viewSaving.set(false);
    }
  }

  /** Merges fields into this widget's config in its dashboard's managed object. */
  private async storeInWidgetConfig(fields: Record<string, unknown>): Promise<void> {
    const widgetId = this.dashboardChild?.data?.id;
    if (!widgetId) throw new Error('the widget is not on a saved dashboard');
    const { data } = await this.inventory.list({ query: 'has(c8y_Dashboard)', pageSize: 2000 } as any);
    const dashboard = (data as any[]).find(m => m.c8y_Dashboard?.children?.[widgetId]);
    if (!dashboard) throw new Error('save the dashboard first');
    const fresh = (await this.inventory.detail(dashboard.id)).data as any; // latest version, not the list copy
    const child = fresh.c8y_Dashboard?.children?.[widgetId];
    if (!child) throw new Error('the widget is no longer on the dashboard');
    child.config = { ...child.config, ...fields };
    await this.inventory.update({ id: fresh.id, c8y_Dashboard: fresh.c8y_Dashboard } as any);
  }

  /** World positions of up to ~6000 model vertices, for framing. */
  private silhouettePoints(): Vector3[] {
    const out: Vector3[] = [];
    if (!this.rig) return out;
    let total = 0;
    this.rig.root.traverse(o => {
      const m = o as Mesh;
      if (m.isMesh) total += m.geometry.getAttribute('position')?.count ?? 0;
    });
    const step = Math.max(1, Math.floor(total / 6000));
    this.rig.root.traverse(o => {
      const m = o as Mesh;
      const pos = m.isMesh ? (m.geometry.getAttribute('position') as BufferAttribute | undefined) : undefined;
      if (!pos) return;
      for (let i = 0; i < pos.count; i += step) out.push(new Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    });
    return out;
  }

  /** Share of the view width (0..0.45) covered by the value table on the right. */
  private reservedRight(): number {
    const canvas = this.host().nativeElement;
    const table = canvas.parentElement?.querySelector('.kr-joints') as HTMLElement | null;
    const w = canvas.clientWidth;
    if (!table || !w) return 0;
    return Math.min(0.45, (table.offsetWidth + 16) / w);
  }

  private resize(): void {
    if (!this.renderer || !this.camera) return;
    const host = this.host().nativeElement;
    const w = Math.max(1, host.clientWidth);
    const h = Math.max(1, host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // the dashboard often settles its layout after the model loaded: keep it centered until touched
    if (this.rig && !this.userMovedCamera && !this.savedView()) this.frameCamera();
  }

  private clearPath(): void {
    this.pathCount = 0;
    this.path?.geometry.setDrawRange(0, 0);
  }

  private pushPath(p: Vector3): void {
    if (!this.path) return;
    const attr = this.path.geometry.getAttribute('position') as BufferAttribute;
    const arr = attr.array as Float32Array;
    if (this.pathCount > 0) {
      const i = (this.pathCount - 1) * 3;
      const dx = arr[i] - p.x, dy = arr[i + 1] - p.y, dz = arr[i + 2] - p.z;
      if (dx * dx + dy * dy + dz * dz < 1e-6) return; // skip when not moving
    }
    if (this.pathCount === PATH_POINTS) {
      arr.copyWithin(0, 3);
      this.pathCount--;
    }
    arr.set([p.x, p.y, p.z], this.pathCount * 3);
    this.pathCount++;
    attr.needsUpdate = true;
    this.path.geometry.setDrawRange(0, this.pathCount);
  }

  private readonly tmp = new Vector3();

  private loop = (ts: number): void => {
    this.frame = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, (ts - this.lastFrameTs) / 1000);
    this.lastFrameTs = ts;

    // advance replay
    if (this.mode() === 'replay' && this.playing()) {
      const next = this.cursor() + dt * 1000 * this.speed();
      if (next >= this.historySpan()) this.zone.run(() => this.playing.set(false));
      this.seek(next);
    }

    // ease towards the target (live data arrives at a few Hz)
    const target = this.targetAngles();
    const k = this.mode() === 'replay' ? 1 : 1 - Math.exp(-dt / 0.18);
    for (let i = 0; i < this.shown.length; i++) {
      // periodic joints ease forward across the wrap; snapping joints jump on large changes
      const d = wrapDiff(target[i] - this.shown[i], this.rig?.periods?.[i]);
      const snap = this.rig?.snaps?.[i];
      this.shown[i] += snap && Math.abs(d) > snap ? d : d * k;
    }

    if (this.rig) {
      const rig = this.rig;
      rig.joints.forEach((j, i) => {
        const [lo, hi] = rig.limits?.[i] ?? [-Infinity, Infinity];
        const shown = wrapInto(this.shown[i] ?? 0, rig.periods?.[i]);
        const v = Math.min(hi, Math.max(lo, shown * (rig.signs?.[i] ?? 1) + (rig.offsets?.[i] ?? 0)));
        if (rig.kinds?.[i] === 'linear' && rig.basePositions?.[i]) {
          j.position.copy(rig.basePositions[i]).addScaledVector(rig.axes[i], v * (rig.scales?.[i] ?? 1));
        } else {
          j.quaternion.copy(this.tmpQ.setFromAxisAngle(rig.axes[i], v * (rig.scales?.[i] ?? 1) * DEG));
        }
      });
      this.rig.root.updateMatrixWorld(true);
      this.rig.tcp.getWorldPosition(this.tmp);
      this.pushPath(this.tmp);
    }

    this.controls?.update();
    if (this.renderer && this.scene && this.camera) this.renderer.render(this.scene, this.camera);

    // refresh the numeric readout ~8x per second inside Angular
    if (ts - this.lastReadoutTs > 120) {
      this.lastReadoutTs = ts;
      const values = this.shown.map((v, i) => wrapInto(v, this.rig?.periods?.[i]) * this.degreesPerUnit(i));
      this.zone.run(() => this.readout.set(values));
    }
  };
}

/** Shortest signed difference for a periodic value (plain difference without a period). */
function wrapDiff(d: number, period?: number): number {
  return period ? d - period * Math.round(d / period) : d;
}

/** Maps a periodic value into (0, period], so the end of a cycle shows as the full period. */
function wrapInto(v: number, period?: number): number {
  return period ? v - period * Math.ceil(v / period - 1) : v;
}
