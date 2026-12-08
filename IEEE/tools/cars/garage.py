# ES-Wagen Homes: renders the inside of the garage for its room view (app/js/rooms.js, ROOMS.garage):
#   garage-wall.png  the armoury wall: a dark slat panel on the far right wall, with the owner's kit on it
#   garage-car.png   the car (the Batmobile), with its shadow on the floor
#
#   blender -b -P tools/cars/garage.py -- --dir <folder with the model zips> --out <dir> [--ppu 110] [--samples 96]
#
# The camera is the room drawing's isometric camera (iso.js: P(x, y, z) = [(x − y)·cos 30°, (x + y)/2 − z],
# 1 unit = 0.5 m): an orthographic camera looking down the (1, 1, 1) diagonal. Blender metres (X, Y, Z) are
# iso (y, x, z) / 2, so the far right wall (iso y = 0) is Blender X = 0 and the door wall (iso x = 0) is
# Blender Y = 0. Each layer is framed on what it holds; garage-info.json says where (drawing units), so
# rooms.js can place the pictures. Backgrounds are transparent; shadows come from shadow catchers.
import bpy, sys, os, math, json, zipfile, tempfile, glob
from mathutils import Vector, Matrix

K = math.sqrt(1.5)              # drawing units per iso unit along the screen, = cos 30° · √2
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
opt = {'dir': os.path.expanduser('~/Downloads'), 'out': '.', 'ppu': '110', 'samples': '96', 'hdri': None}
for i in range(0, len(args) - 1, 2):
    opt[args[i].lstrip('-').replace('-', '_')] = args[i + 1]

# ---- what goes where (Blender metres). y: along the wall from the door corner; z: height of the centre.
# length: the item's longest side; turn: degrees about Z first; flip: turn it over (barrel the other way).
KIT = [
    {'zip': 'Inventory/gm6_lynx.zip',                         'length': 1.30, 'y': 1.35, 'z': 2.12},
    {'zip': 'Inventory/zaku_rocket_launch_rigged.zip',        'length': 1.30, 'y': 3.05, 'z': 2.18},
    {'zip': 'Inventory/rocket_launcher.zip',                  'length': 1.10, 'y': 4.65, 'z': 2.15},
    {'zip': 'Inventory/akmn.zip',                             'length': 0.88, 'y': 0.95, 'z': 1.45},
    {'zip': 'Inventory/gun (1).zip',                          'length': 0.85, 'y': 2.05, 'z': 1.45, 'level': True},
    {'zip': 'Inventory/modern_tactical_vest__plate_carrier.zip', 'height': 0.72, 'y': 3.25, 'z': 1.32, 'face': True},
    {'zip': 'Inventory/quad_rocket_launcher_xm222.zip',       'length': 1.00, 'y': 4.6, 'z': 1.38},
]
CAR = {'zip': 'cars/bat_mobile.zip', 'length': 4.6, 'y': 3.1, 'x': 2.65}   # centre: iso (6.2, 5.3)
PANEL = {'y': (0.45, 5.55), 'z': (0.6, 2.6), 'x': 0.05}                     # the slat panel on the wall

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
info = {}

def load(rel):
    path = os.path.join(opt['dir'], rel)
    d = tempfile.mkdtemp(prefix='garage-')
    zipfile.ZipFile(path).extractall(d)
    found = glob.glob(os.path.join(d, '**', '*.gltf'), recursive=True) + glob.glob(os.path.join(d, '**', '*.glb'), recursive=True)
    before = {o.name for o in bpy.data.objects}
    bpy.ops.import_scene.gltf(filepath=found[0])
    objs = [o for o in bpy.data.objects if o.name not in before]
    for o in [o for o in objs if o.type in ('LIGHT', 'CAMERA')]:
        bpy.data.objects.remove(o)
    objs = [o for o in bpy.data.objects if o.name not in before]
    root = bpy.data.objects.new('root-' + os.path.basename(rel), None)
    scene.collection.objects.link(root)
    for o in objs:
        if o.parent is None:
            o.parent = root
    bpy.context.view_layer.update()
    return root, objs

def verts(objs, step=1):
    out = []
    for o in objs:
        if o.type == 'MESH':
            mw = o.matrix_world
            vs = o.data.vertices
            for i in range(0, len(vs), max(1, step)):
                out.append(mw @ vs[i].co)
    return out

def box(objs):
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for o in objs:
        if o.type != 'MESH':
            continue
        for v in o.bound_box:
            w = o.matrix_world @ Vector(v)
            lo = Vector(map(min, lo, w)); hi = Vector(map(max, hi, w))
    return lo, hi

