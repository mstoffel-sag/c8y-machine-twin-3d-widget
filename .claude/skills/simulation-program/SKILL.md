---
name: simulation-program
description: Write, validate and upload a simulation program for the RigSimulator EPL app, so a Cumulocity device and its Machine Twin 3D widget show a machine running (motion, process values, quality counters) without the real machine. Use when someone wants to simulate, demo or animate a machine, robot, line or process in Cumulocity, asks for a "simulation program", "demo data", "simulated cycle", or wants the widget's Simulate button to play something new. Not for changing the RigSimulator EPL app itself.
---

# Simulation programs

A simulation program is **data, not code**: one JSON document that describes a machine's
simulated measurements. The generic EPL app `RigSimulator` (`sim/RigSimulator.mon`, already
deployed on the tenant) plays any valid program. A new machine never needs new EPL or new code.

| File | What |
|---|---|
| `sim/simulation-program.schema.json` | JSON Schema: the contract. Read it before writing a program. |
| `sim/program.mjs` | `validate`, `body` (prints the program as a managed object for go-c8y-cli; Node 18+, no dependencies) |
| `sim/programs/cartoner-c2155.json` | Example: indexing machine with segments, episodes, quality counters, noise |
| `sim/programs/kr1410-pick-place.json` | Example: robot pick and place with joint keyframes, a step signal (vacuum) and a disturbance episode |

## Workflow

1. **Gather the target.** Which device, and which widget data points must the program feed?
   The program's `fragment` and series `name`s must equal the widget's data points exactly
   (case-sensitive), or the model doesn't move and nothing warns. If the widget is configured,
   read its rig JSON (joint names, `type`, `period`, `snap`, `min`/`max`) and its data points.
   If not, choose the names and tell the user which to pick in the widget.
2. **Understand the machine.** Ask for what you can't infer: cycle time, the stations and their
   order, which motions are continuous vs. intermittent, typical process values and their units,
   reject rate, typical disturbances. Use real product facts only from the user or the maker's
   site; otherwise mark assumptions in `description`.
3. **Write the program** (rules below). Start the file with
   `"$schema": "../simulation-program.schema.json"` and save it as `sim/programs/<key>.json`.
4. **Validate** and fix until there are no errors; read every warning and fix it or state why it's fine:
   ```bash
   node sim/program.mjs validate sim/programs/<key>.json
   ```
5. **Upload** with go-c8y-cli (`c8y`). If a program with this key exists, delete it first (the
   second command; `c8y` asks before deleting):
   ```bash
   eval $(c8y sessions set)
   ```
   ```bash
   c8y inventory find --query "type eq 'c8y_SimulationProgram' and c8y_SimulationProgram.key eq '<key>'" | c8y inventory delete
   ```
   ```bash
   node sim/program.mjs body sim/programs/<key>.json | c8y inventory create --template "input.value"
   ```
   This writes to the tenant: say which tenant and get the user's go-ahead first. Without a
   terminal, the user can upload the file in the widget settings (Simulation program > Upload),
   which runs the same validator.
6. **Hook up the widget**: in its settings, Simulation = *On this device, live only* (real machines)
   or *On this device, stored* (demo devices only), Simulation program = the new key. Then press
   **Simulate** and watch it, or ask the user to. Never send a stored simulation to a real
   machine's device; on a real device use live only.

## Designing the program

**Cycle.** One repeating machine cycle in seconds. Choose it for the viewer, not the real
machine: the model gets one measurement per second at most, so a 0.4 s real cycle is unreadable.
Slow it down until every move lasts at least 2 s (10–15 s cycles for indexing machines, the real
time for robots) and say so in `description`.

**Groups.** One group = one measurement type/fragment sent every `every` seconds.
- `every` is at least 1 s (schema and RigSimulator), so each group sends at most one measurement
  per second. Put all series that are due together into one group: one measurement, not several.
- Motion that drives the 3D model: one group, `every` 1 s. The widget eases between values, but a
  move shorter than about 2 s is only sampled once or twice; the validator reports a periodic or
  handed-over joint that moves too far between two sends.
- Process values and KPIs: one group (or a few), `every` 5–60 s.
- The validator refuses more than 5 measurements/s for all groups and warns above 2/s. Stored,
  1.2/s is about 4,300 measurements per hour.

**Series kinds** (exactly one per series):

| Kind | Use for | Notes |
|---|---|---|
| `keyframes` | Robot joints, anything with a choreography in seconds | `t` from 0 to `cycle`, `v` same length. Make the last frame equal the first so the loop closes. `ease` false for constant-speed paths (gluing, welding). `step: true` for on/off signals (vacuum, gripper). |
| `segments` | Cam-like station motions over the cycle phase 0..1 | `[p0, p1, from, to]` moves, holding between them; sorted, no overlap. Add `false` as 5th item for constant speed (belts, rotors). `initial` = value before the first move. |
| `noise` | Temperatures, pressures, currents, power | `mean`, `amp` (random ± per send), `relax` (1 = no memory, 0.1–0.4 = slow drift). `during: {episode: target}` shifts it while an episode is active. |
| `metric` | Output and quality KPIs | `good`, `rejected` (counters), `rejectRate` (%), `rate` (cycles/min). Needs `quality`. |

**Cycle restarts.** A keyframe or segment value that ends the cycle higher than it starts jumps
back at the restart. That is only right in two cases; mark them so the validator checks them:
- `"wraps": "period"`: repeating motion that looks the same after the jump, e.g. a chain indexing
  one pitch per cycle (0 → 140 mm) or a rotor with 3 identical arms (0 → 120°). The rig joint
  needs `"period"` equal to the jump, and the value must move less than half of it per send (the
  validator checks; send more often or slow the move if not).
- `"wraps": "handover"`: a part that is handed on and reappears at its start, e.g. a product
  pushed into a carton. The rig joint needs a `"snap"` in the range the validator prints.
Any other jump is a bug: close the loop instead.

**Episodes and quality.** Episodes are disturbances (weak vacuum, jam, cold glue) with random
start, pause and duration. Tie their effects together so the dashboard tells a story: e.g. during
`weak_vacuum` the vacuum `noise` goes to its `during` value **and** `quality.during` raises the
reject probability. Keep base reject rates realistic (0.1–1 %).

**Names and units.** `type`, `fragment` and series names: letters, digits, `_`, starting with a
letter. Units: `deg` for rotary joints, `mm` for linear ones (the widget's rig expects these),
SI-style units for process values. Use `decimals` so values look like sensor readings.

## Checklist before upload
- Validator: no errors; every warning fixed or explained to the user.
- Fragment and series names match the widget's data points; units match the rig.
- Every `wraps` series has the matching rig `period` or `snap`.
- `description` says what is simulated, what is assumed and how much slower than real it runs.
- The user agreed to the upload and knows the tenant.
