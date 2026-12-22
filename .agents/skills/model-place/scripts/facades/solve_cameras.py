#!/usr/bin/env python3
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "pyproj>=3.6", "numpy>=2", "scipy>=1.14", "opencv-python-headless>=4.10", "pillow>=11", "tqdm",
#   "pycolmap-cuda12>=4.2 ; sys_platform == 'linux'",
#   "pycolmap>=4.2 ; sys_platform != 'linux'",
# ]
# ///
"""Dónde estaba y hacia dónde miraba cada panorámica de una zona, con centímetros de error en vez de
los metros del GPS: una reconstrucción conjunta (COLMAP) de todas las panorámicas a la vez.

  uv run .agents/skills/model-place/scripts/facades/solve_cameras.py aguirre

1. Cada panorámica se parte en vistas de perspectiva con la misma cámara en el centro (un "rig").
   Los puntos comunes entre dos panorámicas se aceptan solo si calzan en la esfera completa: una
   ventana repetida de una fachada no puede correr la cámara, porque el resto de la calle no calza.
2. Un ajuste de haces mueve a la vez todas las cámaras y los puntos 3D.
3. El conjunto (rígido) se lleva al marco de la calle con las posiciones de Mapillary y se asienta
   sobre las huellas de los edificios del juego. El alto de la cámara sale de los puntos de la
   calzada, sin suponerlo.

Escribe en el caché de la zona sfm/ (la reconstrucción) y cameras.json: por panorámica, su centro
(x, y, z) y su giro en el marco de la calle, y las medidas del ajuste.
"""
import argparse
import shutil
from dataclasses import dataclass

import numpy as np
import pycolmap
from pycolmap import panorama
from scipy.optimize import minimize
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

from facadelib import Zone, game_buildings


def similarity(src: np.ndarray, dst: np.ndarray, w: np.ndarray) -> tuple:
    """Escala, giro y traslado (Umeyama, con pesos) que llevan `src` a `dst`."""
    w = w / w.sum()
    ms, md = w @ src, w @ dst
    a, b = src - ms, dst - md
    u, d, vt = np.linalg.svd((b * w[:, None]).T @ a)
    s = np.diag([1.0] * (src.shape[1] - 1) + [np.sign(np.linalg.det(u @ vt))])
    r = u @ s @ vt
    k = np.trace(np.diag(d) @ s) / (w @ (a**2).sum(1))
    return k, r, md - k * r @ ms


def leveled(up: np.ndarray) -> np.ndarray:
    """Giro que lleva la dirección `up` a +y."""
    return Rotation.align_vectors([[0, 1, 0]], [up])[0].as_matrix()


@dataclass
class Fit:
    """Corrección en planta (escala, giro y traslado alrededor de `pivot`) y qué parte de las
    paredes quedó sobre una huella."""

    scale: float
    angle: float
    shift: np.ndarray
    pivot: np.ndarray
    share: float

    @property
    def rotation(self) -> np.ndarray:
        c, s = np.cos(self.angle), np.sin(self.angle)
        return np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]])

    def apply(self, p: np.ndarray) -> np.ndarray:
        at = np.array([self.pivot[0], 0, self.pivot[1]])
        return self.scale * (p - at) @ self.rotation.T + at + [self.shift[0], 0, self.shift[1]]


