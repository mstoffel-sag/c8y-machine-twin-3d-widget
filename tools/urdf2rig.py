"""Convert a URDF robot description into the CAD robot widget's two inputs:

  * a GLB with one node per moving part (links joined by fixed joints are merged), and
  * the rig JSON (joint chain with absolute axes and pivots at zero pose).

URDF describes joints relative to their parent link and uses meters and radians. The widget
wants absolute pivots in the model frame and takes degrees (rotary) and, for linear joints,
the measured unit (mm by default). This script does that forward pass once, offline.

Supported: revolute, continuous and prismatic joints in a serial chain (fixed joints anywhere),
mesh visuals in STL (binary or ASCII) and OBJ, and box / cylinder / sphere primitives.
Other mesh formats (e.g. Collada .dae) load if the optional `trimesh` package is installed.
Branching trees: pass --tip to choose which chain to follow; other branches become fixed parts.

usage:
  python urdf2rig.py robot.urdf -o robot                          # writes robot.glb + robot.rig.json
  python urdf2rig.py robot.urdf -o robot --package-dir my_robot_description=/path/to/pkg
  python urdf2rig.py robot.urdf -o robot --tip tool0 --linear-unit mm
"""
import argparse
import json
import math
import os
import re
import struct
import sys
import xml.etree.ElementTree as ET

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # sibling modules, also under python -I
from glb_writer import write_glb  # noqa: E402

LINEAR_UNITS = {"m": 1.0, "mm": 0.001, "cm": 0.01}  # meters per measured unit


# ---------------------------------------------------------------- 4x4 transforms (row-major lists)

def mat_mul(a, b):
    return [[sum(a[i][k] * b[k][j] for k in range(4)) for j in range(4)] for i in range(4)]


