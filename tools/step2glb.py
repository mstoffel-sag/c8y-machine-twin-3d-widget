"""Convert one (sub)assembly of a STEP file into a GLB for the CAD robot widget.

Every direct child of the chosen assembly becomes one named, rigid mesh node in the GLB,
in the assembly's own coordinate frame (units as in the STEP, usually mm). The widget's
rig JSON then says which nodes move with which joint.

It also prints, per part, the bounding box and the largest cylindrical faces, which are
good candidates for joint axes when you write the rig JSON.

Needs OpenCascade's Python bindings:  pip install cadquery-ocp

usage:
  python step2glb.py model.step --list                       # print the assembly tree
  python step2glb.py model.step --assembly "arm_edge_1410.*\\(2\\)" -o robot.glb \
      [--shift-to-base] [--deflection 0.4]
"""
import argparse
import json
import math
import re
import struct
import sys

import os

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # sibling modules, also under python -I
from glb_writer import write_glb  # noqa: E402
from OCP.BRep import BRep_Tool
from OCP.BRepAdaptor import BRepAdaptor_Surface
from OCP.BRepGProp import BRepGProp
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.GeomAbs import GeomAbs_Cylinder
from OCP.GProp import GProp_GProps
from OCP.gp import gp_Ax1, gp_Dir, gp_Pnt, gp_Trsf, gp_Vec
from OCP.IFSelect import IFSelect_RetDone
from OCP.STEPCAFControl import STEPCAFControl_Reader
from OCP.TCollection import TCollection_ExtendedString
from OCP.TDataStd import TDataStd_Name
from OCP.TDF import TDF_Label
from OCP.TDocStd import TDocStd_Document
from OCP.TopAbs import TopAbs_FACE, TopAbs_REVERSED
from OCP.TopExp import TopExp_Explorer
from OCP.TopLoc import TopLoc_Location
from OCP.TopoDS import TopoDS
from OCP.XCAFDoc import XCAFDoc_DocumentTool, XCAFDoc_ShapeTool
from OCP.collections import Sequence_TDF_Label


def name_of(label):
    attr = TDataStd_Name()
    return attr.Get().ToExtString() if label.FindAttribute(TDataStd_Name.GetID_s(), attr) else "?"


def resolve(label):
    """Return (definition label, local location) for a component or a definition label."""
    if XCAFDoc_ShapeTool.IsReference_s(label):
        ref = TDF_Label()
        XCAFDoc_ShapeTool.GetReferredShape_s(label, ref)
        return ref, XCAFDoc_ShapeTool.GetLocation_s(label)
    return label, TopLoc_Location()


def children(label):
    comps = Sequence_TDF_Label()
    if XCAFDoc_ShapeTool.IsAssembly_s(label):
        XCAFDoc_ShapeTool.GetComponents_s(label, comps, False)
    return [comps.Value(i) for i in range(1, comps.Length() + 1)]


def walk(label, depth, out):
    d, _ = resolve(label)
    out.append((depth, name_of(d), len(children(d))))
    for c in children(d):
        walk(c, depth + 1, out)


def find(label, rx):
    d, _ = resolve(label)
    if rx.search(name_of(d)) and children(d):
        return d
    for c in children(d):
        hit = find(c, rx)
        if hit is not None:
            return hit
    return None


def node_name(i, name):
    base = re.sub(r"\.(step|stp)$", "", name, flags=re.I)
    return f"p{i:02d}_" + re.sub(r"[^A-Za-z0-9_-]+", "_", base).strip("_")[:60]


