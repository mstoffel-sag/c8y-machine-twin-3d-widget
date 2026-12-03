import type { ConfigurationOptions } from '@c8y/devkit';
import { author, description, license, name, version } from './package.json';

export default {
  runTime: {
    author,
    description,
    version,
    name,
    license,
    contextPath: name,
    key: `${name}-key`,
    package: 'plugin',
    isPackage: true,
    noAppSwitcher: true,
    // key must match contextPath, or `--shell` silently loads the tenant's copy
    remotes: { [name]: ['machineTwin3dProviders'] },
    exports: [
      {
        name: 'Machine Twin 3D widget',
        module: 'machineTwin3dProviders',
        path: './src/app/index.ts',
        description:
          'Moves a 3D model (GLB) of any machine or robot with measurements, using a rig that defines parts, axes and pivots. Live, replay and simulation.',
      },
    ],
  },
  buildTime: {
    federation: [
      '@angular/animations',
      '@angular/cdk',
      '@angular/common',
      '@angular/compiler',
      '@angular/core',
      '@angular/forms',
      '@angular/platform-browser',
      '@angular/platform-browser-dynamic',
      '@angular/router',
      '@angular/upgrade',
      '@c8y/client',
      '@c8y/ngx-components',
      'angular',
      'ngx-bootstrap',
      '@ngx-translate/core',
      '@ngx-formly/core',
    ],
  },
} as const satisfies ConfigurationOptions;
