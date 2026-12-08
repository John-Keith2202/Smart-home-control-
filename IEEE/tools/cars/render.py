# ES-Wagen Homes: renders the two cars in the carport for the outside view (app/js/exterior.js).
#
#   blender -b -P tools/cars/render.py -- --left <model> --right <model> --out <dir> [--ppu 300] [--samples 96]
#
# A model is a .glb / .gltf / .fbx, or the .zip Sketchfab gives you. Without one, a block of the right size stands in
# (to check the camera lines up). The camera is the drawing's camera (exterior.js: CAM, F), so the picture
# drops straight into the drawing over the rectangle RECT (drawing units). Shadows on the ground come from a
# shadow catcher; the background is transparent. Writes <out>/cars.png and <out>/cars-info.json (what was
# found in each model: its materials, which one was taken as the paint).
import bpy, sys, os, math, json, zipfile, tempfile, glob
from mathutils import Vector

# ---- the drawing's camera and the picture's place in it: keep in step with exterior.js
CAM = (5.2, 1.3, 13.0)          # metres; x right, y up, z towards the camera
F = 10.0                        # drawing units per metre at 1 m from the camera
RECT = (-4.1, -0.95, 4.7, 2.15)  # x, y, w, h in drawing units: the carport's floor and the two cars
# the cars, by bay: x of the centre, z of the front bumper, length to scale the model to (m); paint (linear
# RGB) only to repaint a model, None keeps its own (the user chose a red BMW M4 and a black Toyota Fortuner)
CARS = {
    'left':  {'x': 1.72, 'front': 0.55, 'length': 4.80, 'paint': None},
    'right': {'x': 4.33, 'front': -0.15, 'length': 4.80, 'paint': None},
}

args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
opt = {'left': None, 'right': None, 'out': '.', 'ppu': '300', 'samples': '96', 'hdri': None, 'flip_left': '0', 'flip_right': '0'}
for i in range(0, len(args) - 1, 2):
    opt[args[i].lstrip('-').replace('-', '_')] = args[i + 1]

B = lambda x, y, z: Vector((x, -z, y))      # drawing metres → Blender (z up)

# ---- an empty scene
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
info = {}

def new_objects(before):
    return [o for o in bpy.data.objects if o.name not in before]

def load(path, key):
    """Import a model; return its objects. A Sketchfab zip is unpacked first."""
    if path and path.lower().endswith('.zip'):
        d = tempfile.mkdtemp(prefix=f'car-{key}-')
        zipfile.ZipFile(path).extractall(d)
        found = [f for ext in ('glb', 'gltf', 'fbx') for f in glob.glob(os.path.join(d, '**', f'*.{ext}'), recursive=True)]
        if not found:
            raise SystemExit(f'{path}: no .glb, .gltf or .fbx inside')
        path = found[0]
    before = {o.name for o in bpy.data.objects}
    if path:
        if path.lower().endswith('.fbx'):          # Sketchfab's "original format" download
            bpy.ops.import_scene.fbx(filepath=path)
            # its textures sit in a folder beside it: let Blender find them there
            bpy.ops.file.find_missing_files(directory=os.path.dirname(os.path.dirname(path)))
        else:
            bpy.ops.import_scene.gltf(filepath=path)
        objs = new_objects(before)
        for o in [o for o in objs if o.type in ('LIGHT', 'CAMERA') or (o.type == 'MESH' and 'plane' in o.name.lower())]:
            bpy.data.objects.remove(o)               # its own lights, cameras and ground-shadow plane
        objs = new_objects(before)
        if path.lower().endswith('.fbx'):
            fix_materials(objs)                      # glTF materials are already right
        return objs
    # stand-in: a bevelled block the size of a car
    c = CARS[key]
    bpy.ops.mesh.primitive_cube_add(size=1)
    o = bpy.context.active_object
    o.scale = (1.85, c['length'], 1.45)
    bpy.ops.object.transform_apply(scale=True)
    o.location.z = 0.725
    m = o.modifiers.new('bevel', 'BEVEL'); m.width = 0.18; m.segments = 4
    mat = bpy.data.materials.new('stand-in paint'); mat.use_nodes = True
    o.data.materials.append(mat)
    return [o]

