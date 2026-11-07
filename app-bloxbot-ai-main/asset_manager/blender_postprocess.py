from __future__ import annotations

import sys
from pathlib import Path

import bpy


def main() -> None:
    try:
        separator = sys.argv.index("--")
        source, output = sys.argv[separator + 1 : separator + 3]
        texture_path = sys.argv[separator + 3] if len(sys.argv) > separator + 3 else None
    except (ValueError, IndexError):
        raise SystemExit("Expected: -- input.obj output.glb [texture.png]")

    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    bpy.ops.wm.obj_import(filepath=source)
    meshes = [item for item in bpy.context.scene.objects if item.type == "MESH"]
    if not meshes:
        raise SystemExit("The input OBJ contains no importable mesh.")
    for obj in meshes:
        if obj.data.uv_layers:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(island_margin=0.02)
        bpy.ops.object.mode_set(mode="OBJECT")
    if texture_path:
        image_path = Path(texture_path)
        if not image_path.is_file():
            raise SystemExit(f"Texture file does not exist: {image_path}")
        image = bpy.data.images.load(str(image_path), check_existing=True)
        image.pack()
        material = bpy.data.materials.new(name="TripoSR Baked Material")
        material.use_nodes = True
        nodes = material.node_tree.nodes
        shader = nodes.get("Principled BSDF")
        if shader is None:
            raise SystemExit("Blender did not provide a Principled BSDF node.")
        texture = nodes.new("ShaderNodeTexImage")
        texture.image = image
        material.node_tree.links.new(texture.outputs["Color"], shader.inputs["Base Color"])
        for obj in meshes:
            obj.data.materials.clear()
            obj.data.materials.append(material)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.ops.export_scene.gltf(filepath=output, export_format="GLB", use_selection=True)


if __name__ == "__main__":
    main()
