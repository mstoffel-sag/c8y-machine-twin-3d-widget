"""Minimal, dependency-free GLB writer and reader shared by the converters in tools/.

A node is (name, positions, normals, indices, color): flat float lists (x, y, z, …), a flat index
list (three per triangle) and an RGB or RGBA tuple in 0..1 (alpha < 1 makes a blended, see-through material). normals may be empty when normals=False.
"""
import json
import struct


def write_glb(path, nodes, meta, normals=True, generator="c8y-robot-widget tools"):
    """nodes: list of (name, positions, normals, indices, color). normals=False leaves them to the viewer."""
    bin_parts, buffer_views, accessors, meshes, gl_nodes, materials = [], [], [], [], [], []
    offset = 0

    def add_view(data, target):
        nonlocal offset
        pad = (-len(data)) % 4
        bin_parts.append(data + b"\x00" * pad)
        buffer_views.append({"buffer": 0, "byteOffset": offset, "byteLength": len(data), "target": target})
        offset += len(data) + pad
        return len(buffer_views) - 1

    for i, (name, pos, nrm, idx, color) in enumerate(nodes):
        n = len(pos) // 3
        mins = [min(pos[a::3]) for a in range(3)]
        maxs = [max(pos[a::3]) for a in range(3)]
        attrs = {"POSITION": len(accessors)}
        accessors.append({"bufferView": add_view(struct.pack(f"<{len(pos)}f", *pos), 34962),
                          "componentType": 5126, "count": n, "type": "VEC3", "min": mins, "max": maxs})
        if normals:
            attrs["NORMAL"] = len(accessors)
            accessors.append({"bufferView": add_view(struct.pack(f"<{len(nrm)}f", *nrm), 34962),
                              "componentType": 5126, "count": n, "type": "VEC3"})
        small = n < 65536  # 16-bit indices where they fit
        idx_acc = len(accessors)
        accessors.append({"bufferView": add_view(struct.pack(f"<{len(idx)}{'H' if small else 'I'}", *idx), 34963),
                          "componentType": 5123 if small else 5125, "count": len(idx), "type": "SCALAR"})
        rgba = list(color) + [1.0] * (4 - len(color))
        mat = {"name": name, "pbrMetallicRoughness": {"baseColorFactor": rgba,
                                                      "metallicFactor": 0.1, "roughnessFactor": 0.5}}
        if rgba[3] < 1:
            mat["alphaMode"] = "BLEND"
            mat["doubleSided"] = True
        materials.append(mat)
        meshes.append({"name": name, "primitives": [{"attributes": attrs, "indices": idx_acc, "material": i}]})
        gl_nodes.append({"name": name, "mesh": i})

    gltf = {"asset": {"version": "2.0", "generator": generator},
            "scene": 0, "scenes": [{"nodes": list(range(len(gl_nodes)))}],
            "nodes": gl_nodes, "meshes": meshes, "materials": materials,
            "accessors": accessors, "bufferViews": buffer_views,
            "buffers": [{"byteLength": offset}], "extras": meta}
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((-len(js)) % 4)
    blob = b"".join(bin_parts)
    with open(path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)))
        f.write(struct.pack("<II", len(js), 0x4E4F534A) + js)
        f.write(struct.pack("<II", len(blob), 0x004E4942) + blob)


def read_glb(path):
    """Returns (gltf_json, binary_chunk) of a GLB file."""
    data = open(path, "rb").read()
    jlen = struct.unpack("<I", data[12:16])[0]
    gltf = json.loads(data[20:20 + jlen])
    blen = struct.unpack("<I", data[20 + jlen:24 + jlen])[0]
    return gltf, data[28 + jlen:28 + jlen + blen]


def read_glb_nodes(path):
    """Yields (name, positions, indices) per mesh node of a GLB written by write_glb."""
    gltf, blob = read_glb(path)
    def accessor(i):
        a = gltf["accessors"][i]
        v = gltf["bufferViews"][a["bufferView"]]
        fmt = {5126: "f", 5125: "I", 5123: "H"}[a["componentType"]]
        n = a["count"] * (3 if a["type"] == "VEC3" else 1)
        return list(struct.unpack_from(f"<{n}{fmt}", blob, v.get("byteOffset", 0)))
    for node in gltf["nodes"]:
        prim = gltf["meshes"][node["mesh"]]["primitives"][0]
        yield node["name"], accessor(prim["attributes"]["POSITION"]), accessor(prim["indices"])
