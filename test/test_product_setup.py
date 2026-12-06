"""Run the SDK against a real modifier stack when Blender is available."""

import json
import os
import shutil
import struct
import subprocess
from pathlib import Path

import pytest

SDK = Path(__file__).resolve().parents[1] / "template/blender/product_setup.py"


def test_evaluated_topology_and_stl_dimensions_agree(tmp_path):
    blender = os.environ.get("BLENDER_BIN") or shutil.which("blender")
    if not blender:
        pytest.skip("Set BLENDER_BIN to run the Blender integration test")
    script = f"""
import bpy, runpy
from pathlib import Path
sdk = runpy.run_path({str(SDK)!r})
bpy.ops.wm.read_factory_settings(use_empty=True)
sdk['configure_millimeters']()
bpy.context.scene.unit_settings.scale_length = 0.01
bpy.ops.mesh.primitive_plane_add(size=2)
shell = bpy.context.object.modifiers.new('Shell', 'SOLIDIFY')
shell.thickness = 0.2
shell.show_render = False
dest = Path({str(tmp_path)!r})
sdk['validate_scene'](dest / 'report.json')
sdk['export_mesh_objects'](dest)
"""
    subprocess.run(
        [blender, "-b", "--factory-startup", "--python-exit-code", "1", "--python-expr", script],
        check=True,
        timeout=90,
    )
    (report,) = json.loads((tmp_path / "report.json").read_text())
    assert report["non_manifold_edges"] == 0
    assert report["dimensions_mm"] == pytest.approx([20, 20, 2])
    stl = (tmp_path / "Plane.stl").read_bytes()
    points = [
        vertex
        for face in struct.iter_unpack("<12fH", stl[84:])
        for vertex in (face[3:6], face[6:9], face[9:12])
    ]
    spans = [max(axis) - min(axis) for axis in zip(*points, strict=True)]
    assert spans == pytest.approx(report["dimensions_mm"])