def fix_materials(objs):
    """FBX materials come in flat: glass, chrome, rims, tyres set by their names."""
    for m in {s.material for o in objs if o.type == 'MESH' for s in o.material_slots if s.material}:
        b = next((n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED'), None) if m.node_tree else None
        if not b: continue
        n = m.name.lower()
        def put(k, v):
            if k in b.inputs:
                for l in list(b.inputs[k].links): m.node_tree.links.remove(l)
                b.inputs[k].default_value = v
        if 'glass' in n or 'window' in n:
            put('Base Color', (0.02, 0.025, 0.03, 1)); put('Roughness', 0.02); put('Metallic', 0.0)
            if 'Transmission Weight' in b.inputs and 'head' in n: put('Transmission Weight', 1.0)
        elif 'chrome' in n:
            put('Base Color', (0.9, 0.9, 0.9, 1)); put('Metallic', 1.0); put('Roughness', 0.08)
        elif n.startswith('rim'):
            put('Metallic', 1.0); put('Roughness', 0.25)
        elif 'tire' in n or 'tyre' in n or 'black' in n:
            if not any(l for l in b.inputs['Base Color'].links): put('Base Color', (0.02, 0.02, 0.02, 1))
            put('Roughness', 0.6)

def world_box(objs):
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for o in objs:
        if o.type != 'MESH':
            continue
        for v in o.bound_box:
            w = o.matrix_world @ Vector(v)
            lo = Vector(map(min, lo, w)); hi = Vector(map(max, hi, w))
    return lo, hi

def face_area_by_material(objs):
    area = {}
    for o in objs:
        if o.type != 'MESH':
            continue
        s = sum(o.matrix_world.to_scale()) / 3
        for p in o.data.polygons:
            if p.material_index < len(o.material_slots) and o.material_slots[p.material_index].material:
                m = o.material_slots[p.material_index].material
                area[m.name] = area.get(m.name, 0) + p.area * s * s
    return area

def paint(objs, key):
    """Find the body paint and recolour it. By name first (paint, body…), else the biggest opaque material."""
    c = CARS[key]
    if c['paint'] is None:
        info[key] = {'paint': 'kept the model\'s own'}
        return
    area = face_area_by_material(objs)
    names = sorted(area, key=lambda n: -area[n])
    skip = ('glass', 'window', 'tire', 'tyre', 'rubber', 'chrome', 'light', 'lamp', 'interior', 'black', 'plastic', 'rim', 'wheel', 'mirror', 'plate', 'grill', 'logo', 'badge')
    byname = [n for n in names if any(k in n.lower() for k in ('paint', 'body', 'carpaint', 'exterior', 'color', 'colour')) and not any(k in n.lower() for k in skip)]
    pick = byname or [n for n in names if not any(k in n.lower() for k in skip)][:1] or names[:1]
    for n in pick:
        m = bpy.data.materials[n]
        m.use_nodes = True
        bsdf = next((nd for nd in m.node_tree.nodes if nd.type == 'BSDF_PRINCIPLED'), None)
        if not bsdf:
            continue
        for inp, val in (('Base Color', (*c['paint'], 1.0)), ('Metallic', c['metal']), ('Roughness', c['rough']), ('Coat Weight', 1.0), ('Coat Roughness', 0.05)):
            if inp in bsdf.inputs:
                for l in list(bsdf.inputs[inp].links):
                    m.node_tree.links.remove(l)
                bsdf.inputs[inp].default_value = val
    info[key] = {'materials': {n: round(area[n], 3) for n in names}, 'paint': pick}

def place(objs, key, flip):
    """Scale to the real length, turn so the car points at the camera, wheels on the ground, in its bay."""
    c = CARS[key]
    root = bpy.data.objects.new(f'car-{key}', None)
    scene.collection.objects.link(root)
    for o in objs:
        if o.parent is None:
            o.parent = root
    bpy.context.view_layer.update()
    lo, hi = world_box(objs)
    size = hi - lo
    if size.x > size.y:                       # lying along x: turn it to run along y
        root.rotation_euler.z += math.pi / 2
    if flip:
        root.rotation_euler.z += math.pi
    bpy.context.view_layer.update()
    lo, hi = world_box(objs)
    k = c['length'] / max(1e-6, (hi - lo).y)
    root.scale = (k, k, k)
    bpy.context.view_layer.update()
    lo, hi = world_box(objs)
    # front (the end nearest the camera) is Blender −y; drawing z = −y
    front = B(c['x'], 0, c['front'])
    root.location += Vector((front.x - (lo.x + hi.x) / 2, front.y - lo.y, -lo.z))
    bpy.context.view_layer.update()
    lo, hi = world_box(objs)
    info.setdefault(key, {})['size_m'] = [round(v, 2) for v in (hi - lo)]

for key in ('left', 'right'):
    objs = load(opt[key], key)
    paint(objs, key)
    place(objs, key, opt[f'flip_{key}'] == '1')

# ---- the ground: the carport floor (x 0.4–5.6 m, from its back wall to just past the slab's edge) catches
# the cars' shadows and is otherwise see-through, so no shadow spills past the column onto the lawn
bpy.ops.mesh.primitive_plane_add(size=1, location=(3.0, 1.5, 0))
ground = bpy.context.active_object; ground.scale = (5.2, 7.0, 1)
ground.is_shadow_catcher = True

# ---- light: an open sky (CC0 HDRI from Poly Haven), turned down a little: the cars stand under the slab
world = bpy.data.worlds.new('sky'); scene.world = world; world.use_nodes = True
nt = world.node_tree; bg = nt.nodes['Background']
if opt['hdri'] and os.path.exists(opt['hdri']):
    env = nt.nodes.new('ShaderNodeTexEnvironment'); env.image = bpy.data.images.load(opt['hdri'])
    mapping = nt.nodes.new('ShaderNodeMapping'); coord = nt.nodes.new('ShaderNodeTexCoord')
    # turn the sky so its sun is in front of the house, a little to the left: shadows fall back under the cars
    import numpy as np
    im = env.image; wpx, hpx = im.size
    px = np.array(im.pixels[:], dtype=np.float32).reshape(hpx, wpx, 4)[..., :3].sum(-1)
    row, col = np.unravel_index(np.argmax(px), px.shape)
    phi = (col / wpx - 0.5) * 2 * math.pi                    # Blender's equirectangular lookup: dir = (−cos φ, sin φ)
    sun = math.atan2(math.sin(phi), -math.cos(phi))
    want = math.atan2(-1.0, -0.45)                           # towards the camera (−y), a little left (−x)
    mapping.inputs['Rotation'].default_value = (0, 0, sun - want)
    info['sun'] = {'pixel': [int(col), int(row)], 'elevation_deg': round((row / hpx - 0.5) * 180, 1), 'turned_deg': round(math.degrees(sun - want), 1)}
    nt.links.new(coord.outputs['Generated'], mapping.inputs['Vector']); nt.links.new(mapping.outputs['Vector'], env.inputs['Vector'])
    nt.links.new(env.outputs['Color'], bg.inputs['Color'])
    bg.inputs['Strength'].default_value = 0.75
else:
    bg.inputs['Color'].default_value = (0.6, 0.72, 0.9, 1); bg.inputs['Strength'].default_value = 0.9
# the slab overhead: a dark ceiling the camera doesn't see, so the cars' roofs aren't lit by the open sky
bpy.ops.mesh.primitive_plane_add(size=1, location=(3.0, 1.8, 2.9))
ceil = bpy.context.active_object; ceil.scale = (7.0, 6.4, 1)
ceil.visible_camera = False; ceil.visible_shadow = False
cm = bpy.data.materials.new('ceiling'); cm.use_nodes = True
cm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (0.7, 0.7, 0.68, 1)
ceil.data.materials.append(cm)

# ---- the camera: the drawing's, framed on RECT
cam_data = bpy.data.cameras.new('cam'); cam = bpy.data.objects.new('cam', cam_data); scene.collection.objects.link(cam)
scene.camera = cam
cam.location = B(*CAM); cam.rotation_euler = (math.pi / 2, 0, 0)
x, y, w, h = RECT
cam_data.lens = 50; cam_data.sensor_fit = 'HORIZONTAL'; cam_data.sensor_width = w * 50 / F
cam_data.shift_x = (x + w / 2) / w; cam_data.shift_y = -(y + h / 2) / w
cam_data.clip_start = 0.1; cam_data.clip_end = 200
ppu = float(opt['ppu'])
scene.render.resolution_x = round(w * ppu); scene.render.resolution_y = round(h * ppu); scene.render.resolution_percentage = 100

# ---- render
scene.render.engine = 'CYCLES'
scene.cycles.samples = int(opt['samples']); scene.cycles.use_denoising = True
scene.cycles.device = 'CPU'
scene.render.film_transparent = True
scene.view_settings.view_transform = 'Standard'; scene.view_settings.look = 'None'
scene.render.image_settings.file_format = 'PNG'; scene.render.image_settings.color_mode = 'RGBA'
os.makedirs(opt['out'], exist_ok=True)
scene.render.filepath = os.path.join(os.path.abspath(opt['out']), 'cars.png')
bpy.ops.render.render(write_still=True)
info['rect'] = RECT; info['ppu'] = ppu
json.dump(info, open(os.path.join(opt['out'], 'cars-info.json'), 'w'), indent=1)
print('wrote', scene.render.filepath)
