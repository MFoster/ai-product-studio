---
name: parametric-cad-handoff
description: Carry dimension-driven features from editable parametric source into Blender without letting visual edits redefine a mating interface.
---

## Use this skill when

A dimension controls acceptance, or a product combines a precision core with a sculpted or procedural exterior. Purely decorative work does not require a CAD dependency.

## Required inputs

Identify the source revision, target part names, units, origin, axes, and critical measurements. For each target record its nominal value, tolerance, and provenance. Label image-derived estimates as assumptions; do not invent a tolerance to turn an estimate into a pass.

## Workflow

1. Choose one editable authority per feature. Keep holes, datums and mating faces in the parametric recipe; use Blender for silhouette, surface detail and visual composition. Record the CAD tool/version, parameters and rebuild command when using external CAD. APS does not install or run that backend for you.
2. Rebuild a baseline. Measure the critical features on that revision before tessellation. Record export units, tessellation settings and component names; keep the editable source, not just its STL. In Blender inspect scene units, active mode, object names and transforms before importing into a separate working collection.
3. Verify the handoff with a known span and an asymmetric landmark (for example a mounting hole measured from the left datum). Protect mating faces from remesh, bevel and procedural decoration. Keep modifier stacks editable; inspect their evaluated results without overwriting the master.
4. Compare before/after views from the same camera for silhouette and detail. Separately re-import the printable export and remeasure critical features. For example, an unchanged bounding box does not prove a bore retained its diameter or location.

## Quality gates

Record nominal, actual, tolerance and artifact revision per interface. Block dimensional acceptance on a missing tolerance, a missing measurement or an out-of-range feature. Route topology issues to `mesh-printability-audit` and unproven clearances to `fit-tolerance-engineering`.

## Output contract

Hand off source and build parameters, feature ownership, export settings, measured results, matched review views and unresolved blockers. Follow the current APS workflow gates; an external CAD file does not by itself satisfy the Blender source gate.

## Do not claim

A render is visual evidence only. CAD measurements do not establish exported mesh integrity, slicer behavior, load capacity or physical fit.

## Design references

Original APS guidance informed by [text-to-cad's parametric modeling workflow](https://github.com/earthtojake/text-to-cad/tree/93bdb1a43b705e9964408848d7f11b94f421b433/skills/cad) and [blender-skills' visual QA workflow](https://github.com/arjun988/blender-skills/tree/904f095d8f36a6e72adaebb08d07f884a074743d/.claude/skills/qa-review). Neither plugin is required.