def tessellate(shape, deflection, angular=0.35):
    BRepMesh_IncrementalMesh(shape, deflection, False, angular, True)
    pos, nrm, idx = [], [], []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = TopoDS.Face(exp.Current())
        floc = TopLoc_Location()
        tri = BRep_Tool.Triangulation_s(face, floc)
        if tri is not None:
            trsf = floc.Transformation()
            base = len(pos) // 3
            for k in range(1, tri.NbNodes() + 1):
                p = tri.Node(k).Transformed(trsf)
                pos += [p.X(), p.Y(), p.Z()]
                nrm += [0.0, 0.0, 0.0]
            rev = face.Orientation() == TopAbs_REVERSED
            for k in range(1, tri.NbTriangles() + 1):
                a, b, c = tri.Triangle(k).Get()
                t = (base + a - 1, base + c - 1, base + b - 1) if rev else (base + a - 1, base + b - 1, base + c - 1)
                idx += t
                # accumulate face normal per face-local vertices (smooth within a face only)
                ax, ay, az = pos[3 * t[0]: 3 * t[0] + 3]
                bx, by, bz = pos[3 * t[1]: 3 * t[1] + 3]
                cx, cy, cz = pos[3 * t[2]: 3 * t[2] + 3]
                ux, uy, uz = bx - ax, by - ay, bz - az
                vx, vy, vz = cx - ax, cy - ay, cz - az
                nx, ny, nz = uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx
                for v in t:
                    nrm[3 * v] += nx
                    nrm[3 * v + 1] += ny
                    nrm[3 * v + 2] += nz
        exp.Next()
    for v in range(0, len(nrm), 3):
        l = math.sqrt(nrm[v] ** 2 + nrm[v + 1] ** 2 + nrm[v + 2] ** 2) or 1.0
        nrm[v] /= l
        nrm[v + 1] /= l
        nrm[v + 2] /= l
    return pos, nrm, idx


def cylinders(shape, min_r=15):
    out = []
    exp = TopExp_Explorer(shape, TopAbs_FACE)
    while exp.More():
        face = TopoDS.Face(exp.Current())
        surf = BRepAdaptor_Surface(face, True)
        if surf.GetType() == GeomAbs_Cylinder and surf.Cylinder().Radius() >= min_r:
            c = surf.Cylinder()
            props = GProp_GProps()
            BRepGProp.SurfaceProperties_s(face, props)
            d, p = c.Axis().Direction(), c.Axis().Location()
            out.append((props.Mass(), c.Radius(), (d.X(), d.Y(), d.Z()), (p.X(), p.Y(), p.Z())))
        exp.Next()
    return sorted(out, reverse=True)


PALETTE = [(0.62, 0.66, 0.72), (0.80, 0.80, 0.78), (0.42, 0.46, 0.52), (0.55, 0.60, 0.66), (0.70, 0.72, 0.74)]


