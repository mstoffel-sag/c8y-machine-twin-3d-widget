import { Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule } from '@angular/forms';
import { IManagedObject, InventoryBinaryService, InventoryService } from '@c8y/client';
import { ModalService, Status } from '@c8y/ngx-components';
import { WidgetConfigService } from '@c8y/ngx-components/context-dashboard';
import {
  DatapointSelectorModalOptions,
  WidgetDatapointsSelectorComponent,
} from '@c8y/ngx-components/datapoint-selector';
import { take } from 'rxjs';
import { RIG_TYPE, parseRig } from './rig';
import { checkRigAgainstModel, glbNodeNames } from '../../../cad/rig-validator.mjs';
import { MachineTwinConfig, SIM_LIVE, SIM_PROGRAM_TYPE, SIM_STORED, SavedView, simulationMode } from './widget-config.model';
import { validateProgram } from '../../../sim/program-validator.mjs';
import PROGRAM_SCHEMA from '../../../sim/simulation-program.schema.json';


@Component({
  selector: 'machine-twin-config',
  standalone: true,
  imports: [ReactiveFormsModule, WidgetDatapointsSelectorComponent],
  template: `
    <form [formGroup]="form" class="p-l-16 p-r-16">
      <div class="form-group">
        <label for="twin-model">Model file (GLB)</label>
        <div class="input-group">
          <div class="c8y-select-wrapper">
            <select id="twin-model" class="form-control" formControlName="modelBinaryId">
              <option value="">Select a model file…</option>
              @for (f of files(); track f.id) {
                <option [value]="f.id">{{ f.name }}</option>
              }
            </select>
          </div>
          <span class="input-group-btn">
            <label class="btn btn-default" [class.disabled]="uploading()" title="Upload a GLB file to the tenant's file repository">
              <i class="dlt-c8y-icon-upload"></i> {{ uploading() ? 'Working…' : 'Upload' }}
              <input type="file" accept=".glb,model/gltf-binary" style="display: none" (change)="upload($event)" [disabled]="uploading()" />
            </label>
            <button type="button" class="btn btn-default" [disabled]="uploading() || !form.controls.modelBinaryId.value"
              (click)="downloadModel()" title="Download the selected model file">
              <i class="dlt-c8y-icon-download"></i> Download
            </button>
            <button type="button" class="btn btn-default" [disabled]="uploading() || !form.controls.modelBinaryId.value"
              (click)="deleteModel()" title="Delete the selected model file from the tenant">
              <i class="dlt-c8y-icon-trash"></i> Delete
            </button>
            <button type="button" class="btn btn-default"
              [disabled]="uploading() || !form.controls.modelBinaryId.value || rigErrors().length > 0"
              (click)="checkModel()" title="Check that the rig's parts exist in the selected model">
              <i class="dlt-c8y-icon-checked"></i> Check rig
            </button>
          </span>
        </div>
        <p class="help-block">
          Stored in the tenant's file repository. Convert STEP files with tools/step2glb.py.
        </p>
        @if (uploadError()) {
          <p class="help-block text-danger">{{ uploadError() }}</p>
        }
        @for (m of modelNotes(); track m) {
          <p class="help-block text-warning">{{ m }}</p>
        }
      </div>

      <div class="form-group" [class.has-error]="rigErrors().length">
        <label for="twin-rig-library">Rig</label>
        <div class="input-group m-b-4">
          <div class="c8y-select-wrapper">
            <select id="twin-rig-library" class="form-control" (change)="rigPick.set($any($event.target).value)">
              <option value="" [selected]="!rigPick()">Rig library…</option>
              @for (r of rigs(); track r.id) {
                <option [value]="r.id" [selected]="r.id === rigPick()">{{ r.name }}</option>
              }
            </select>
          </div>
          <span class="input-group-btn">
            <button type="button" class="btn btn-default" [disabled]="rigBusy() || !rigPick()" (click)="useRig()"
              title="Copy the selected library rig into the rig JSON below">
              <i class="dlt-c8y-icon-arrow-down"></i> Use
            </button>
            <label class="btn btn-default" [class.disabled]="rigBusy()"
              title="Upload a rig file (.json) to the library and use it. A rig with the same name is replaced.">
              <i class="dlt-c8y-icon-upload"></i> Upload
              <input type="file" accept=".json,application/json" style="display: none" (change)="uploadRig($event)"
                [disabled]="rigBusy()" />
            </label>
            <button type="button" class="btn btn-default" [disabled]="rigBusy() || rigErrors().length > 0" (click)="saveRig()"
              title="Store the rig JSON below in the library, under its name">
              <i class="dlt-c8y-icon-save"></i> Save
            </button>
            <button type="button" class="btn btn-default" [disabled]="rigBusy() || !rigPick()" (click)="deleteRig()"
              title="Delete the selected rig from the library">
              <i class="dlt-c8y-icon-trash"></i> Delete
            </button>
          </span>
        </div>
        @for (m of rigLibErrors(); track m) {
          <p class="help-block text-danger">{{ m }}</p>
        }
        @for (m of rigLibNotes(); track m) {
          <p class="help-block text-warning">{{ m }}</p>
        }
        <textarea id="twin-rig" class="form-control text-monospace" rows="10" formControlName="rigJson" spellcheck="false"></textarea>
        @if (rigErrors().length) {
          @for (e of rigErrors(); track e) {
            <p class="help-block">{{ e }}</p>
          }
        } @else {
          <p class="help-block">
            {{ jointNames().length }} joints: {{ jointNames().join(', ') }}. Each joint lists the model parts it moves,
            its axis and a pivot point; later joints ride on earlier ones.
          </p>
        }
      </div>
    </form>

    <div class="p-l-16 p-r-16">
      <div class="form-group">
        <label>Joint data points</label>
        <p class="help-block m-t-0">
          Angles in degrees, linear axes in mm. The order sets the joint: the first drives
          {{ jointNames()[0] || 'joint 1' }}, then {{ jointNames().slice(1, 3).join(', ') }}, and so on.
        </p>
        <c8y-widget-datapoints-selector
          controlName="datapoints"
          [minActiveCount]="1"
          [maxActiveCount]="maxJoints()"
          [config]="selectorConfig"
        ></c8y-widget-datapoints-selector>
      </div>
    </div>

    <form [formGroup]="form" class="p-l-16 p-r-16">
      <div class="form-group">
        <label for="twin-offsets">Joint zero offsets (degrees)</label>
        <input id="twin-offsets" class="form-control" formControlName="jointOffsets" placeholder="0,0,0,0,0,0,0" />
        <p class="help-block">Comma-separated, added to each measured angle.</p>
      </div>
      <div class="form-group">
        <label for="twin-zoom">Zoom (%)</label>
        <input id="twin-zoom" type="number" min="25" max="400" step="25" class="form-control" formControlName="zoom" />
        <p class="help-block">Starting view: 100 shows the whole model, 200 is twice as close. Reset view returns here.</p>
        @if (form.controls.view.value) {
          <p class="help-block">
            A saved view is used instead (saved with the widget's <i class="dlt-c8y-icon-save"></i> button after turning
            the model{{ savedViewOtherModel() ? '; it was saved for another model file and is ignored' : '' }}).
            <button type="button" class="btn btn-link btn-xs" (click)="form.controls.view.setValue(null)">Forget saved view</button>
          </p>
        }
      </div>
      <div class="form-group">
        <label class="c8y-checkbox">
          <input type="checkbox" formControlName="showValues" />
          <span></span>
          <span>Show joint values</span>
        </label>
      </div>
      <div class="form-group">
        <label class="c8y-checkbox">
          <input type="checkbox" formControlName="showPath" />
          <span></span>
          <span>Show tool path</span>
        </label>
        <label class="c8y-checkbox">
          <input type="checkbox" formControlName="highlightMoving" />
          <span></span>
          <span>Highlight moving parts</span>
        </label>
        <p class="help-block">Tints everything that moves in the brand color. Part colors come from the rig's "colors".</p>
      </div>

      <div class="form-group">
        <label for="twin-sim">Simulation (optional)</label>
        <div class="c8y-select-wrapper">
          <select id="twin-sim" class="form-control" formControlName="simulationDeviceId">
            <option value="">No simulation</option>
            <option [value]="simLive">On this device, live only (not stored)</option>
            <option [value]="simStored">On this device, stored (demo devices only)</option>
          </select>
        </div>
        <p class="help-block">
          Adds a Simulate button. The RigSimulator EPL app then plays the program chosen below on this widget's
          device, never on another one. "Live only" is for real machines: dashboards show the simulation while it
          runs, nothing is stored. "Stored" keeps it in the device's history; use it only for devices that never get
          real data.
        </p>
      </div>
      @if (form.controls.simulationDeviceId.value) {
        <div class="form-group">
          <label for="twin-sim-program">Simulation program</label>
          <div class="input-group">
            <div class="c8y-select-wrapper">
              <select id="twin-sim-program" class="form-control" formControlName="simulationProgram">
                @for (p of simPrograms(); track p.key) {
                  <option [value]="p.key">{{ p.name }}</option>
                }
              </select>
            </div>
            <span class="input-group-btn">
              <label class="btn btn-default" [class.disabled]="programBusy()"
                title="Upload a program file (.json). A program with the same key is replaced.">
                <i class="dlt-c8y-icon-upload"></i> {{ programBusy() ? 'Working…' : 'Upload' }}
                <input type="file" accept=".json,application/json" style="display: none" (change)="uploadProgram($event)"
                  [disabled]="programBusy()" />
              </label>
              <button type="button" class="btn btn-default" [disabled]="programBusy() || !selectedProgram()?.id"
                (click)="deleteProgram()" title="Delete the selected program from the tenant">
                <i class="dlt-c8y-icon-trash"></i> Delete
              </button>
            </span>
          </div>
          @for (m of programErrors(); track m) {
            <p class="help-block text-danger">{{ m }}</p>
          }
          @for (m of programNotes(); track m) {
            <p class="help-block text-warning">{{ m }}</p>
          }
          <p class="help-block">
            Programs are inventory objects of type {{ programType }}. Upload checks a file against the program schema
            (sim/simulation-program.schema.json) before storing it. Its series must match the data points picked above.
          </p>
        </div>
        <div class="form-group">
          <label for="twin-sim-minutes">Simulation run time (minutes)</label>
          <input id="twin-sim-minutes" type="number" min="1" max="480" class="form-control" formControlName="simulationMinutes" />
          <p class="help-block">The simulator stops by itself after this time, so it can't run on when forgotten.</p>
        </div>
      }
    </form>
  `,
})
export class MachineTwinConfigComponent implements OnInit {
  private readonly widgetConfig = inject(WidgetConfigService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly inventory = inject(InventoryService);
  private readonly binaries = inject(InventoryBinaryService);

  readonly modelNotes = signal<string[]>([]);
  readonly rigs = signal<Array<{ id: string; name: string; rig: unknown }>>([]);
  readonly rigPick = signal('');
  readonly rigBusy = signal(false);
  readonly rigLibErrors = signal<string[]>([]);
  readonly rigLibNotes = signal<string[]>([]);
  readonly files = signal<Array<{ id: string; name: string }>>([]);
  readonly uploading = signal(false);
  readonly uploadError = signal('');
  readonly rigText = signal('');
  readonly rigErrors = computed(() => parseRig(this.rigText()).errors);
  readonly jointNames = computed(() => parseRig(this.rigText()).rig?.joints.map((j, i) => j.name || `J${i + 1}`) ?? []);
  readonly maxJoints = computed(() => Math.max(1, this.jointNames().length || 7));

  readonly simLive = SIM_LIVE;
  readonly simStored = SIM_STORED;
  readonly programType = SIM_PROGRAM_TYPE;
  readonly simPrograms = signal<Array<{ key: string; name: string; id?: string }>>([]);
  /** The saved view belongs to another model file than the one selected now. */
  savedViewOtherModel(): boolean {
    const v = this.form.controls.view.value;
    return !!v?.model && v.model !== this.form.controls.modelBinaryId.value;
  }
  readonly programBusy = signal(false);
  readonly programErrors = signal<string[]>([]);
  readonly programNotes = signal<string[]>([]);
  readonly programKey = signal('');
  /** Program in the saved widget config; the picker returns to it after a delete. */
  private savedProgram = '';
  readonly selectedProgram = computed(() => this.simPrograms().find(p => p.key === this.programKey()));
  private readonly modal = inject(ModalService);

  readonly form = inject(FormBuilder).nonNullable.group({
    modelBinaryId: [''],
    rigJson: [''],
    jointOffsets: [''],
    showPath: [true],
    showValues: [true],
    highlightMoving: [false],
    simulationDeviceId: [''],
    simulationMinutes: [30],
    simulationProgram: [''],
    zoom: [100],
    view: [null as SavedView | null],
  });

  readonly selectorConfig: Partial<DatapointSelectorModalOptions>;

  constructor() {
    const cfg = (this.widgetConfig.currentConfig ?? {}) as MachineTwinConfig;
    this.selectorConfig = {
      contextAsset: cfg.device?.id ? { id: cfg.device.id } : undefined,
      allowChangingContext: true,
      allowDatapointsFromMultipleAssets: true,
      title: 'Select joint data points',
    } as Partial<DatapointSelectorModalOptions>;
  }

  ngOnInit(): void {
    this.widgetConfig.currentConfig$.pipe(take(1)).subscribe(raw => {
      const cfg = raw as MachineTwinConfig;
      this.form.patchValue(
        {
          modelBinaryId: cfg.modelBinaryId ?? '',
          rigJson: cfg.rigJson ?? '',
          jointOffsets: cfg.jointOffsets ?? '',
          showPath: cfg.showPath ?? true,
          showValues: cfg.showValues ?? true,
          highlightMoving: cfg.highlightMoving ?? false,
          // older configs may name a device: this widget's own device means stored, any other one off
          simulationDeviceId: { off: '', live: SIM_LIVE, stored: SIM_STORED }[
            simulationMode(cfg.simulationDeviceId, cfg.device?.id ? String(cfg.device.id) : undefined)
          ],
          simulationMinutes: cfg.simulationMinutes ?? 30,
          simulationProgram: cfg.simulationProgram || '',
          zoom: cfg.zoom ?? 100,
          view: cfg.view ?? null,
        },
        { emitEvent: false },
      );
      this.rigText.set(this.form.getRawValue().rigJson);
      this.programKey.set(this.form.getRawValue().simulationProgram);
      this.savedProgram = this.form.getRawValue().simulationProgram;
      this.push();
      this.loadFiles(cfg.modelBinaryId, cfg.modelName);
      this.loadPrograms(cfg.simulationProgram || '');
      this.loadRigs();
    });

    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      this.rigText.set(this.form.getRawValue().rigJson);
      this.programKey.set(this.form.getRawValue().simulationProgram);
      this.push();
    });