def prune(objs):
    """Drop small loose parts lying away from the rest (a stray screw or sight floating beside a rifle)."""
    meshes = [o for o in objs if o.type == 'MESH']
    if len(meshes) < 2:
        return objs
    lo, hi = box(meshes); span = max(hi - lo)
    def mid(o): l, h = box([o]); return (l + h) / 2, max(h - l)
    big = max(meshes, key=lambda o: mid(o)[1])
    keep = []
    for o in objs:
        if o.type == 'MESH' and o is not big:
            c, size = mid(o)
            bl, bh = box([big])
            gap = max(0.0, max(bl.x - c.x, c.x - bh.x, bl.y - c.y, c.y - bh.y, bl.z - c.z, c.z - bh.z))
            if size < 0.1 * span and gap > 0.15 * span:
                bpy.data.objects.remove(o); continue
        keep.append(o)
    return keep

def settle(root, objs, size, centre=None, floor=None, level=False, face=False):
    """Long side along Blender Y, scaled, then moved: to a centre point, or wheels on the floor."""
    lo, hi = box(objs); s = hi - lo
    if not face and s.x > s.y:
        root.rotation_euler.z += math.pi / 2
        bpy.context.view_layer.update()
    if level:   # a model saved at an angle: its main axes (PCA) → length along Y, thickness to the room (X)
        import numpy as np
        v = np.array([tuple(p) for p in verts(objs, 5)]); c = v.mean(0); v = v - c
        w, e = np.linalg.eigh(np.cov(v.T))                  # ascending: thickness, height, length
        R = np.array([e[:, 0], e[:, 2], e[:, 1]])
        if np.linalg.det(R) < 0:
            R[0] = -R[0]
        z = v @ R[2]
        if ((z - z.mean()) ** 3).mean() > 0:                  # grip and magazine hang below the barrel
            R[0], R[2] = -R[0], -R[2]
        root.matrix_world = Matrix.Translation(Vector(c)) @ Matrix([list(r) for r in R]).to_4x4() @ Matrix.Translation(-Vector(c)) @ root.matrix_world
        bpy.context.view_layer.update()
    lo, hi = box(objs); s = hi - lo
    k = size[1] / (s.z if size[0] == 'height' else max(s.y, s.x))
    root.scale = (k, k, k)
    bpy.context.view_layer.update()
    lo, hi = box(objs)
    if centre is not None:      # back against the panel (centre.x), centred along it and up it
        root.location += Vector((centre.x - lo.x, centre.y - (lo.y + hi.y) / 2, centre.z - (lo.z + hi.z) / 2))
    else:
        root.location += Vector((floor[0] - (lo.x + hi.x) / 2, floor[1] - (lo.y + hi.y) / 2, -lo.z))
    bpy.context.view_layer.update()

def material(name, rgb, rough=0.5, metal=0.0, emit=0.0):
    m = bpy.data.materials.new(name); m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    b.inputs['Base Color'].default_value = (*rgb, 1); b.inputs['Roughness'].default_value = rough; b.inputs['Metallic'].default_value = metal
    if emit:
        b.inputs['Emission Color'].default_value = (*rgb, 1); b.inputs['Emission Strength'].default_value = emit
    return m

