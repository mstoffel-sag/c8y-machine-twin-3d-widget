# Machine Twin 3D

Cumulocity dashboard widget plugin (Web SDK 1025.15.6, Angular 22). **Machine Twin 3D** moves a 3D
model of any machine, robot or cell with measurements from Cumulocity: live, as a replay of the
history, or from a simulation that runs on the platform.

Three documents describe a machine; none of them needs code:

| What | Format | Made with | Stored |
| --- | --- | --- | --- |
| **Model**: what the machine looks like | GLB | CAD converter (`tools/`), or a scene JSON (`cad/scene.mjs`) | Tenant file repository |
| **Rig**: which parts move, about which axis | JSON, `cad/rig.schema.json` | By hand or AI; `tools/urdf2rig.py` from a URDF | Rig library (`c8y_RigDefinition`) |
| **Simulation program**: how it moves without the real machine (optional) | JSON, `sim/simulation-program.schema.json` | By hand or AI | Program library (`c8y_SimulationProgram`) |

The widget picks a model, copies a rig from the library, maps one data point to each joint, and
can start a simulation program. Each JSON format has a schema, a validator (shared by the command
line and the widget) and a skill that tells an AI how to write it.

## Repository

| Path | What |
| --- | --- |
| `src/app/widget/` | The widget: 3D view (`motion-view.component.ts`), model and rig loading (`machine-twin-widget.component.ts`, `rig.ts`), settings (`machine-twin-config.component.ts`) |
| `cad/` | Schemas, validators and CLIs for scenes and rigs; the example models with their rigs |
| `sim/` | `RigSimulator.mon` (the EPL app that plays programs), program schema, validator and CLI, example programs |
| `lib/` | JSON Schema checker shared by the validators |
| `tools/` | Converters from real CAD data: `step2glb.py` (STEP), `urdf2rig.py` (URDF), `glb_writer.py` |
| `.claude/skills/` | Skills for AI assistants: `scene-model`, `rig-definition`, `simulation-program` (open Agent Skills format; `.github/skills` and `.agents/skills` link here) |
| `AGENTS.md` | Instructions for AI coding agents (Codex, Copilot, Cursor and others read it); `CLAUDE.md` imports it |

Examples (kept as references, nothing in the code depends on them):

| Machine | Model | Rig | Program |
| --- | --- | --- | --- |
| Kassow KR1410 robot | `cad/kassow-kr1410.glb` (from STEP) | `cad/kassow-kr1410.rig.json` | `sim/programs/kr1410-pick-place.json` |
| Intermittent cartoner, schematic, in the class of the Uhlmann C 2155 | `cad/cartoner-c2155-schematic.glb` (from `cad/cartoner-c2155-schematic.scene.json`) | `cad/cartoner-c2155-schematic.rig.json` | `sim/programs/cartoner-c2155.json` |

## Example: robot dashboard in five minutes

