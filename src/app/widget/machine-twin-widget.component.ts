import { Component, inject } from '@angular/core';
import { DatePipe, DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { FetchClient } from '@c8y/client';
import { MeasurementRealtimeService } from '@c8y/ngx-components';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MotionViewComponent } from './motion-view.component';
import type { RuntimeRig } from './runtime-rig';
import { buildCadRig, parseRig } from './rig';
import type { MachineTwinConfig } from './widget-config.model';

/**
 * Machine Twin 3D: moves any GLB model (stored as a tenant file) with measurements, using a rig
 * that names the moving parts, joint axes and pivots. Live, replay and simulation come from
 * MotionViewComponent.
 */
@Component({
  selector: 'machine-twin-widget',
  standalone: true,
  imports: [FormsModule, DatePipe, DecimalPipe],
  providers: [MeasurementRealtimeService],
  templateUrl: './machine-twin-widget.component.html',
  styleUrl: './machine-twin-widget.component.less',
})
export class MachineTwinWidgetComponent extends MotionViewComponent {
  private readonly fetchClient = inject(FetchClient);
  /** Downloaded model files by binary id, so rig edits don't refetch the file. */
  private readonly fileCache = new Map<string, Promise<ArrayBuffer>>();

  private get twinConfig(): MachineTwinConfig {
    return (this.config() ?? {}) as MachineTwinConfig;
  }

  protected override rigKey(): string {
    const c = this.twinConfig;
    return `${c.modelBinaryId ?? ''}|${c.rigJson ?? ''}`;
  }

  protected override async createRig(): Promise<{ rig: RuntimeRig; names: string[] }> {
    const c = this.twinConfig;
    if (!c.modelBinaryId) throw new Error('no model file selected in the widget configuration');
    const { rig, errors } = parseRig(c.rigJson, true);
    if (!rig) throw new Error(`rig JSON is invalid: ${errors[0]}`);

    const buffer = await this.download(c.modelBinaryId);
    const gltf = await new GLTFLoader().parseAsync(buffer, '');
    const built = buildCadRig(gltf.scene, rig);
    if (built.unmatched.length === rig.joints.length) {
      built.rig.dispose();
      throw new Error('none of the rig\'s part names match a node in the model file');
    }
    if (built.unmatched.length) console.warn(`[machine-twin-3d] joints without parts: ${built.unmatched.join(', ')}`);
    return { rig: built.rig, names: rig.joints.map((j, i) => j.name || `J${i + 1}`) };
  }

  private download(id: string): Promise<ArrayBuffer> {
    let p = this.fileCache.get(id);
    if (!p) {
      p = this.fetchClient.fetch(`/inventory/binaries/${encodeURIComponent(id)}`, { headers: { Accept: '*/*' } }).then(async res => {
        if (!res.ok) throw new Error(`model file ${id}: HTTP ${res.status}`);
        return res.arrayBuffer();
      });
      p.catch(() => this.fileCache.delete(id));
      this.fileCache.set(id, p);
    }
    return p;
  }
}
