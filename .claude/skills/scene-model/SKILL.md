---
name: scene-model
description: Create a schematic 3D model (GLB) of a machine, line or robot cell from photos, drawings, catalog data or a description, as a scene JSON of boxes and cylinders that cad/scene.mjs turns into a GLB for the Machine Twin 3D widget. Use when someone needs a 3D model but has no CAD, STEP or URDF data, wants a machine "built" or "modelled" for a demo, or wants an existing scene model changed to look more like the real machine. Not for converting CAD files (tools/step2glb.py, tools/urdf2rig.py) or for rigs and simulation programs (the rig-definition and simulation-program skills).
---

# Scene models

When there is no CAD data, a machine can be modelled as a **scene**: a JSON document listing
named nodes, each made of boxes and cylinders with a color. `cad/scene.mjs` validates it and
writes the GLB. The node names are what a rig moves later, so plan them together with the motion.

| File | What |
|---|---|
| `cad/scene.schema.json` | JSON Schema: the contract. Read it before writing a scene. |
| `cad/scene.mjs` | `validate`, `build [-o model.glb]` (Node 18+, no dependencies) |
| `cad/cartoner-c2155-schematic.scene.json` | Example: 72 nodes, 374 shapes, fixed `f_*` and moving `m_*_` parts, see-through hood |

Prefer real data when it exists: STEP via `tools/step2glb.py`, URDF via `tools/urdf2rig.py`.
Ask the maker for a STEP export before modelling a machine by hand.

## Workflow

1. **Collect references.** Photos from several sides, a datasheet with the footprint, the
   stations in process order, and what moves. Use only the user's material or the maker's site
   for facts; put every assumption in `description`.
2. **Plan the nodes and the motion together.** One node per material/color within one moving
   group. Name fixed parts `f_<part>` and moving parts `m_<mechanism>_<part>`, so the rig can
   select a whole mechanism with the prefix `m_<mechanism>_`. Everything a joint carries
   (a chain's buckets and the products in them) belongs to that joint's prefix.
3. **Write the scene** in mm with Z up and X along the material flow. Build the fixed frame
   first (base, table, walls, guards), then each mechanism at its zero pose. Start the file with
   `"$schema": "./scene.schema.json"` and save it as `cad/<model>.scene.json`.
4. **Validate and build:**
   ```bash
   node cad/scene.mjs build cad/<model>.scene.json
   ```
5. **Look at it** in the widget or any glTF viewer, compare with the photos, and iterate.
6. **Rig it** with the rig-definition skill (`node cad/rig.mjs validate <rig> --model <glb>`),
   and give it a simulation program with the simulation-program skill if it should move without
   live data.

## Modelling rules

- **Recognisable before detailed.** Get the silhouette, proportions and colors right first: frame,
  doors and glazing, operator panel, infeed and outfeed, the moving mechanisms. Details that don't
  change the silhouette cost triangles and add nothing on a dashboard.
- **Repeated parts** (chain pockets, buckets, rollers, carton stacks) as many shapes in one node;
  for a chain that indexes one pitch per cycle, put one extra pocket beyond each end and cover the
  ends with a fixed sprocket housing, so the wrap at the end of a cycle is invisible.
- **Rotated parts:** model them around the origin, then `rotate` (degrees about x, then y, then z,
  right-hand rule) and place with `at`. Rotary mechanisms: put the pivot at the origin of their
  shapes and the same point into the rig's `pivot`.
- **Glass and guards:** a color with `opacity` 0.1 to 0.2. Keep them thin; they don't cast shadows.
- **Colors** like the real machine (stainless `#c5cbd0`, white panels, dark recesses), accents
  sparingly. Don't copy logos or brand lettering of other companies into the model.
- **Size:** aim for under 50k triangles (a cylinder costs 4 × segments, a box 12); lower
  `segments` for small cylinders.

## Checklist
- `node cad/scene.mjs build` passes; node names are unique and follow the `f_` / `m_<mechanism>_` scheme.
- Every moving mechanism is its own prefix and sits at its zero pose.
- `description` names the sources and assumptions and says it is schematic, not maker CAD data.