def export_whole(roots, robot_asm, a):
    """Whole model, world coordinates. Robot parts p00_…, --separate parts s_…, --mount parts t_…,
    the rest c_… per component."""
    seps = [re.compile(s, re.I) for s in a.separate]
    mounts = [re.compile(s, re.I) for s in a.mount]
    mount_loc = TopLoc_Location(mount_transform(a)) if mounts else None
    nodes, counter = [], {"c": 0}
    robot_loc = {}

    def contains(label, pred):
        d, _ = resolve(label)
        return pred(d) or any(contains(k, pred) for k in children(d))

    is_robot = lambda d: d.IsEqual(robot_asm)
    is_sep = lambda d: any(rx.search(name_of(d)) for rx in seps)
    is_mount = lambda d: any(rx.search(name_of(d)) for rx in mounts)
    clean = lambda d: re.sub(r"[^A-Za-z0-9_-]+", "_", re.sub(r"\.(step|stp)$", "", name_of(d), flags=re.I))

    def emit(name, shape, color):
        pos, nrm, idx = tessellate(shape, a.deflection, a.angular)
        if idx:
            nodes.append([name, pos, nrm, idx, color])
            mn = [min(pos[k::3]) for k in range(3)]
            mx = [max(pos[k::3]) for k in range(3)]
            print(f"{name[:70]:70s} tris {len(idx) // 3:7d}  min ({mn[0]:.0f}, {mn[1]:.0f}, {mn[2]:.0f})  max ({mx[0]:.0f}, {mx[1]:.0f}, {mx[2]:.0f})")

    def visit(label, loc):
        d, l = resolve(label)
        loc = loc.Multiplied(l)
        if is_robot(d):
            robot_loc["loc"] = loc
            for i, part in enumerate(children(d)):
                pd, pl = resolve(part)
                emit(node_name(i, name_of(pd)), XCAFDoc_ShapeTool.GetShape_s(pd).Moved(loc.Multiplied(pl)), (0.93, 0.93, 0.92))
            return
        if is_mount(d):
            # loose tool parts: moved from where they lie in the file onto the robot flange
            emit("t_" + clean(d)[:60], XCAFDoc_ShapeTool.GetShape_s(d).Moved(loc).Moved(mount_loc), (0.2, 0.45, 0.8))
            return
        if is_sep(d):
            emit("s_" + re.sub(r"[^A-Za-z0-9_-]+", "_", re.sub(r"\.(step|stp)$", "", name_of(d), flags=re.I))[:60],
                 XCAFDoc_ShapeTool.GetShape_s(d).Moved(loc), (0.55, 0.58, 0.62))
            return
        kids = children(d)
        if kids and any(contains(k, lambda x: is_robot(x) or is_sep(x) or is_mount(x)) for k in kids):
            for k in kids:
                visit(k, loc)
            return
        i = counter["c"]
        counter["c"] += 1
        emit(f"c{i:03d}_" + re.sub(r"[^A-Za-z0-9_-]+", "_", re.sub(r"\.(step|stp)$", "", name_of(d), flags=re.I))[:56],
             XCAFDoc_ShapeTool.GetShape_s(d).Moved(loc), PALETTE[i % len(PALETTE)])

    for r in roots:
        visit(r, TopLoc_Location())

    meta = {"source": a.step.split("/")[-1], "assembly": name_of(robot_asm), "frame": "world"}
    if "loc" in robot_loc:
        t = robot_loc["loc"].Transformation()
        m = [[t.Value(r, c) for c in range(1, 5)] for r in range(1, 4)]
        meta["robotToWorld"] = m
        print("robot assembly -> world (3x4, model units):")
        for row in m:
            print("   " + "  ".join(f"{v:10.4f}" for v in row))
    write_glb(a.output, nodes, meta, normals=not a.no_normals)
    print(f"wrote {a.output}: {len(nodes)} nodes, {sum(len(n[3]) // 3 for n in nodes)} triangles")


def parse_vec(text, n, what):
    v = [float(x) for x in text.split(",")]
    if len(v) != n:
        sys.exit(f"{what} needs {n} comma-separated numbers, got {text!r}")
    return v