def register(zone: Zone, xyz: np.ndarray, F: dict) -> Fit:
    """Cómo calzan mejor las paredes de la reconstrucción con los bordes de las huellas."""
    # Paredes: celdas en planta con puntos a varias alturas (los postes y los autos casi no suman).
    p = xyz[(xyz[:, 1] > F['wall'][0]) & (xyz[:, 1] < F['wall'][1])]
    _, at, n = np.unique(np.floor(p[:, [0, 2]] / F['cell']).astype(int), axis=0, return_inverse=True, return_counts=True)
    top, low = np.full(len(n), -np.inf), np.full(len(n), np.inf)
    np.maximum.at(top, at, p[:, 1])
    np.minimum.at(low, at, p[:, 1])
    cells = np.column_stack([np.bincount(at, p[:, 0]) / n, np.bincount(at, p[:, 2]) / n])
    cells = cells[(n >= F['minPoints']) & (top - low > F['minRise'])]
    (x0, z0), (x1, z1) = cells.min(0) - F['margin'], cells.max(0) + F['margin']
    edges = []
    for b in game_buildings(zone.frame, zone.cfg['buildingMargin']):
        ring = np.array(b['st'])
        if ring[:, 0].max() < x0 or ring[:, 0].min() > x1 or ring[:, 1].max() < z0 or ring[:, 1].min() > z1:
            continue
        for a, c in zip(ring, np.roll(ring, -1, 0)):
            length = np.hypot(*(c - a))
            if length >= F['minEdge']:
                edges.append(a + (c - a) * np.arange(0, 1, F['sample'] / length)[:, None])
    tree = cKDTree(np.concatenate(edges))
    pivot = cells.mean(0)

    def distance(x: np.ndarray) -> np.ndarray:
        f = Fit(x[3], x[2], x[:2], pivot, 0)
        return tree.query(f.apply(np.column_stack([cells[:, 0], np.zeros(len(cells)), cells[:, 1]]))[:, [0, 2]])[0]

    def cost(x: np.ndarray, width: float) -> float:
        prior = np.exp(-(((x[3] - 1) / F['scaleSigma']) ** 2) / 2)
        return -np.exp(-((distance(x) / width) ** 2) / 2).mean() * prior

    span = np.arange(-F['reach'], F['reach'] + F['grid'], F['grid'])
    starts = [np.array([x, z, np.radians(a), s]) for s in F['scales'] for a in F['angles'] for x in span for z in span]
    first = min(starts, key=lambda x: cost(x, F['coarse']))
    best = minimize(cost, first, args=(F['tolerance'],), method='Nelder-Mead',
                    options={'initial_simplex': first + np.vstack([np.zeros(4), np.diag(F['simplex'])]), 'maxiter': 2000}).x
    return Fit(float(best[3]), float(best[2]), best[:2], pivot, float((distance(best) < F['tolerance']).mean()))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('zone', help='zona de config/facades/')
    ap.add_argument('--reuse', action='store_true', help='no repite la reconstrucción: solo la ubica en la calle')
    args = ap.parse_args()
    zone = Zone(args.zone)
    P = zone.cfg['sfm']
    panos = {p['id']: p for p in zone.read('panos.json')}
    work = zone.path('sfm', 'x').parent
    render = panorama.PanoRenderOptions(num_steps_yaw=P['yaws'], pitches_deg=P['pitches'], hfov_deg=P['fov'], vfov_deg=P['fov'])
    names = [f'{i}.jpg' for i in panos]

    if not args.reuse:
        for sub in ('images', 'masks', 'sparse'):
            shutil.rmtree(work / sub, ignore_errors=True)
        (work / 'database.db').unlink(missing_ok=True)
        pycolmap.set_random_seed(P['seed'])
        rig = panorama.render_perspective_images(names, zone.cache / 'panos', work / 'images', work / 'masks', render, False)
        camera = rig.rig_config.cameras[0].camera
        gpu = pycolmap.has_cuda and P['useGpu']
        extraction = pycolmap.FeatureExtractionOptions(use_gpu=gpu)
        extraction.sift.max_num_features = P['features']
        db = work / 'database.db'
        pycolmap.extract_features(
            db, work / 'images', camera_mode=pycolmap.CameraMode.PER_FOLDER,
            reader_options=pycolmap.ImageReaderOptions(mask_path=work / 'masks', camera_model=camera.model_name, camera_params=camera.params_to_string()),
            extraction_options=extraction)
        with pycolmap.Database.open(db) as d:
            pycolmap.apply_rig_config([rig.rig_config], d)

        # Solo se comparan panorámicas cercanas: más lejos no aportan y sí confunden.
        ids = list(panos)
        xz = np.array([[panos[i]['x'], panos[i]['z']] for i in ids])
        near = [(a, b) for a in range(len(ids)) for b in range(a + 1, len(ids)) if np.hypot(*(xz[a] - xz[b])) <= P['pairDistance']]
        views = range(len(rig.rig_config.cameras))
        with open(work / 'pairs.txt', 'w') as f:
            for a, b in near:
                f.writelines(f'pano_camera{i}/{ids[a]}.jpg pano_camera{j}/{ids[b]}.jpg\n' for i in views for j in views)
        print(f'{len(ids)} panorámicas, {len(near)} pares cercanos')
        matching = pycolmap.FeatureMatchingOptions(use_gpu=gpu)
        matching.rig_verification = True
        matching.skip_image_pairs_in_same_frame = True
        pycolmap.match_image_pairs(db, matching_options=matching, pairing_options=pycolmap.ImportedPairingOptions(match_list_path=work / 'pairs.txt'))

        options = pycolmap.IncrementalPipelineOptions(
            random_seed=P['seed'], ba_refine_sensor_from_rig=False, ba_refine_focal_length=False,
            ba_refine_principal_point=False, ba_refine_extra_params=False)
        (work / 'sparse').mkdir()
        recs = pycolmap.incremental_mapping(db, work / 'images', work / 'sparse', options)
        if not recs:
            raise SystemExit('COLMAP no pudo reconstruir la zona')

    # La reconstrucción más grande; lo que no entró en ella no se usa.
    models = [pycolmap.Reconstruction(p) for p in sorted((work / 'sparse').iterdir()) if p.is_dir()]
    rec = max(models, key=lambda r: r.num_reg_frames())
    print(f'modelos: {[r.num_reg_frames() for r in models]} panorámicas; {rec.num_points3D()} puntos, error {rec.compute_mean_reprojection_error():.2f} px')
    first = panorama.get_virtual_rotations(render.num_steps_yaw, render.pitches_deg)[0]
    pose = {}
    for image in rec.images.values():
        if image.has_pose and image.name.startswith('pano_camera0/'):
            cam = image.cam_from_world()
            pose[image.name.split('/')[1][:-4]] = (first.T @ cam.rotation.matrix(), image.projection_center())
    ids = sorted(pose, key=lambda i: panos[i]['time'])
    centers = np.array([pose[i][1] for i in ids])

    # 1) La vertical: la de los giros de Mapillary (de cámara a este-norte-arriba), que promediados
    #    son mucho mejores que cada uno.
    ups = []
    for i in ids:
        up_cam = Rotation.from_rotvec(panos[i]['rotation']).as_matrix() @ np.array([0, 0, 1.0])
        ups.append(pose[i][0].T @ up_cam)
    up = np.median(ups, 0)
    tilt = np.degrees(np.arccos(np.clip(np.array(ups) @ up / np.linalg.norm(up), -1, 1)))
    level = leveled(up / np.linalg.norm(up))

    # 2) Escala, giro y lugar: a las posiciones de Mapillary, en planta, con pesos robustos.
    flat = (centers @ level.T)[:, [0, 2]]
    goal = np.array([[panos[i]['x'], panos[i]['z']] for i in ids])
    w = np.ones(len(ids))
    for _ in range(P['align']['rounds']):
        k, r2, t2 = similarity(flat, goal, w)
        err = np.hypot(*(k * flat @ r2.T + t2 - goal).T)
        w = 1 / (1 + (err / P['align']['scale']) ** 2)
    turn = np.array([[r2[0, 0], 0, r2[0, 1]], [0, 1, 0], [r2[1, 0], 0, r2[1, 1]]])
    if np.linalg.det(r2) < 0:
        raise SystemExit('la reconstrucción quedó en espejo: revisar los giros de Mapillary')
    R = turn @ level
    t = np.array([t2[0], 0, t2[1]])
    world = k * centers @ R.T + t
    xyz = np.array([p.xyz for p in rec.points3D.values()]) @ R.T * k + t
    track = np.array([p.track.length() for p in rec.points3D.values()])
    perr = np.array([p.error for p in rec.points3D.values()])

    # 3) A las huellas del juego: las paredes reconstruidas, sobre los bordes de los edificios. Las de
    #    los datos están corridas (cada una por su lado, hasta varios metros), así que cuenta la zona
    #    entera, y la escala solo se mueve dentro de lo que Mapillary y el GPS dejan en duda.
    fit = register(zone, xyz, P['footprints'])
    xyz, world = fit.apply(xyz), fit.apply(world)
    R = fit.rotation @ R
    k *= fit.scale
    moved = np.hypot(*(world[:, [0, 2]] - goal).T)

    # 4) El alto de la cámara: los puntos de la calzada junto al recorrido, contra la línea entre dos
    #    cámaras seguidas. Es el mismo auto en toda la pasada.
    G = P['ground']
    drops = []
    for sequence in sorted({panos[i]['sequence'] for i in ids}):
        run = [n for n, i in enumerate(ids) if panos[i]['sequence'] == sequence]
        for a, b in zip(run[:-1], run[1:]):
            d = (world[b] - world[a])[[0, 2]]
            length = np.hypot(*d)
            if not G['step'][0] <= length <= G['step'][1]:
                continue
            f = (xyz[:, [0, 2]] - world[a, [0, 2]]) @ d / length**2
            side = np.hypot(*(xyz[:, [0, 2]] - world[a, [0, 2]] - f[:, None] * d).T)
            road = (f >= 0) & (f < 1) & (side >= G['side'][0]) & (side <= G['side'][1])
            drops.extend(world[a, 1] + f[road] * (world[b, 1] - world[a, 1]) - xyz[road, 1])
    drops = np.array(drops)
    drops = drops[(drops > G['height'][0]) & (drops < G['height'][1])]
    h, e = np.histogram(drops, np.arange(G['height'][0], G['height'][1] + G['bin'], G['bin']))
    top = e[np.argmax(np.convolve(h, np.ones(3), 'same'))] + G['bin'] / 2
    drops = drops[np.abs(drops - top) < G['window']]
    height, spread = float(np.median(drops)), float(np.std(drops))
    print(f'escala: {k:.3f} ({fit.scale:.3f} sobre la de Mapillary, que duda ±{P["footprints"]["scaleSigma"]:.3f}); contra Mapillary: mediana {np.median(moved):.2f} m, máximo {moved.max():.2f} m; vertical ±{np.median(tilt):.2f}°')
    print(f'paredes sobre las huellas: {fit.share:.0%} a menos de {P["footprints"]["tolerance"]} m')
    print(f'alto de la cámara sobre la calzada: {height:.2f} ± {spread:.2f} m ({len(drops)} puntos)')

    out = {'scale': k, 'scaleFit': fit.scale, 'scaleSigma': P['footprints']['scaleSigma'], 'cameraHeight': round(height, 3),
           'cameraHeightStd': round(spread, 3), 'gpsMedian': round(float(np.median(moved)), 3),
           'reprojection': round(rec.compute_mean_reprojection_error(), 3), 'points': len(xyz),
           'missing': sorted(set(panos) - set(ids)), 'cameras': {}}
    for n, i in enumerate(ids):
        out['cameras'][i] = {'center': world[n].round(4).tolist(), 'rotation': (pose[i][0] @ R.T).round(7).tolist()}
    zone.write(out, 'cameras.json')
    keep = (track >= P['points']['minTrack']) & (perr <= P['points']['maxError'])
    np.save(zone.path('points.npy'), np.column_stack([xyz, track])[keep].astype(np.float32))
    if out['missing']:
        print(f"sin ubicar: {len(out['missing'])} panorámicas (no se usan)")


if __name__ == '__main__':
    main()