Everything for the Kassow KR1410 example is in the repository. The tenant steps use
[go-c8y-cli](https://goc8ycli.netlify.app) (`c8y`) and Node 18+ (see *Working with a tenant*).

1. Log in and deploy the plugin and the EPL app `RigSimulator`:
   ```bash
   eval $(c8y sessions set)
   ```
   ```bash
   c8y ui plugins create --file https://github.com/mstoffel-sag/machine-twin-3d/releases/latest/download/machine-twin-3d.zip --tag latest
   ```
   ```bash
   c8y ui applications plugins install --application cockpit --plugin machine-twin-3d@latest
   ```
   ```bash
   c8y api POST /service/cep/eplfiles --template "{name: 'RigSimulator', state: 'active', contents: importstr 'sim/RigSimulator.mon'}"
   ```
2. Put the rig and the simulation program into the tenant's libraries:
   ```bash
   node cad/rig.mjs body cad/kassow-kr1410.rig.json | c8y inventory create --template "input.value"
   ```
   ```bash
   node sim/program.mjs body sim/programs/kr1410-pick-place.json | c8y inventory create --template "input.value"
   ```
3. Create a device for the demo and start the program on it for an hour, so its data points exist:
   ```bash
   c8y devices create --name "KR1410 demo"
   ```
   ```bash
   c8y events create --device "KR1410 demo" --type c8y_SimulationControl --text "Simulation started" --template "{c8y_SimulationControl: {running: true, program: 'kr1410-pick-place', stopAt: $(($(date +%s) + 3600))}}"
   ```
   The robot runs a 12.3 s pick-and-place cycle: `c8y_JointPosition` with `J1` … `J7` in degrees
   once a second, and every 5 s `c8y_RobotStatus` with picks per minute, placed and dropped
   parts, drop rate, gripper vacuum and J2 motor temperature. Every few minutes the gripper vacuum
   leaks and parts drop, which makes a good story for graph and KPI widgets next to the 3D view.
4. Add **Machine Twin 3D** to the device's dashboard. In its settings: **Upload**
   `cad/kassow-kr1410.glb`, pick **Kassow KR1410** in the rig library and press **Use**, pick the
   data points `c8y_JointPosition` → `J1` to `J7` in that order, set Simulation to *On this device,
   stored* with program **Kassow KR1410 pick and place**, and save.
5. From now on **Simulate** and **Stop simulation** in the widget start and stop it, and
   **Replay** plays back what was recorded.

A real robot only needs its joint angles as measurements (any fragment and series names, degrees
or with `scale` for radians); pick those as data points instead, and simulate on it only with
*live only* (`transient: true` in the start event), so no simulated data lands in its history.

The cartoner works the same way with `cad/cartoner-c2155-schematic.*` and
`sim/programs/cartoner-c2155.json` (8 joints from `c8y_CartonerAxes`).

## Creating a machine with AI

The three JSON formats are designed so that an AI assistant can write them and a validator can
check the result before anything reaches the tenant. The skills use the open Agent Skills format
(`SKILL.md` with `name` and `description`) and are found under `.claude/skills/` (Claude Code),
`.github/skills/` (GitHub Copilot) and `.agents/skills/` (other agents that support skills); agents
without skill support read `AGENTS.md`, which points to them. A typical session:

1. **Model.** If there is CAD data, convert it (see *Model* below). If not, give the assistant
   photos, a datasheet or a description and ask for a scene: *"Build a schematic scene model of
   this labeller from the photos, with the label head and the conveyor as moving parts."* The
   `scene-model` skill has it write `cad/<machine>.scene.json` (boxes and cylinders, fixed parts
   `f_*`, each moving mechanism `m_<mechanism>_*`) and build it:
   ```bash
   node cad/scene.mjs build cad/<machine>.scene.json
   ```
   Look at the GLB, send a screenshot back, iterate. The cartoner was made this way from two
   product photos.
2. **Rig.** *"Write a rig for cad/<machine>.glb: the conveyor runs continuously, the label head
   swings 30° per cycle."* The `rig-definition` skill reads the model's node names, writes
   `cad/<machine>.rig.json` and checks it against the model:
   ```bash
   node cad/rig.mjs validate cad/<machine>.rig.json --model cad/<machine>.glb
   ```
3. **Simulation program** (optional). *"Write a simulation program for it: 60 labels per minute,
   label temperature around 180 °C, occasional jams with rejects."* The `simulation-program`
   skill writes `sim/programs/<key>.json` with series that match the rig's joints and checks it:
   ```bash
   node sim/program.mjs validate sim/programs/<key>.json
   ```
4. **Upload** them with go-c8y-cli (see *Working with a tenant*) or with the **Upload** buttons in
   the widget settings, which run the same validators in the browser.

What the validators catch is what an AI tends to get wrong: unknown or misspelled properties,
keyframes out of order, overlapping moves, parts that don't exist in the model, joints that
move nothing, values that jump at the end of a cycle without a matching rig `period` or `snap`,
and too many measurements per second. Still look at the result moving: the validators can't
tell whether a part turns the right way.

Facts about real machines (dimensions, rates, product names) should come from the user's sources
or the maker; the assistant writes its assumptions into each document's `description`.

## Model (GLB)

### From STEP

`tools/step2glb.py` turns one assembly of a STEP file into a GLB with one named node per part.
It needs OpenCascade's Python bindings (`pip install cadquery-ocp`, ideally in a venv).

```bash
python tools/step2glb.py model.step --list
```

```bash
python tools/step2glb.py model.step --assembly "arm_edge_1410.*\(2\)" --shift-to-base -o cad/kassow-kr1410.glb
```

`--list` prints the assembly tree. The second call writes the GLB and prints, per part, its
bounding box and the largest cylindrical faces with their axis lines, which are the joint axes
you need for the rig. Parts are named `p00_…`, `p01_…` in assembly order.

To show a whole machine or cell with a robot inside, use `--whole`. It keeps world coordinates,
splits the `--assembly` into `p00_…` parts, keeps each `--separate` match as its own `s_…` node
(for parts that move, such as an axis carriage) and groups everything else per component
(`c…_`). `--mount` moves loose tool parts onto a flange (`t_…` nodes). `--deflection`, `--angular`
and `--no-normals` keep the file small enough for a dashboard:

```bash
python tools/step2glb.py cell.step --whole --assembly "<robot assembly>" \
  --separate "<axis carriage>" --mount "<gripper part>" \
  --mount-rotate 1,0,0,-90 --mount-from <x,y,z> --mount-to <x,y,z> \
  --deflection 3 --angular 0.7 --no-normals -o cad/my-cell.glb
```

### From URDF

Many robot vendors and ROS packages ship a URDF. `tools/urdf2rig.py` turns one into both a GLB
and a rig, with no extra dependencies:

```bash
python tools/urdf2rig.py robot.urdf -o cad/my-robot --package-dir my_robot_description=/path/to/my_robot_description
```

It resolves the URDF's relative frames once, merges links joined by fixed joints (`L00_…`), keeps
meters (`unit: 1`), turns revolute limits into degrees and prismatic joints into `linear` joints in
mm. Meshes: STL, OBJ and primitives (Collada needs `pip install trimesh`). Pick one chain of a
branching tree with `--tip <link>`.

### From a scene (no CAD data)

A scene describes a schematic model as named nodes made of boxes and cylinders
(`cad/scene.schema.json`, mm, Z up). `cad/scene.mjs` validates it and writes the GLB:

```bash
node cad/scene.mjs build cad/cartoner-c2155-schematic.scene.json -o cad/cartoner-c2155-schematic.glb
```

Name fixed nodes `f_…` and each moving mechanism `m_<mechanism>_…`, so a rig can select a whole
mechanism by prefix. The `scene-model` skill describes how to model from photos.

## Rig

A rig says which nodes of the model move, about (rotary) or along (linear) which axis, by the
value of which data point. Coordinates are in model units with every joint at 0. Every field is
documented in `cad/rig.schema.json`; the essentials:

```json
{
  "name": "Kassow KR1410",
  "unit": 0.001,
  "up": "z",
  "base": ["p00_"],
  "joints": [
    { "name": "J1", "axis": [0, 0, 1], "pivot": [0, 0, 261.2], "parts": ["p01_"] },
    { "name": "J2", "axis": [0, 1, 0], "pivot": [62, 0, 391.2], "parts": ["p02_"] }
  ],
  "tcp": [0, 130.5, 1899.2]
}
```

- `unit`: meters per model unit (0.001 for mm). `up`: the model's up axis (`z` for CAD, `y` for glTF).
- `joints`, in data point order: `axis` and `pivot` (any point on the axis), `parts` (node-name
  prefixes), `type` (`rotary` in degrees, default, or `linear` in measured units), `sign`,
  `offset`, `scale` (e.g. 57.29578 for radians), `min`/`max`.
- `parent`: by default each joint rides on the previous one (robot arm). Machines with
  independent stations set `"parent": "base"`, or the name of the joint a part rides on.
- `period`: repeating motion (chain pitch, rotor with identical arms); the value wraps and easing
  always moves forward. `snap`: jumps larger than this happen at once (a part handed over).
- `tcp`: the point whose path is drawn. `colors` (name fragment to CSS color) and `metal` (name
  fragments rendered metallic) set the look, since STEP exports often carry only grey.

```bash
node cad/rig.mjs validate cad/my-machine.rig.json --model cad/my-machine.glb
```

```bash
node cad/rig.mjs body cad/my-machine.rig.json | c8y inventory create --template "input.value"
```

The validator (`cad/rig-validator.mjs`, also used by the widget) checks the schema, unique joint
names, `parent` references, non-zero axes, `min` <= `max` and prefixes claimed twice; with
`--model` it lists how many nodes each joint moves and warns about prefixes that match nothing.
`body` validates and prints the rig as a managed object for `c8y inventory create`.

## Widget

Add **Machine Twin 3D** to a dashboard, then in its settings:

1. **Model file (GLB):** pick a file from the tenant's file repository or **Upload** one (checked
   for a glTF header first). **Download** saves it, **Delete** removes it after a confirmation that
   names the dashboards still using it, **Check rig** checks the rig against the model's nodes.
