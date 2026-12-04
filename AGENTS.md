# AGENTS.md: Machine Twin 3D

Instructions for AI coding agents working in this repository. Human documentation is in
`README.md`.

## What this is

A Cumulocity dashboard widget plugin (Web SDK 1025.15.6, Angular 22, three.js) that moves a 3D
model of any machine with measurements: live, as replay, or from a simulation that the EPL app
`sim/RigSimulator.mon` plays on the platform.

**The widget is generic; machines are data.** A machine is described by up to three documents,
each with a JSON Schema, a validator, a CLI and a skill:

| Document | Schema | Validate / build | Skill |
| --- | --- | --- | --- |
| Scene (schematic model, becomes a GLB) | `cad/scene.schema.json` | `node cad/scene.mjs build <scene.json>` | `scene-model` |
| Rig (which GLB nodes move, about which axis) | `cad/rig.schema.json` | `node cad/rig.mjs validate <rig.json> --model <model.glb>` | `rig-definition` |
| Simulation program (how it moves without the machine) | `sim/simulation-program.schema.json` | `node sim/program.mjs validate <program.json>` | `simulation-program` |

Real CAD data goes through `tools/step2glb.py` (STEP) or `tools/urdf2rig.py` (URDF) instead of a scene.

## Skills

The skills use the open Agent Skills format (a folder with `SKILL.md`: YAML frontmatter with
`name` and `description`, then instructions). They live in `.claude/skills/`; `.github/skills`
and `.agents/skills` are links to the same folder. Read the matching skill before writing one of
the documents above:

- `.claude/skills/scene-model/SKILL.md`: schematic 3D model from photos, drawings or a description
- `.claude/skills/rig-definition/SKILL.md`: rig for a model
- `.claude/skills/simulation-program/SKILL.md`: simulation program

## Layout

- `src/app/widget/`: the widget. `motion-view.component.ts` (abstract 3D view: live, replay,
  framing, saved view, simulation controls), `machine-twin-widget.component.ts` (GLB + rig),
  `rig.ts` (builds the movable model), `machine-twin-config.component.ts` (settings with
  upload/delete for GLB, rigs and programs), `widget-config.model.ts` (stored config).
- `cad/`: scene and rig schemas, validators and CLIs; example models (`*.glb`, `*.rig.json`, `*.scene.json`).
- `sim/`: `RigSimulator.mon`, program schema, validator and CLI, example programs in `sim/programs/`.
- `lib/`: `schema-check.mjs`, the JSON Schema checker shared by the validators.
- `tools/`: Python converters for real CAD data.

The validators (`cad/rig-validator.mjs`, `sim/program-validator.mjs`, `lib/schema-check.mjs`) are
plain JavaScript modules imported by both the Node CLIs and the widget, so a document that
validates in the terminal also validates in the widget. Change validation in one place only.

## Rules

- **Keep the code generic.** No machine names, presets, default programs or machine-specific
  generators in code. A new machine is new documents, never new code.
- Validate every scene, rig and program you write, and fix all errors; explain or fix warnings.
  The validators can't see whether a part turns the right way: say so when you hand over.
- Facts about real machines (dimensions, rates, product names) come from the user or the maker's
  site; write assumptions into the document's `description`.
- Uploading documents, deploying the plugin or the EPL app, and starting simulations change a
  Cumulocity tenant: name the tenant and get the user's go-ahead first.
- Keep the widget id `cad-robot-3d-widget` (saved dashboards refer to widgets by it) and the
  control event type `c8y_SimulationControl` (type and fragment).
- Before testing a simulation, read the device's latest `c8y_SimulationControl` event: a test
  start with the same program takes over a running simulation, and its stop ends it. On a real
  machine's device, simulate only live-only (`"transient": true`).

## Build and deploy

- `npm install`, then `npm run build` (needs Node 22 or newer; some shells default to an older
  nvm Node) produces `dist/machine-twin-3d.zip`. `npx tsc -p tsconfig.app.json --noEmit` type-checks.
- The Node tools (`cad/scene.mjs`, `cad/rig.mjs`, `sim/program.mjs`, Node 18+) only validate,
  build and print (`body`); they never talk to a tenant. **Everything on a tenant goes through
  go-c8y-cli** (`c8y`): plugin (`c8y ui plugins create`, `c8y ui applications plugins
  install|update`), EPL app (`c8y api ... /service/cep/eplfiles`), rigs and programs
  (`node … body <file> | c8y inventory create --template "input.value"`), starting and stopping
  simulations (`c8y events create --type c8y_SimulationControl`). The README section "Working with
  a tenant" has the exact commands. Use `--dry` to preview a mutation.
- Deploying a plugin version: check the upload succeeded before pointing Cockpit at it. A tenant
  keeps at most 20 versions per extension.
- `RigSimulator.mon` is deployed once per tenant as an EPL app; redeploying ends running simulations.