def cube(name, lo, hi, mat):
    bpy.ops.mesh.primitive_cube_add(size=1, location=((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2))
    o = bpy.context.active_object; o.name = name
    o.scale = (hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
    o.data.materials.append(mat)
    return o

# ---- the armoury wall: panel, slats, a warm LED line along its top, the kit
wall = []
dark = material('panel', (0.022, 0.024, 0.028), 0.55)
slat = material('slat', (0.05, 0.053, 0.06), 0.35, 0.4)
y0, y1 = PANEL['y']; z0, z1 = PANEL['z']
wall.append(cube('panel', (0, y0, z0), (PANEL['x'], y1, z1), dark))
z = z0 + 0.1
while z < z1 - 0.05:
    wall.append(cube('slat', (PANEL['x'], y0 + 0.03, z), (PANEL['x'] + 0.018, y1 - 0.03, z + 0.035), slat)); z += 0.16
wall.append(cube('led', (PANEL['x'], y0, z1 - 0.02), (PANEL['x'] + 0.03, y1, z1), material('led', (1.0, 0.72, 0.42), 0.4, 0, 6.0)))
kit_info = []
for item in KIT:
    root, objs = load(item['zip'])
    objs = prune(objs)
    size = ('height', item['height']) if 'height' in item else ('length', item['length'])
    if item.get('face'):        # the vest: its front to the room (+X)
        root.rotation_euler.z += math.radians(item.get('turn', -90))
    settle(root, objs, size, centre=Vector((PANEL['x'] + 0.04, item['y'], item['z'])), level=item.get('level', False), face=item.get('face', False))
    wall += [o for o in objs if o.type == 'MESH']
    lo, hi = box(objs); kit_info.append({'zip': item['zip'], 'size_m': [round(v, 2) for v in hi - lo]})
info['kit'] = kit_info

# ---- the car
root, car_objs = load(CAR['zip'])
settle(root, car_objs, ('length', CAR['length']), floor=(CAR['x'], CAR['y']))
car = [o for o in car_objs if o.type == 'MESH']
if opt.get('flip_car') == '1':
    root.rotation_euler.z += math.pi; bpy.context.view_layer.update()
lo, hi = box(car_objs); info['car_size_m'] = [round(v, 2) for v in hi - lo]

# ---- shadow catchers: the wall behind the panel, the floor under the car
bpy.ops.mesh.primitive_plane_add(size=1, location=(-0.001, 3.0, 1.35), rotation=(0, math.pi / 2, 0))
wall_catch = bpy.context.active_object; wall_catch.scale = (2.7, 6.0, 1); wall_catch.is_shadow_catcher = True
bpy.ops.mesh.primitive_plane_add(size=1, location=(2.5, 3.0, 0))
floor_catch = bpy.context.active_object; floor_catch.scale = (5.0, 6.0, 1); floor_catch.is_shadow_catcher = True

# ---- light: the ceiling strip (the garage light runs along the middle), daylight in by the door, a soft fill
world = bpy.data.worlds.new('w'); scene.world = world; world.use_nodes = True
bg = world.node_tree.nodes['Background']
if opt['hdri'] and os.path.exists(opt['hdri']):
    env = world.node_tree.nodes.new('ShaderNodeTexEnvironment'); env.image = bpy.data.images.load(opt['hdri'])
    world.node_tree.links.new(env.outputs['Color'], bg.inputs['Color'])
bg.inputs['Strength'].default_value = 0.35
def area(name, loc, size, power, rgb, rot=(0, 0, 0)):
    l = bpy.data.lights.new(name, 'AREA'); l.shape = 'RECTANGLE'; l.size, l.size_y = size; l.energy = power; l.color = rgb
    o = bpy.data.objects.new(name, l); scene.collection.objects.link(o); o.location = loc; o.rotation_euler = rot
area('strip', (2.6, 3.0, 2.68), (0.25, 3.6), 900, (1.0, 0.9, 0.78))
area('fill', (6.5, 7.5, 3.5), (3, 3), 700, (0.85, 0.9, 1.0), rot=(math.radians(55), 0, math.radians(135)))

# ---- the camera: the drawing's isometric view
cam_data = bpy.data.cameras.new('iso'); cam_data.type = 'ORTHO'; cam_data.sensor_fit = 'HORIZONTAL'
cam = bpy.data.objects.new('iso', cam_data); scene.collection.objects.link(cam); scene.camera = cam
cam.location = Vector((1, 1, 1)).normalized() * 40
cam.rotation_euler = (math.atan2(math.sqrt(2), 1), 0, math.radians(135))
cam_data.clip_start = 1; cam_data.clip_end = 100

def iso_of(p):                  # Blender metres → drawing units (iso.js P)
    x, y, z = 2 * p.y, 2 * p.x, 2 * p.z
    return (x - y) * math.cos(math.pi / 6), (x + y) / 2 - z

def frame(objs, extra=()):
    pts = []
    for o in objs:
        for v in o.bound_box:
            pts.append(iso_of(o.matrix_world @ Vector(v)))
    pts += [iso_of(Vector(p)) for p in extra]
    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
    m = 0.3
    x, y, w, h = min(xs) - m, min(ys) - m, max(xs) - min(xs) + 2 * m, max(ys) - min(ys) + 2 * m
    if h > w:                   # the camera's shift and scale count in the width: keep it the larger side
        x -= (h - w) / 2; w = h
    return [x, y, w, h]

scene.render.engine = 'CYCLES'; scene.cycles.samples = int(opt['samples']); scene.cycles.use_denoising = True
scene.render.film_transparent = True
scene.view_settings.view_transform = 'Standard'
scene.render.image_settings.file_format = 'PNG'; scene.render.image_settings.color_mode = 'RGBA'
ppu = float(opt['ppu'])
os.makedirs(opt['out'], exist_ok=True)

def render(name, show, catcher, extra=()):
    for o in wall + car:
        o.hide_render = o not in show
    wall_catch.hide_render = catcher is not wall_catch
    floor_catch.hide_render = catcher is not floor_catch
    x, y, w, h = frame(show, extra)
    cam_data.ortho_scale = w / (2 * K)                        # metres across the frame (1 iso unit = 0.5 m)
    cam_data.shift_x = (x + w / 2) / w; cam_data.shift_y = -(y + h / 2) / w
    scene.render.resolution_x = round(w * ppu); scene.render.resolution_y = round(h * ppu)
    scene.render.filepath = os.path.join(os.path.abspath(opt['out']), f'{name}.png')
    bpy.ops.render.render(write_still=True)
    info[name] = {'rect': [round(v, 3) for v in (x, y, w, h)]}
    print('wrote', scene.render.filepath, info[name])

render('garage-wall', wall, wall_catch)
lo, hi = box(car_objs)
render('garage-car', car, floor_catch, extra=[(lo.x - 0.4, lo.y - 0.4, 0), (hi.x + 0.4, hi.y + 0.4, 0)])
json.dump(info, open(os.path.join(opt['out'], 'garage-info.json'), 'w'), indent=1)