def mount_transform(a):
    """p' = R (p - from) + to, R = rotation about an axis through the origin."""
    ax, ay, az, deg = parse_vec(a.mount_rotate, 4, "--mount-rotate")
    src = parse_vec(a.mount_from, 3, "--mount-from")
    dst = parse_vec(a.mount_to, 3, "--mount-to")
    t1, rot, t2 = gp_Trsf(), gp_Trsf(), gp_Trsf()
    t1.SetTranslation(gp_Vec(-src[0], -src[1], -src[2]))
    rot.SetRotation(gp_Ax1(gp_Pnt(0, 0, 0), gp_Dir(ax, ay, az)), math.radians(deg))
    t2.SetTranslation(gp_Vec(*dst))
    return t2.Multiplied(rot.Multiplied(t1))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("step")
    ap.add_argument("--list", action="store_true", help="print the assembly tree and exit")
    ap.add_argument("--assembly", help="regex for the assembly whose children become the parts")
    ap.add_argument("-o", "--output", default="model.glb")
    ap.add_argument("--shift-to-base", action="store_true",
                    help="move the model so the lowest point of the first part sits at z=0, centered on x/y=0 is kept")
    ap.add_argument("--deflection", type=float, default=0.4, help="mesh tolerance in model units (smaller = finer)")
    ap.add_argument("--angular", type=float, default=0.35, help="angular mesh tolerance in radians (larger = coarser curves)")
    ap.add_argument("--no-normals", action="store_true",
                    help="leave vertex normals out (about 40%% smaller); the widget computes them on load")
    ap.add_argument("--whole", action="store_true",
                    help="export the whole model in world coordinates: the --assembly's children become p00_, p01_, …; "
                         "--separate matches become s_<name>; everything else is grouped per component as c_<name>")
    ap.add_argument("--separate", action="append", default=[],
                    help="regex for components to keep as their own node in --whole mode (repeatable), e.g. moving carriages")
    ap.add_argument("--mount", action="append", default=[],
                    help="regex for loose tool parts (e.g. a gripper modeled beside the robot) to move onto the flange "
                         "in --whole mode (repeatable); they become t_<name>. Placed with --mount-rotate/-from/-to")
    ap.add_argument("--mount-rotate", default="1,0,0,0", metavar="AX,AY,AZ,DEG",
                    help="rotation of the mounted parts about an axis through the origin")
    ap.add_argument("--mount-from", default="0,0,0", metavar="X,Y,Z",
                    help="point on the mounted parts (e.g. the center of their mounting face) as it lies in the file")
    ap.add_argument("--mount-to", default="0,0,0", metavar="X,Y,Z",
                    help="where that point goes (e.g. the center of the flange face, world coordinates)")
    a = ap.parse_args()

    doc = TDocStd_Document(TCollection_ExtendedString("doc"))
    reader = STEPCAFControl_Reader()
    reader.SetNameMode(True)
    if reader.ReadFile(a.step) != IFSelect_RetDone:
        sys.exit("could not read " + a.step)
    reader.Transfer(doc)
    st = XCAFDoc_DocumentTool.ShapeTool_s(doc.Main())
    roots = Sequence_TDF_Label()
    st.GetFreeShapes(roots)
    roots = [roots.Value(i) for i in range(1, roots.Length() + 1)]

    if a.list or not a.assembly:
        rows = []
        for r in roots:
            walk(r, 0, rows)
        for depth, name, n in rows:
            print(f"{'  ' * depth}{name}" + (f"   [{n} parts]" if n else ""))
        return

    rx = re.compile(a.assembly, re.I)
    asm = next((h for h in (find(r, rx) for r in roots) if h is not None), None)
    if asm is None:
        sys.exit(f"no assembly matching {a.assembly!r}")

    if a.whole:
        export_whole(roots, asm, a)
        return

    nodes = []
    for i, comp in enumerate(children(asm)):
        d, loc = resolve(comp)
        name = name_of(d)
        shape = XCAFDoc_ShapeTool.GetShape_s(d).Moved(loc)
        pos, nrm, idx = tessellate(shape, a.deflection, a.angular)
        nn = node_name(i, name)
        mn = [min(pos[k::3]) for k in range(3)]
        mx = [max(pos[k::3]) for k in range(3)]
        print(f"{nn}\n   bbox  min ({mn[0]:.1f}, {mn[1]:.1f}, {mn[2]:.1f})  max ({mx[0]:.1f}, {mx[1]:.1f}, {mx[2]:.1f})  tris {len(idx) // 3}")
        for area, r, dvec, p in cylinders(shape)[:4]:
            print(f"   cylinder r={r:.1f}  axis dir ({dvec[0]:.2f}, {dvec[1]:.2f}, {dvec[2]:.2f})"
                  f"  through ({p[0]:.1f}, {p[1]:.1f}, {p[2]:.1f})  area {area:.0f}")
        nodes.append([nn, pos, nrm, idx, (0.93, 0.93, 0.92)])

    shift = [0.0, 0.0, 0.0]
    if a.shift_to_base and nodes:
        shift[2] = -min(nodes[0][1][2::3])
        for n in nodes:
            n[1] = [v + shift[k % 3] for k, v in enumerate(n[1])]
        print(f"shifted z by {shift[2]:.2f} (first part now starts at z=0)")

    write_glb(a.output, nodes, {"source": a.step.split("/")[-1], "assembly": name_of(asm), "shift": shift},
              normals=not a.no_normals)
    print(f"wrote {a.output}: {len(nodes)} parts")


if __name__ == "__main__":
    main()
