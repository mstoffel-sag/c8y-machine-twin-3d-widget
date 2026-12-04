---
name: rig-definition
description: Write, validate and upload a rig for the Machine Twin 3D widget, so a CAD model (GLB) moves from measurements in Cumulocity - which parts move, about which axis, in which order. Use when someone wants to animate or "rig" a robot, machine, axis, conveyor or cell model, has a new GLB/STEP/URDF model for the widget, asks why parts don't move or move the wrong way, or wants a rig in the rig library. Not for simulation programs (the simulation-program skill) or for converting CAD files (tools/step2glb.py, tools/urdf2rig.py).
---

# Rigs

A rig is a JSON document that says how the parts of one GLB model move. The widget builds the
motion from it; no code changes per model. Each joint moves the model nodes whose names start with
one of its `parts` prefixes, about (rotary) or along (linear) its `axis`, by the value of one data
point.

| File | What |
|---|---|
| `cad/rig.schema.json` | JSON Schema: the contract. Read it before writing a rig. |
| `cad/rig.mjs` | `validate [--model x.glb]`, `body` (prints the rig as a managed object for go-c8y-cli; Node 18+, no dependencies) |
| `cad/kassow-kr1410.rig.json` | Example: 7-axis robot arm, serial chain |
| `cad/cartoner-c2155-schematic.rig.json` | Example: machine with independent stations (`parent`), `period`, `snap` |

## Workflow

1. **Get the model's node names.** The rig can only refer to nodes that exist. For a GLB:
   `node cad/rig.mjs validate <draft.json> --model <model.glb>` lists matches per joint; to see all
   names, read the GLB's JSON chunk (nodes[].name). Converters name parts predictably:
   `tools/step2glb.py` writes `p00_…` (robot parts in assembly order), `s_…` (separated moving
   parts) and `c…_` (grouped cell components) and prints each part's bounding box and largest
   cylindrical faces with their axis lines, which are the joint axes; `tools/urdf2rig.py` writes
   the rig itself (`L00_…` parts, axes and pivots resolved from the URDF). Models built from a
   scene (`cad/scene.mjs`, scene-model skill) name fixed parts `f_…` and moving mechanisms
   `m_<mechanism>_…`; use those prefixes, and the mechanism's pivot from the scene.
2. **Understand the motion.** Ask for what you can't infer: which parts move, in what order they
   ride on each other, the data points (fragment/series, units, degrees or radians, mm or m), the
   sign conventions of the real machine and its zero pose.
3. **Write the rig** (rules below), starting with `"$schema": "./rig.schema.json"`. Save it next
   to the model as `cad/<model>.rig.json`.
4. **Validate against the model** and fix until there are no errors; explain or fix every warning:
   ```bash
   node cad/rig.mjs validate cad/<model>.rig.json --model cad/<model>.glb
   ```
5. **Upload to the rig library** (writes to the tenant: name the tenant and get the go-ahead):
   ```bash
   eval $(c8y sessions set)
   ```
   ```bash
   node cad/rig.mjs body cad/<model>.rig.json | c8y inventory create --template "input.value"
   ```
   A rig with the same name already in the library: delete it first with
   `c8y inventory find --query "type eq 'c8y_RigDefinition' and name eq '<name>'" | c8y inventory delete`.
   Without a terminal: widget settings > Rig > Upload. In the widget: pick the GLB, pick the rig in
   the library and press **Use**, press **Check rig**, then select one data point per joint in the
   joints' order.
6. **Look at it moving** (Live, Replay, or a simulation program) and correct `sign`, `offset`,
   axes or pivots where a part moves the wrong way or around the wrong point.

## Designing the rig

**Frame and units.** All coordinates are model units with every joint at 0, in the model's own
frame. `unit` is meters per model unit (0.001 for CAD in mm, 1 for glTF/URDF in m); `up` is the
model's up axis (`z` for CAD, `y` for most glTF).

**Joints and the tree.** Joints are listed in data point order. By default each joint rides on
the previous one (a robot arm: J2 carries J3..J7). For machines with independent stations set
`"parent": "base"` per joint, or the name of the joint it rides on (a product riding on a chain).
A node belongs to the first rule that matches it: `base`, then joints in order. Use specific
prefixes; a broad one (`p0`) claims everything after it.

**Axis and pivot.** `axis` is the rotation axis (rotary) or travel direction (linear); any length,
not zero. Positive values turn counter-clockwise looking against the axis (right-hand rule).
`pivot` is any point on the rotation axis: take it from a cylindrical face (bearing, flange,
shaft) of the moving part, not from its bounding box centre.

**Values.** Rotary joints take degrees; set `"scale": 57.29578` if the data is in radians. Linear
joints move `value × scale` model units (1 for mm data on a mm model). `sign: -1` when the machine
counts the other way; `offset` (measured units) when its zero differs from the CAD pose; `min` and
`max` clamp the value after sign and offset.

**Repeating and handed-over parts.** `period` for motion that looks the same after one period
(chain pitch, 120° for three identical arms): the widget wraps the value and always moves forward.
`snap` for a part that is handed on and reappears at its start: jumps larger than `snap` happen
at once. These pair with `"wraps": "period" | "handover"` in simulation programs.

**Look.** `colors` maps name fragments to CSS colors (longest match wins) because STEP exports
often carry only a default grey; `metal` lists fragments rendered metallic; `tcp` is the point on
the last joint whose path is drawn (tool tip).

## Checklist before upload
- `validate --model` has no errors; every warning fixed or explained.
- Every moving part is matched by exactly the joint that should move it; nothing moving is left fixed.
- Units and sign conventions match the data points; radians have `scale`.
- `name` set (the library identifies rigs by name); `description` says which model and data it fits.
- The user agreed to the upload and knows the tenant.
