import { hookWidget } from '@c8y/ngx-components';
import { hookWidgetConfig } from '@c8y/ngx-components/context-dashboard';

/** Kept from earlier versions: saved dashboards refer to their widgets by this id. */
const WIDGET_ID = 'cad-robot-3d-widget';

export const machineTwin3dProviders = [
  hookWidget({
    id: WIDGET_ID,
    label: 'Machine Twin 3D',
    description:
      'Moves a 3D model (GLB) of any machine or robot with measurements, using a rig that defines parts, axes and pivots. Live, replay and simulation.',
    loadComponent: () => import('./widget/machine-twin-widget.component').then(m => m.MachineTwinWidgetComponent),
    data: {
      settings: {
        noNewWidgets: false,
        widgetDefaults: { _width: 8, _height: 6 },
        ng1: { options: { noDeviceTarget: false, groupsSelectable: true, deviceTargetNotRequired: true } },
      },
    },
  }),
  hookWidgetConfig({
    widgetId: WIDGET_ID,
    label: 'Model and joints',
    priority: 80,
    expanded: true,
    loadComponent: () => import('./widget/machine-twin-config.component').then(m => m.MachineTwinConfigComponent),
  }),
];
