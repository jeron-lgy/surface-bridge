"""Generate the original preview mesh with a Blender background cloth simulation."""
import bpy
import math
import struct
import sys
from pathlib import Path
from mathutils import Vector

if not bpy.app.background or "--factory-startup" not in sys.argv:
    raise RuntimeError("Use a separate --background --factory-startup process")
scene = bpy.context.scene
bpy.ops.mesh.primitive_uv_sphere_add(segments=64, ring_count=40, radius=.93, location=(4,0,0))
sphere = bpy.context.object
# A rounded, flat-topped form leaves a broad readable sample in the centre.
for vertex in sphere.data.vertices:
    vertex.co.x *= .83
    vertex.co.y *= .83
    vertex.co.z = math.copysign(.93*abs(vertex.co.z/.93)**.48,vertex.co.z)
sphere.data.update()
sphere.modifiers.new("Form", "COLLISION")
sphere.collision.cloth_friction = 14
n = 72
verts, faces = [], []
for j in range(n+1):
    for i in range(n+1):
        u,v = 2*i/n-1, 1-2*j/n
        taper = 1-.20*abs(v*u)**2
        x,y = 2.26*u*taper, 2.23*v*taper
        z = .025*math.cos(5*x+2*y)+.018*math.sin(7*y-2*x)
        z += .08*(u*u+v*v)*math.sin(9*math.atan2(y,x))
        verts.append((x,y,z))
        k = j*(n+1)+i
        if i and j: faces.append((k-n-2,k-1,k,k-n-1))
mesh = bpy.data.meshes.new("Surface Bridge fabric")
mesh.from_pydata(verts,[],faces)
mesh.update()
cloth = bpy.data.objects.new("Fabric",mesh)
scene.collection.objects.link(cloth)
cloth.location = (4.035, .023, 1.07)
mod=cloth.modifiers.new("Drape","CLOTH")
mod.settings.quality=6
mod.settings.mass=.26
mod.settings.bending_stiffness=1.4
mod.settings.air_damping=2
mod.collision_settings.use_self_collision=True
mod.collision_settings.self_distance_min=.009
mod.collision_settings.distance_min=.015
mod.collision_settings.collision_quality=3
for frame in range(1,35):
    scene.frame_set(frame)
    evaluated=cloth.evaluated_get(bpy.context.evaluated_depsgraph_get())
    if frame%12==0: print("frame",frame,flush=True)
points=[evaluated.matrix_world@v.co for v in evaluated.data.vertices]
assert len(points)==(n+1)**2
center=Vector([(min(p[i] for p in points)+max(p[i] for p in points))/2 for i in range(3)])
size=max((v-center).length for v in points)
target=Path(__file__).resolve().parents[1]/"eagle"/"vendor"/"drape.bin"
with target.open("wb") as out:
    for pt in points:
        x,y,z=(pt-center)*(32767/size)
        out.write(struct.pack("<hhh",round(x),round(z),round(-y)))
print(target,center,size)