    this.widgetConfig.addOnBeforeSave(raw => {
      const c = raw as MachineTwinConfig;
      const active = (c?.datapoints ?? []).filter(dp => dp.__active !== false).length;
      return !!c?.modelBinaryId && !!parseRig(c?.rigJson).rig && active >= 1;
    });
  }

  // ----------------------------------------------------------------- rig library

  /** Copies the selected library rig into the rig JSON (after a confirmation if that differs). */
  async useRig(): Promise<void> {
    const r = this.rigs().find(x => x.id === this.rigPick());
    if (!r) return;
    const text = JSON.stringify(r.rig, null, 2);
    const current = this.form.controls.rigJson.value.trim();
    if (current && current !== text && !(await this.confirm(
      'Use rig',
      `Replace the rig JSON of this widget with "${r.name}" from the library? Unsaved changes to the current rig are lost.`,
      'Use rig',
    ))) return;
    this.form.controls.rigJson.setValue(text);
    this.rigLibErrors.set([]);
    this.rigLibNotes.set([`Using "${r.name}". Pick the data points in its joint order below.`]);
  }

  /** Validates a rig file, stores it in the library and uses it. */
  async uploadRig(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.rigLibErrors.set([]);
    this.rigLibNotes.set([]);
    const text = await file.text();
    const rig = this.checkRig(text, file.name);
    if (!rig) return;
    if (await this.storeRig(rig)) {
      this.form.controls.rigJson.setValue(JSON.stringify(rig, null, 2));
      this.rigLibNotes.set([`Uploaded "${rig.name}" to the library and using it.`]);
    }
  }

  /** Stores the rig JSON of this widget in the library under its name. */
  async saveRig(): Promise<void> {
    this.rigLibErrors.set([]);
    this.rigLibNotes.set([]);
    const rig = this.checkRig(this.form.controls.rigJson.value, 'The rig JSON');
    if (rig && (await this.storeRig(rig))) this.rigLibNotes.set([`Saved "${rig.name}" to the library.`]);
  }

  /** Deletes the selected library rig after a confirmation. Widgets keep their own copy. */
  async deleteRig(): Promise<void> {
    const r = this.rigs().find(x => x.id === this.rigPick());
    if (!r) return;
    this.rigLibErrors.set([]);
    this.rigLibNotes.set([]);
    if (!(await this.confirm(
      'Delete rig',
      `Delete the rig "${r.name}" from the library? This can't be undone. Widgets that use it keep working: each widget stores its own copy of the rig.`,
      'Delete',
    ))) return;
    this.rigBusy.set(true);
    try {
      await this.inventory.delete(r.id);
      this.rigPick.set('');
      await this.loadRigs();
      this.rigLibNotes.set([`Deleted "${r.name}" from the library.`]);
    } catch (e: any) {
      this.rigLibErrors.set([`Delete failed: ${e?.data?.message || e?.message || e}`]);
    } finally {
      this.rigBusy.set(false);
    }
  }

  /** Parses and checks a rig; library rigs also need a name. Reports problems and returns undefined. */
  private checkRig(text: string, what: string): any {
    const { rig, errors } = parseRig(text);
    const problems = [...errors];
    if (rig && !(typeof rig.name === 'string' && rig.name.trim())) problems.push('The rig needs a "name" to be stored in the library.');
    if (problems.length) {
      this.rigLibErrors.set([`${what} was not stored:`, ...problems.slice(0, 8)]);
      return undefined;
    }
    return rig;
  }

  /** Creates or (after a confirmation) replaces the library rig with the same name. */
  private async storeRig(withHint: any): Promise<boolean> {
    const { $schema, ...rig } = withHint; // the editor hint stays out of the library
    const existing = this.rigs().find(x => x.name === rig.name);
    if (existing && !(await this.confirm(
      'Replace rig',
      `The library already has a rig named "${rig.name}". Replace it? Widgets that use it keep their own copy.`,
      'Replace',
    ))) return false;
    this.rigBusy.set(true);
    try {
      const body = { name: rig.name, type: RIG_TYPE, [RIG_TYPE]: rig };
      let id = existing?.id;
      if (id) {
        await this.inventory.update({ id, [RIG_TYPE]: null } as any); // drop properties the new rig doesn't have
        await this.inventory.update({ id, ...body } as any);
      } else {
        id = String((await this.inventory.create(body as any)).data.id);
      }
      await this.loadRigs();
      this.rigPick.set(id);
      return true;
    } catch (e: any) {
      this.rigLibErrors.set([`Storing the rig failed: ${e?.data?.message || e?.message || e}`]);
      return false;
    } finally {
      this.rigBusy.set(false);
    }
  }

  private async loadRigs(): Promise<void> {
    try {
      const { data } = await this.inventory.list({ type: RIG_TYPE, pageSize: 200 } as any);
      this.rigs.set(
        data
          .filter((m: IManagedObject) => m[RIG_TYPE])
          .map((m: IManagedObject) => ({ id: String(m.id), name: m['name'] || String(m.id), rig: m[RIG_TYPE] }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      );
    } catch {
      this.rigs.set([]);
    }
  }


  async upload(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (!/\.glb$/i.test(file.name)) {
      this.uploadError.set('Please choose a .glb file.');
      return;
    }
    this.uploadError.set('');
    this.modelNotes.set([]);
    let nodes: string[];
    try {
      nodes = glbNodeNames(await file.arrayBuffer());
    } catch (e: any) {
      this.uploadError.set(`${file.name} was not uploaded: ${e?.message ?? e}`);
      return;
    }
    this.uploading.set(true);
    try {
      const { data } = await this.binaries.create(file);
      this.files.update(list => [{ id: String(data.id), name: data.name || file.name }, ...list]);
      this.form.controls.modelBinaryId.setValue(String(data.id));
      this.modelBuffer = undefined;
      this.modelNotes.set([`Uploaded ${file.name}: ${nodes.length} named nodes, ${(file.size / 1e6).toFixed(1)} MB.`]);
    } catch (e: any) {
      this.uploadError.set(`Upload failed: ${e?.data?.message || e?.message || e}`);
    } finally {
      this.uploading.set(false);
    }
  }

  /** Last downloaded model file, so "Download" and "Check rig" don't fetch it twice. */
  private modelBuffer?: { id: string; data: ArrayBuffer };

  private async modelData(id: string): Promise<ArrayBuffer> {
    if (this.modelBuffer?.id !== id) {
      const res = await this.binaries.download(id);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.modelBuffer = { id, data: await res.arrayBuffer() };
    }
    return this.modelBuffer.data;
  }

  /** Saves the selected model file to the viewer's computer. */
  async downloadModel(): Promise<void> {
    const id = this.form.controls.modelBinaryId.value;
    if (!id) return;
    this.uploadError.set('');
    this.uploading.set(true);
    try {
      const blob = new Blob([await this.modelData(id)], { type: 'model/gltf-binary' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = this.files().find(f => f.id === id)?.name || `${id}.glb`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch (e: any) {
      this.uploadError.set(`Download failed: ${e?.data?.message || e?.message || e}`);
    } finally {
      this.uploading.set(false);
    }
  }

  /** Checks the rig being edited against the node names of the selected model. */
  async checkModel(): Promise<void> {
    const id = this.form.controls.modelBinaryId.value;
    const { rig } = parseRig(this.form.controls.rigJson.value);
    if (!id || !rig) return;
    this.uploadError.set('');
    this.modelNotes.set([]);
    this.uploading.set(true);
    try {
      const r = checkRigAgainstModel(rig, glbNodeNames(await this.modelData(id)));
      if (r.errors.length) this.uploadError.set(r.errors.join(' '));
      this.modelNotes.set([...r.warnings, r.info.join(', ') + (r.errors.length || r.warnings.length ? '' : '. Rig and model fit.')]);
    } catch (e: any) {
      this.uploadError.set(`Check failed: ${e?.data?.message || e?.message || e}`);
    } finally {
      this.uploading.set(false);
    }
  }

  /** Deletes the selected model file after a confirmation that names the widgets using it. */
  async deleteModel(): Promise<void> {
    const id = this.form.controls.modelBinaryId.value;
    if (!id) return;
    const name = this.files().find(f => f.id === id)?.name || id;
    this.uploadError.set('');
    this.modelNotes.set([]);
    const users = await this.modelUsers(id);
    const usage = users === undefined
      ? 'It could not be checked which dashboards use it.'
      : users.length
        ? `It is used by ${users.length} widget${users.length > 1 ? 's' : ''} on: ${users.join(', ')}. They will show an error until they get another model.`
        : 'No saved dashboard widget uses it.';
    if (!(await this.confirm('Delete model file', `Delete "${name}" from the tenant's file repository? This can't be undone. ${usage}`, 'Delete'))) return;
    this.uploading.set(true);
    try {
      await this.binaries.delete(id);
      this.files.update(list => list.filter(f => f.id !== id));
      this.form.controls.modelBinaryId.setValue('');
      this.modelBuffer = undefined;
      this.modelNotes.set([`Deleted ${name}. Pick or upload another model.`]);
    } catch (e: any) {
      this.uploadError.set(`Delete failed: ${e?.data?.message || e?.message || e}`);
    } finally {
      this.uploading.set(false);
    }
  }

  /** Names of the dashboards whose CAD widgets use this model file (undefined if unknown). */
  private async modelUsers(id: string): Promise<string[] | undefined> {
    try {
      const { data } = await this.inventory.list({ query: 'has(c8y_Dashboard)', pageSize: 2000 } as any);
      const out: string[] = [];
      for (const m of data as any[]) {
        for (const w of Object.values<any>(m.c8y_Dashboard?.children ?? {})) {
          if (String(w?.config?.modelBinaryId ?? '') === id) out.push(`"${m.c8y_Dashboard?.name || m.id}"`);
        }
      }
      return out;
    } catch {
      return undefined;
    }
  }

  /** Validates a program file and stores it on the tenant (replacing a program with the same key). */
  async uploadProgram(ev: Event): Promise<void> {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.programErrors.set([]);
    this.programNotes.set([]);
    let program: any;
    try {
      program = JSON.parse(await file.text());
    } catch (e: any) {
      this.programErrors.set([`${file.name} is not valid JSON: ${e?.message ?? e}`]);
      return;
    }
    if (program && typeof program === 'object') delete program.$schema;
    const { errors, warnings } = validateProgram(program, PROGRAM_SCHEMA);
    if (errors.length) {
      const more = errors.length > 8 ? [`…and ${errors.length - 8} more. Check the file with: node sim/program.mjs validate`] : [];
      this.programErrors.set([`${file.name} was not uploaded:`, ...errors.slice(0, 8), ...more]);
      return;
    }
    const existing = this.simPrograms().find(p => p.key === program.key && p.id);
    if (existing && !(await this.confirm(
      'Replace program',
      `A program with the key "${program.key}" ("${existing.name}") exists. Replace it with ${file.name}? Running simulations keep the old version until they are started again.`,
      'Replace',
    ))) return;
    this.programBusy.set(true);
    try {
      const body = { name: program.name, type: SIM_PROGRAM_TYPE, [SIM_PROGRAM_TYPE]: program };
      if (existing) {
        // drop the old fragment first, so properties missing in the file don't survive
        await this.inventory.update({ id: existing.id, [SIM_PROGRAM_TYPE]: null } as any);
        await this.inventory.update({ id: existing.id, ...body } as any);
      } else {
        await this.inventory.create(body as any);
      }
      await this.loadPrograms(program.key);
      this.form.controls.simulationProgram.setValue(program.key);
      this.programNotes.set([`${existing ? 'Replaced' : 'Uploaded'} "${program.name}".`, ...warnings]);
    } catch (e: any) {
      this.programErrors.set([`Upload failed: ${e?.data?.message || e?.message || e}`]);
    } finally {
      this.programBusy.set(false);
    }
  }

  /** Deletes the selected program from the tenant after a confirmation. */
  async deleteProgram(): Promise<void> {
    const p = this.selectedProgram();
    if (!p?.id) return;
    this.programErrors.set([]);
    this.programNotes.set([]);
    if (!(await this.confirm(
      'Delete program',
      `Delete the simulation program "${p.name}" (key "${p.key}") from the tenant? This can't be undone. Widgets that use it can't start it any more; a simulation running now continues until it stops.`,
      'Delete',
    ))) return;
    this.programBusy.set(true);
    try {
      await this.inventory.delete(p.id);
      await this.loadPrograms('');
      const keys = this.simPrograms().map(x => x.key);
      const next = keys.includes(this.savedProgram) ? this.savedProgram : (keys[0] ?? '');
      this.form.controls.simulationProgram.setValue(next);
      this.programNotes.set([`Deleted "${p.name}".`]);
    } catch (e: any) {
      this.programErrors.set([`Delete failed: ${e?.data?.message || e?.message || e}`]);
    } finally {
      this.programBusy.set(false);
    }
  }

  private async confirm(title: string, body: string, ok: string): Promise<boolean> {
    try {
      await this.modal.confirm(title, body, Status.DANGER, { ok, cancel: 'Cancel' });
      return true;
    } catch {
      return false; // the modal rejects on cancel
    }
  }

  private async loadPrograms(current: string): Promise<void> {
    try {
      const { data } = await this.inventory.list({ type: SIM_PROGRAM_TYPE, pageSize: 200 } as any);
      const list: Array<{ key: string; name: string; id?: string }> = data
        .map((m: IManagedObject) => ({ key: String(m[SIM_PROGRAM_TYPE]?.key ?? ''), name: m['name'] || String(m.id), id: String(m.id) }))
        .filter(p => !!p.key);
      // keep a configured program visible even if it is missing on the tenant
      if (current && !list.some(p => p.key === current)) list.unshift({ key: current, name: `${current} (not on this tenant)` });
      this.simPrograms.set(list);
      // without a chosen program the picker shows the first one, so make that the value too
      if (!this.form.controls.simulationProgram.value && list.length) this.form.controls.simulationProgram.setValue(list[0].key);
    } catch {
      this.simPrograms.set(current ? [{ key: current, name: current }] : []);
    }
  }

  private push(): void {
    const v = this.form.getRawValue();
    const name = this.files().find(f => f.id === v.modelBinaryId)?.name;
    this.widgetConfig.updateConfig({ ...v, ...(name ? { modelName: name } : {}) } as Partial<MachineTwinConfig>);
  }

  private async loadFiles(currentId?: string, currentName?: string): Promise<void> {
    try {
      const { data } = await this.inventory.list({
        query: "$filter=(has(c8y_IsBinary) and (name eq '*.glb' or name eq '*.GLB')) $orderby=creationTime desc",
        pageSize: 100,
      } as any);
      const list = data.map((m: IManagedObject) => ({ id: String(m.id), name: m['name'] || String(m.id) }));
      if (currentId && !list.some(f => f.id === currentId)) list.unshift({ id: currentId, name: currentName || currentId });
      this.files.set(list);
    } catch {
      if (currentId) this.files.set([{ id: currentId, name: currentName || currentId }]);
    }
  }
}