2. **Rig:** pick a rig from the rig library and press **Use** (copies it into the widget), or
   **Upload** a rig file, or edit the JSON (checked as you type) and **Save** it to the library.
   **Delete** removes a rig from the library; widgets keep their own copy.
3. **Joint data points:** one per joint with the data point selector; list order = joint order.
   Joints can come from different devices; a deactivated entry leaves its joint unmapped.
   Optional per-joint zero offsets.
4. **Display:** tool path, value table, **Highlight moving parts** (tints everything that rides
   on a joint in the tenant's brand color), initial zoom.
5. **Simulation (optional):** *On this device, live only* (transient data, for real machines) or
   *On this device, stored* (only for demo devices that never get real data), a **Simulation
   program** (with **Upload** and **Delete**) and the run time.

The widget then has **Live** (follows realtime measurements and eases between samples),
**Replay** (5 minutes to 24 hours of history, play, pause, scrub, 0.5 to 20× speed) and, with a
simulation configured, **Simulate**.

**View:** the model starts centered in the free area next to the value table (zoom 100% is a snug
fit). Drag to turn, scroll to zoom, right-drag to pan. After turning, a save button appears in the
toolbar: it stores the view in the widget's settings on the dashboard, so everyone starts there
(needs the right to edit the dashboard). **Reset camera** returns to the saved view, or to the
automatic framing without one. The view belongs to the model file it was saved with; the settings
show it and have **Forget saved view**.

Data contract: any numeric series works, for example one measurement per sample:

```json
{
  "type": "c8y_JointPosition",
  "c8y_JointPosition": {
    "J1": { "value": -55.0, "unit": "deg" },
    "J2": { "value": 44.0, "unit": "deg" }
  }
}
```

With all values at 0 the model shows its CAD pose. Rotary joints expect degrees (or set `scale`),
linear joints the unit their `scale` converts from.

## Simulation

`sim/RigSimulator.mon` is one EPL app (Streaming Analytics) that plays any simulation program.
Deploy it once per tenant (see *Working with a tenant*), or upload it in Administration >
Streaming Analytics > EPL apps and activate it.

- **Control:** the widget's **Simulate** button creates an event of type `c8y_SimulationControl`
  on the widget's device, with `c8y_SimulationControl: {running, stopAt, program, transient,
  startedBy}`. The latest such event per device counts, and the events log who ran what when.
- RigSimulator reads the program at each start and sends its measurement groups until `stopAt`
  (at most 8 hours), then writes a stop event itself. Every simulated measurement carries
  `"c8y_Simulated": {"program": key}`; in live-only mode they are sent TRANSIENT (dashboards see
  them, nothing is stored) and the widget shows either real or simulated data, never a mix.
- An Apama-ctrl restart ends running simulations (no resume).

### Simulation programs

A program has a `cycle` in seconds, optional `episodes` (random disturbances) and `quality`
(good/reject draw per cycle), and `groups`: each group is one measurement sent every `every`
seconds (at least 1 s, so a running simulation sends one measurement per group per second at most). Each series is exactly one of `keyframes` (value at cycle times), `segments` (moves over
the cycle phase 0..1), `noise` (random walk, shifted during episodes) or `metric` (good,
rejected, rejectRate, rate). `sim/simulation-program.schema.json` documents every field.

```bash
node sim/program.mjs validate sim/programs/my-machine.json
```

```bash
node sim/program.mjs body sim/programs/my-machine.json | c8y inventory create --template "input.value"
```

The validator checks the schema plus ordering, episode references, the load limit (10
measurements/s) and values that jump back at the end of a cycle: those must be marked
`"wraps": "period"` (rig joint with that `period`, moving less than half of it per send) or
`"wraps": "handover"` (rig joint with a `snap`, range printed).

## Working with a tenant

The repository's Node tools only validate and build; everything that talks to a tenant uses
[go-c8y-cli](https://goc8ycli.netlify.app) (`c8y`, tested with 2.59). It asks before every change
(`--force` skips that in scripts, `--dry` shows the request without sending it). Log in once per shell:

```bash
eval $(c8y sessions set)
```

**Plugin.** From a GitHub release (or a local `dist/machine-twin-3d.zip`), then into Cockpit:

```bash
c8y ui plugins create --file https://github.com/mstoffel-sag/machine-twin-3d/releases/latest/download/machine-twin-3d.zip --tag latest
```

```bash
c8y ui applications plugins install --application cockpit --plugin machine-twin-3d@latest
```

For a new version run `create` again and `c8y ui applications plugins update --application cockpit
--plugin machine-twin-3d@latest`. A tenant keeps at most 20 versions per extension
(`c8y ui plugins versions list` / `delete` to clean up).

**EPL app** (once per tenant; redeploying ends running simulations):

```bash
c8y api POST /service/cep/eplfiles --template "{name: 'RigSimulator', state: 'active', contents: importstr 'sim/RigSimulator.mon'}"
```

To update it, `PUT /service/cep/eplfiles/<id>` with the same template (`c8y api GET /service/cep/eplfiles` lists the ids).

**Rigs and programs.** `body` validates a document and prints it as a managed object; `c8y` creates
it. To replace one, delete the old one first (it asks before deleting):

```bash
node sim/program.mjs body sim/programs/my-machine.json | c8y inventory create --template "input.value"
```

```bash
c8y inventory find --query "type eq 'c8y_SimulationProgram' and c8y_SimulationProgram.key eq 'my-machine'" | c8y inventory delete
```

```bash
c8y inventory find --query "type eq 'c8y_SimulationProgram'" --select "id,name,c8y_SimulationProgram.key" -o table
```

Rigs work the same with `node cad/rig.mjs body`, type `c8y_RigDefinition` and their `name`
(`--query "type eq 'c8y_RigDefinition' and name eq 'My machine'"`).

**Start and stop a simulation** (what the widget's Simulate button does; the shell computes
`stopAt` in epoch seconds). Add `transient: true` for live only on a real machine's device:

```bash
c8y events create --device <device> --type c8y_SimulationControl --text "Simulation started" --template "{c8y_SimulationControl: {running: true, program: 'my-machine', stopAt: $(($(date +%s) + 1800))}}"
```

```bash
c8y events create --device <device> --type c8y_SimulationControl --text "Simulation stopped" --template "{c8y_SimulationControl: {running: false}}"
```

## Develop

```bash
npm install
npm start -- -u https://<tenant>.cumulocity.com   # ng serve --shell cockpit, plugin loaded locally
```

Sign in on the tenant's login page, open a device dashboard and add **Machine Twin 3D**.
`npm run build` needs Node 22 or newer.

## Build and deploy

Ready-made builds: every GitHub release has `machine-twin-3d.zip` (the plugin) and
`RigSimulator.mon` (the EPL app) attached. The workflow `.github/workflows/release.yml` type-checks,
validates the example scenes, rigs and programs, and builds on every push and pull request; a tag
`v<version>` that matches `package.json` publishes the release:

```bash
git tag v2.0.2 && git push origin v2.0.2
```

Building yourself:

```bash
npm run build      # dist/machine-twin-3d.zip
```

Deploy it with go-c8y-cli (see *Working with a tenant*, `--file dist/machine-twin-3d.zip`), or
upload it in Administration > Ecosystem > Extensions and add the plugin to Cockpit.

- The widget id stays `cad-robot-3d-widget` (its id until 1.6): dashboards refer to widgets by
  id, so renaming it would orphan saved widgets.

## Notes

- `css-vars-ponyfill` is installed only because `@c8y/ng1-modules` 1025.15.6 imports it without
  declaring it, which breaks `ng build` of the scaffolded host app.
- The device selector uses the widget setting `ng1.options.noDeviceTarget: false`, which the SDK
  marks deprecated but still uses for Cockpit's built-in device selection.
- Until 1.6 the plugin was called `kassow-robot-widget` ("Robot CAD model 3D") and the simulation
  control events were `kassow_CycleSimulatorControl`.