def from_xyz_rpy(xyz, rpy):
    """URDF origin: rotation R = Rz(yaw) * Ry(pitch) * Rx(roll), then translation."""
    r, p, y = rpy
    cr, sr, cp, sp, cy, sy = math.cos(r), math.sin(r), math.cos(p), math.sin(p), math.cos(y), math.sin(y)
    rot = [[cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
           [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
           [-sp, cp * sr, cp * cr]]
    return [rot[0] + [xyz[0]], rot[1] + [xyz[1]], rot[2] + [xyz[2]], [0, 0, 0, 1]]


def apply(m, p):
    return [m[i][0] * p[0] + m[i][1] * p[1] + m[i][2] * p[2] + m[i][3] for i in range(3)]


def rotate(m, v):
    return [m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2] for i in range(3)]


IDENTITY = from_xyz_rpy([0, 0, 0], [0, 0, 0])


def parse_vec(text, default):
    return [float(x) for x in text.split()] if text else list(default)


def parse_origin(el):
    o = el.find("origin") if el is not None else None
    if o is None:
        return IDENTITY
    return from_xyz_rpy(parse_vec(o.get("xyz"), [0, 0, 0]), parse_vec(o.get("rpy"), [0, 0, 0]))


# ---------------------------------------------------------------- mesh loading

def load_stl(path):
    data = open(path, "rb").read()
    pos = []
    if len(data) >= 84 and len(data) == 84 + 50 * struct.unpack("<I", data[80:84])[0]:
        n = struct.unpack("<I", data[80:84])[0]
        for i in range(n):
            vals = struct.unpack_from("<12f", data, 84 + 50 * i)
            pos += vals[3:12]
    else:  # ASCII
        for line in data.decode("utf-8", "replace").splitlines():
            parts = line.split()
            if parts[:1] == ["vertex"]:
                pos += [float(v) for v in parts[1:4]]
    return pos, list(range(len(pos) // 3))


def load_obj(path):
    verts, pos, idx = [], [], []
    for line in open(path, encoding="utf-8", errors="replace"):
        parts = line.split()
        if not parts:
            continue
        if parts[0] == "v":
            verts.append([float(v) for v in parts[1:4]])
        elif parts[0] == "f":
            face = [int(p.split("/")[0]) for p in parts[1:]]
            face = [f - 1 if f > 0 else len(verts) + f for f in face]
            for k in range(1, len(face) - 1):  # triangle fan
                for v in (face[0], face[k], face[k + 1]):
                    pos += verts[v]
                    idx.append(len(idx))
    return pos, idx


def load_with_trimesh(path):
    try:
        import trimesh  # optional
    except ImportError:
        raise SystemExit(f"cannot read {path}: install the optional 'trimesh' package for this mesh format")
    mesh = trimesh.load(path, force="mesh")
    pos = [float(c) for v in mesh.vertices for c in v]
    idx = [int(i) for f in mesh.faces for i in f]
    return pos, idx


def primitive(geom):
    """Box / cylinder / sphere as triangle meshes in their local frame (URDF: cylinder along z)."""
    box, cyl, sph = geom.find("box"), geom.find("cylinder"), geom.find("sphere")
    pos, idx = [], []

    def quad(a, b, c, d):
        base = len(pos) // 3
        for p in (a, b, c, d):
            pos.extend(p)
        idx.extend([base, base + 1, base + 2, base, base + 2, base + 3])

    if box is not None:
        sx, sy, sz = [s / 2 for s in parse_vec(box.get("size"), [0.1, 0.1, 0.1])]
        c = [[x, y, z] for x in (-sx, sx) for y in (-sy, sy) for z in (-sz, sz)]
        for f in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
            quad(*(c[i] for i in f))
    elif cyl is not None:
        r, h, n = float(cyl.get("radius")), float(cyl.get("length")), 32
        for i in range(n):
            a0, a1 = 2 * math.pi * i / n, 2 * math.pi * (i + 1) / n
            p0, p1 = [r * math.cos(a0), r * math.sin(a0)], [r * math.cos(a1), r * math.sin(a1)]
            quad(p0 + [-h / 2], p1 + [-h / 2], p1 + [h / 2], p0 + [h / 2])
            for z, order in ((h / 2, (p0, p1)), (-h / 2, (p1, p0))):
                base = len(pos) // 3
                pos.extend([0, 0, z] + order[0] + [z] + order[1] + [z])
                idx.extend([base, base + 1, base + 2])
    elif sph is not None:
        r, n = float(sph.get("radius")), 16
        ring = lambda i, j: [r * math.sin(math.pi * i / n) * math.cos(2 * math.pi * j / n),
                             r * math.sin(math.pi * i / n) * math.sin(2 * math.pi * j / n),
                             r * math.cos(math.pi * i / n)]
        for i in range(n):
            for j in range(n):
                quad(ring(i, j), ring(i + 1, j), ring(i + 1, j + 1), ring(i, j + 1))
    return pos, idx


def resolve_mesh(filename, urdf_dir, packages):
    if filename.startswith("package://"):
        pkg, _, rest = filename[len("package://"):].partition("/")
        if pkg not in packages:
            raise SystemExit(f"mesh {filename}: pass --package-dir {pkg}=/path/to/{pkg}")
        return os.path.join(packages[pkg], rest)
    if filename.startswith("file://"):
        return filename[len("file://"):]
    return filename if os.path.isabs(filename) else os.path.join(urdf_dir, filename)


def load_visual(visual, urdf_dir, packages):
    geom = visual.find("geometry")
    mesh = geom.find("mesh") if geom is not None else None
    if mesh is not None:
        path = resolve_mesh(mesh.get("filename"), urdf_dir, packages)
        ext = os.path.splitext(path)[1].lower()
        pos, idx = load_stl(path) if ext == ".stl" else load_obj(path) if ext == ".obj" else load_with_trimesh(path)
        scale = parse_vec(mesh.get("scale"), [1, 1, 1])
        pos = [v * scale[k % 3] for k, v in enumerate(pos)]
        return pos, idx
    return primitive(geom) if geom is not None else ([], [])


# ---------------------------------------------------------------- URDF model

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("urdf")
    ap.add_argument("-o", "--output", required=True, help="output base name: writes <name>.glb and <name>.rig.json")
    ap.add_argument("--package-dir", action="append", default=[], help="resolve package://NAME/… as NAME=DIR (repeatable)")
    ap.add_argument("--tip", help="last link of the chain to drive (needed when the tree branches)")
    ap.add_argument("--linear-unit", choices=sorted(LINEAR_UNITS), default="mm",
                    help="unit of the measurements that drive prismatic joints (default mm)")
    ap.add_argument("--no-normals", action="store_true", help="leave normals to the widget (smaller file)")
    a = ap.parse_args()

    packages = dict(p.split("=", 1) for p in a.package_dir)
    root_el = ET.parse(a.urdf).getroot()
    urdf_dir = os.path.dirname(os.path.abspath(a.urdf))

    materials = {}
    for m in root_el.findall("material"):
        c = m.find("color")
        if c is not None:
            materials[m.get("name")] = parse_vec(c.get("rgba"), [0.8, 0.8, 0.8, 1])[:3]

    links = {l.get("name"): l for l in root_el.findall("link")}
    joints = []
    for j in root_el.findall("joint"):
        lim = j.find("limit")
        joints.append({
            "name": j.get("name"), "type": j.get("type"),
            "parent": j.find("parent").get("link"), "child": j.find("child").get("link"),
            "origin": parse_origin(j),
            "axis": parse_vec(j.find("axis").get("xyz") if j.find("axis") is not None else None, [1, 0, 0]),
            "lower": float(lim.get("lower")) if lim is not None and lim.get("lower") is not None else None,
            "upper": float(lim.get("upper")) if lim is not None and lim.get("upper") is not None else None,
            "mimic": j.find("mimic") is not None,
        })
    by_child = {j["child"]: j for j in joints}
    children = {}
    for j in joints:
        children.setdefault(j["parent"], []).append(j)
    roots = [n for n in links if n not in by_child]
    if len(roots) != 1:
        sys.exit(f"expected one root link, found {roots}")
    root = roots[0]

    # world transform of every link at zero pose
    world = {root: IDENTITY}
    order = [root]
    for name in order:
        for j in children.get(name, []):
            world[j["child"]] = mat_mul(world[name], j["origin"])
            order.append(j["child"])

    # the driven chain: root -> tip
    moving_types = {"revolute", "continuous", "prismatic"}
    leaves = [n for n in links if n not in children]
    if a.tip:
        tip = a.tip
    else:
        moving_leaves = []
        for leaf in leaves:
            n, depth = leaf, 0
            while n in by_child:
                depth += by_child[n]["type"] in moving_types
                n = by_child[n]["parent"]
            moving_leaves.append((depth, leaf))
        best = max(moving_leaves)[0]
        candidates = sorted(l for d, l in moving_leaves if d == best)
        driven_names = lambda leaf: tuple(j["name"] for j in chain_of(leaf, by_child) if j["type"] in moving_types)
        if len(candidates) > 1 and len({driven_names(c) for c in candidates}) > 1:
            sys.exit(f"the tree branches; choose the chain with --tip (candidates: {', '.join(candidates)})")
        tip = candidates[0]
    chain = chain_of(tip, by_child)  # joints root -> tip
    driven = [j for j in chain if j["type"] in moving_types and not j["mimic"]]
    if any(j["mimic"] for j in chain):
        print("note: mimic joints are treated as fixed", file=sys.stderr)

    # which driven joint each link rides on (index into driven, -1 = base)
    rides = {root: -1}
    for name in order[1:]:
        j = by_child[name]
        rides[name] = driven.index(j) if j in driven else rides[j["parent"]]

    # meshes per link, in world (model) coordinates, named so prefixes are unique
    nodes, part_names = [], {i: [] for i in range(-1, len(driven))}
    for i, name in enumerate(order):
        pos_all, idx_all, color = [], [], None
        for v in links[name].findall("visual"):
            pos, idx = load_visual(v, urdf_dir, packages)
            m = mat_mul(world[name], parse_origin(v))
            base = len(pos_all) // 3
            for k in range(0, len(pos), 3):
                pos_all += apply(m, pos[k:k + 3])
            idx_all += [base + t for t in idx]
            mat = v.find("material")
            if mat is not None and color is None:
                c = mat.find("color")
                color = parse_vec(c.get("rgba"), [0.8] * 4)[:3] if c is not None else materials.get(mat.get("name"))
        if not idx_all:
            continue
        node = f"L{i:02d}_" + re.sub(r"[^A-Za-z0-9_-]+", "_", name)
        nodes.append([node, pos_all, smooth_normals(pos_all, idx_all), idx_all, tuple(color or (0.85, 0.86, 0.87))])
        part_names[rides[name]].append(f"L{i:02d}_")

    # rig: absolute pivot and axis of every driven joint at zero pose (model units = meters)
    lin_scale = LINEAR_UNITS[a.linear_unit]
    rig_joints = []
    for k, j in enumerate(driven):
        frame = mat_mul(world[j["parent"]], j["origin"])
        axis = rotate(frame, j["axis"])
        n = math.sqrt(sum(c * c for c in axis)) or 1.0
        entry = {"name": j["name"], "axis": [round(c / n, 6) for c in axis],
                 "pivot": [round(c, 6) for c in apply(frame, [0, 0, 0])], "parts": part_names[k]}
        if j["type"] == "prismatic":
            entry["type"] = "linear"
            entry["scale"] = lin_scale
            if j["lower"] is not None:
                entry["min"] = round(j["lower"] / lin_scale, 4)
            if j["upper"] is not None:
                entry["max"] = round(j["upper"] / lin_scale, 4)
        elif j["type"] == "revolute":
            if j["lower"] is not None:
                entry["min"] = round(math.degrees(j["lower"]), 4)
            if j["upper"] is not None:
                entry["max"] = round(math.degrees(j["upper"]), 4)
        rig_joints.append(entry)

    tip_frame = world[tip]
    rig = {"name": root_el.get("name", "robot"), "unit": 1.0, "up": "z", "base": part_names[-1],
           "joints": rig_joints, "tcp": [round(c, 6) for c in apply(tip_frame, [0, 0, 0])]}

    os.makedirs(os.path.dirname(os.path.abspath(a.output)), exist_ok=True)
    write_glb(a.output + ".glb", nodes, {"source": os.path.basename(a.urdf), "frame": "urdf-root"},
              normals=not a.no_normals, generator="c8y-robot-widget urdf2rig")
    json.dump(rig, open(a.output + ".rig.json", "w"), indent=2)
    print(f"robot {rig['name']}: {len(driven)} driven joints ({', '.join(j['name'] for j in driven)}), tip {tip}")
    print(f"wrote {a.output}.glb ({len(nodes)} parts) and {a.output}.rig.json")


def chain_of(tip, by_child):
    chain, n = [], tip
    while n in by_child:
        chain.append(by_child[n])
        n = by_child[n]["parent"]
    return list(reversed(chain))


def smooth_normals(pos, idx):
    nrm = [0.0] * len(pos)
    for t in range(0, len(idx), 3):
        a, b, c = idx[t], idx[t + 1], idx[t + 2]
        ax, ay, az = pos[3 * a:3 * a + 3]
        u = [pos[3 * b + i] - (ax, ay, az)[i] for i in range(3)]
        v = [pos[3 * c + i] - (ax, ay, az)[i] for i in range(3)]
        n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
        for vi in (a, b, c):
            for i in range(3):
                nrm[3 * vi + i] += n[i]
    for k in range(0, len(nrm), 3):
        l = math.sqrt(nrm[k] ** 2 + nrm[k + 1] ** 2 + nrm[k + 2] ** 2) or 1.0
        nrm[k], nrm[k + 1], nrm[k + 2] = nrm[k] / l, nrm[k + 1] / l, nrm[k + 2] / l
    return nrm


if __name__ == "__main__":
    main()
