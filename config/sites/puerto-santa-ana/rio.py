# Las torres de Ciudad del Río: Riverfront I y II, Wyndham, el parqueo, Maxximus, Emporium, Bellini I a IV y Spazio.
C = {
    'blanco': '#c2c5c6', 'blancofrio': '#b9bdc0', 'losa': '#cdd0d0', 'gris': '#85888a', 'grisoscuro': '#4a4d50', 'techo': '#8c8d8b', 'lama': '#4d3d33', 'zocalo': '#6b6d6e', 'vidriobaranda': '#7fa3a3', 'hierro': '#2a2c2e',
    'crema': '#b3ab95', 'azul': '#1b3f7a', 'barrote': '#b9b2a0', 'sombra': '#1b1c1d', 'azulborde': '#5d7f95',
    'hormigon': '#868580', 'hormigonclaro': '#95948f', 'hormigonbajo': '#7b7d80', 'bloque': '#8b8478', 'malla': '#a9aca8', 'varilla': '#5a4338', 'grua': '#c3b98f', 'contrapeso': '#6f6e6a',
}
GLASSES['lamas'] = glass('#33291f', 0.33, 0, DARK, 'open')
GLASSES['franja'] = glass('#35504f', 1.3, 0.16)
O = {
    'r-cinta': opening(0, 2.5, 0.4, 0.28, 'franja', [1, 2]),
    'r-ultimo': opening(0, 3.7, 0.4, 0.28, 'franja', [1, 2]),
    'r-vitrina': opening(0, 3.6, 0.1, 0.4, 'vitrina', [1, 2]),
    'r-ventana': opening(3.3, 1.75, 0.95, 0.3, 'franja', [2, 1]),
    'r-tramo': opening(0, 1.75, 0.95, 0.3, 'franja', [2, 1]),
    'r-lama': opening(2.4, 2.6, 0.3, 0.25, 'lamas', [1, 1], bars={'n': [1, 9], 'w': 0.13, 'out': 0.12, 'color': 'lama'}),
    'r-verde': opening(0, 2.9, 0.35, 0.12, 'verde', [1, 2]),
    'w-paño': opening(0, 4.2, 0, 0.12, 'verdemuro', [1, 3]),
    'w-oscuro': opening(0, 4.2, 0, 0.12, 'oscuro', [1, 3]),
    'w-ventana': opening(0, 1.7, 1.1, 0.25, 'franja', [1, 1]),
    'w-local': opening(0, 3.6, 0.1, 0.5, 'vitrina', [1, 2]),
    'k-nivel': opening(0, 1.95, 1.3, 2.2, 'hueco', [1, 1], jamb='sombra'),
    'k-bajo': opening(0, 2.75, 0.6, 1.5, 'hueco', [1, 1], jamb='sombra'),
    'm-hueco': opening(5.0, 2.8, 0.3, 1.2, 'hueco', [1, 1]),
    'e-larga': opening(0, 1.55, 1.15, 0.3, 'azul', [3, 1]),
    'e-chica': opening(0, 1.4, 1.2, 0.3, 'azul', [1, 1]),
    'e-curva': opening(0, 2.2, 0.75, 0.25, 'azul', [2, 1]),
    'b-podio': opening(0, 1.65, 1.35, 0.45, 'noche', [2, 1]),
    'b-paño': opening(0, 4.15, 0, 0.06, 'noche', [2, 3]),
    'b-lobby': opening(0, 4.2, 0.1, 0.8, 'vitrina', [1, 2]),
}
F = {}
RAILS = {
    'vidrio': {'kind': 'glass', 'h': 1.05, 'post': 1.5, 'size': 0.05, 'color': 'losa', 'finish': 'railGlass', 'pane': 'vidriobaranda'},
    'negra': {'kind': 'tubes', 'h': 1.05, 'post': 1.8, 'size': 0.05, 'color': 'hierro', 'lines': 4},
}


def bays(length, size, m0=0.0, m1=0.0):
    return max(1, round((length - m0 - m1) / size))


def path(ring, edges):
    return sum(math.dist(ring[e][:2], ring[(e + 1) % len(ring)][:2]) for e in edges)


def ribbon(length, floors, G, FL, m0=0.25, m1=0.25, last=True, size=1.6):
    """Franjas de vidrio verde entre bandas blancas de losa, con el último piso más alto."""
    n = bays(length, size, m0, m1)
    span = [[m0, -m1 if m1 else 0, n]]
    k = floors - 1 if last else floors
    rows = [row(G, FL, k, span, 'r-cinta')] + ([row(G + FL * k, FL + 1.3, 1, span, 'r-ultimo')] if last else [])
    return dict(rows=rows, belts=[belt(G - 1.0, 1.38, 0.24, 'blanco', every=[FL, floors], faces='b'), belt(G - 0.05, 0.12, 0.36, 'losa', every=[FL, floors], faces='tb')])


def riverfront():
    FL, G = 3.95, 5.2
    out = []
    # II: la fachada cóncava al río, con el quiebre de la punta norte y el muro blanco de la punta sur.
    V = outward([[-337.5, 481.4], [-350.2, 494.8], [-343.3, 497.5], [-338.5, 500.2], [-334.3, 504.0], [-328.1, 509.1], [-323.5, 511.9], [-303.1, 522.0], [-297.9, 510.0], [-311.0, 504.0], [-316.8, 501.2], [-321.0, 499.0], [-324.7, 496.4], [-328.0, 493.5], [-331.0, 490.4], [-334.2, 486.7], [-335.2, 484.7], [-334.8, 481.9]])
    i = {tuple(p): k for k, p in enumerate(V)}

    def run(ring_index, n, *pts):
        ks = [ring_index[p] for p in pts]
        step = 1 if (ks[0] + 1) % n == ks[1] else -1
        es = [k if step == 1 else (k - 1) % n for k in ks[:-1]]
        return es if step == 1 else es[::-1]

    river = run(i, len(V), (-297.9, 510.0), (-311.0, 504.0), (-316.8, 501.2), (-321.0, 499.0), (-324.7, 496.4), (-328.0, 493.5), (-331.0, 490.4), (-334.2, 486.7), (-335.2, 484.7))
    corner = run(i, len(V), (-335.2, 484.7), (-334.8, 481.9), (-337.5, 481.4))
    street = run(i, len(V), (-350.2, 494.8), (-343.3, 497.5), (-338.5, 500.2), (-334.3, 504.0), (-328.1, 509.1), (-323.5, 511.9))
    street2 = run(i, len(V), (-323.5, 511.9), (-303.1, 522.0))
    south = run(i, len(V), (-303.1, 522.0), (-297.9, 510.0))
    north = run(i, len(V), (-337.5, 481.4), (-350.2, 494.8))
    floors = 16
    H = G + FL * (floors - 1) + 5.8
    white = lambda s0, s1, n=1: dict(rows=[row(G, FL, floors, [[s0, s1, n]], 'r-ventana')], belts=[belt(H - 0.5, 0.5, 0.2, 'losa')])
    lobby = lambda length: row(0, 4, 1, [[0.8, -0.8, bays(length, 2.6)]], 'r-vitrina')

    def add(f, *rows):
        return {**f, 'rows': [*f['rows'], *rows]}

    street_face = lambda length: dict(
        rows=[row(G, FL, floors, [[0.8, length * 0.36, 4], [length * 0.36 + 3.6, length * 0.68, 4], [length * 0.68 + 3.6, length - 0.8, 3]], 'r-tramo'), row(G, FL, floors, [[length * 0.36, length * 0.36 + 3.6, 1], [length * 0.68, length * 0.68 + 3.6, 1]], 'r-lama')],
        belts=[belt(G - 0.35, 0.35, 0.18, 'losa', every=[FL, floors + 1], faces='tb')])
    face_of = lambda ring, es, f, smooth=True, low=True: {'edges': es, **({'smooth': True} if smooth and len(es) > 1 else {}), 'add': add(f, lobby(path(ring, es))) if low else f}
    masses = [mass(V, 0, H, 'blancofrio', [
        face_of(V, river, ribbon(path(V, river), floors, G, FL)),
        face_of(V, [corner[0]], ribbon(path(V, [corner[0]]), floors, G, FL)), face_of(V, [corner[1]], ribbon(path(V, [corner[1]]), floors, G, FL)),
        face_of(V, street, street_face(path(V, street))), face_of(V, street2, street_face(path(V, street2))),
        face_of(V, south, white(3.2, 9.4), low=False), face_of(V, north, white(3.0, 14.0, 2), low=False),
    ], roof='techo', parapet=[0.6, 0.3])]
    f2 = Frame([-303.1, 522.0], [-323.5, 511.9])
    if f2.uv([-311, 504])[1] < 0:
        f2 = Frame([-323.5, 511.9], [-303.1, 522.0])
    masses.append(mass(f2.rect(4, 14, 2.5, 9.0), H - 0.6, H + 3.2, 'blancofrio', roof='techo'))
    out.append({'id': 'riverfront-ii', 'name': 'Riverfront II', 'base': 3.23, 'masses': masses,
                'source': 'Puerto Santa Ana. Guayaquil, Guayas, Ecuador.jpg (Commons, 2015-09-03, CC0): fachada cóncava, bandas, punta sur con una ventana por piso y último piso alto; alto por piso 3,95 m medido ahí contra The Point (OSM: 16 pisos). Lado de la calle: Mapillary kaartcam 2016-06-16 (?pKey=761325727875044, ?pKey=154314399985062)'})
    # I: losa recta con la punta sur redonda y el cuerpo bajo de vidrio.
    U = outward([[-265.8, 527.7], [-260.3, 522.7], [-258.1, 525.0], [-256.4, 527.2], [-255.3, 529.1], [-254.0, 531.5], [-252.9, 533.7], [-252.1, 536.1], [-251.8, 536.8], [-251.5, 549.1], [-252.2, 550.6], [-254.4, 554.6], [-257.2, 553.1], [-281.9, 540.1], [-303.7, 529.1], [-298.2, 517.9], [-266.5, 532.3], [-262.8, 530.2]])
    i = {tuple(p): k for k, p in enumerate(U)}
    r = lambda *pts: run(i, len(U), *pts)
    curve = r((-260.3, 522.7), (-258.1, 525.0), (-256.4, 527.2), (-255.3, 529.1), (-254.0, 531.5), (-252.9, 533.7), (-252.1, 536.1), (-251.8, 536.8))
    floors = 17
    H = G + FL * (floors - 1) + 5.8
    white1 = lambda s0, s1, n=1: dict(rows=[row(G, FL, floors, [[s0, s1, n]], 'r-ventana')], belts=[belt(H - 0.5, 0.5, 0.2, 'losa')])
    street1 = lambda length: dict(rows=[row(G, FL, floors, [[0.9, length * 0.42, 3], [length * 0.42 + 3.6, length - 0.9, 4]], 'r-tramo'), row(G, FL, floors, [[length * 0.42, length * 0.42 + 3.6, 1]], 'r-lama')], belts=[belt(G - 0.35, 0.35, 0.18, 'losa', every=[FL, floors + 1], faces='tb')])
    faces = [face_of(U, curve, ribbon(path(U, curve), floors, G, FL))]
    for e in (r((-298.2, 517.9), (-266.5, 532.3)), r((-265.8, 527.7), (-260.3, 522.7))):
        faces.append(face_of(U, e, ribbon(path(U, e), floors, G, FL)))
    for e in (r((-257.2, 553.1), (-281.9, 540.1)), r((-281.9, 540.1), (-303.7, 529.1))):
        faces.append(face_of(U, e, street1(path(U, e))))
    faces.append(face_of(U, r((-303.7, 529.1), (-298.2, 517.9)), white1(3.0, 9.2), low=False))
    faces.append(face_of(U, r((-251.8, 536.8), (-251.5, 549.1)), white1(3.0, 9.2), low=False))
    low = outward([[-251.9, 536.7], [-244.8, 540.3], [-249.6, 550.2], [-252.2, 549.0]])
    lowfaces = []
    for k in range(4):
        w = math.dist(low[k], low[(k + 1) % 4])
        n = bays(w, 1.6)
        lowfaces.append(face([k], rows=[row(G, FL, 7, [[0.15, -0.15, n]], 'r-verde'), row(0, 4, 1, [[0.4, -0.4, bays(w, 2.4)]], 'r-vitrina')], belts=[belt(G + FL * 7 - 0.1, 0.9, 0.25, 'losa'), belt(G - 0.6, 0.7, 0.25, 'losa')]))
    out.append({'id': 'riverfront-i', 'name': 'Riverfront I', 'base': 3.23, 'masses': [
        mass(U, 0, H, 'blancofrio', faces, roof='techo', parapet=[0.6, 0.3]),
        mass(low, 0, G + FL * 7 + 0.8, 'verdeborde', lowfaces, roof='techo', parapet=[0.5, 0.25]),
    ], 'source': 'Mapillary de Bron, 2026-07-30 (?pKey=3130865813912125: blanca, bandas curvas al sur y cuerpo bajo de vidrio verde agua) y kaartcam 2016-06-16 (?pKey=2945810029030851, lado de la calle); OSM: 17 pisos; 3,95 m por piso como la II'})
    C['verdeborde'] = '#9cadab'
    return out


def wyndham():
    W = outward([[-393.0, 454.9], [-386.4, 469.8], [-380.3, 468.4], [-374.6, 468.2], [-370.2, 469.1], [-366.3, 470.6], [-363.0, 472.7], [-360.0, 475.3], [-357.9, 478.9], [-356.3, 483.0], [-355.9, 487.2], [-349.1, 493.2], [-339.1, 482.3], [-340.7, 477.4], [-343.2, 472.8], [-346.2, 468.8], [-348.9, 465.6], [-352.6, 462.2], [-356.6, 459.4], [-360.6, 457.4], [-365.3, 455.4], [-369.7, 454.1], [-374.4, 453.1], [-379.7, 452.9], [-384.7, 453.2], [-389.3, 453.9]])
    n = len(W)
    i = {tuple(p): k for k, p in enumerate(W)}
    a, b = i[(-339.1, 482.3)], i[(-393.0, 454.9)]
    # El arco de afuera va de una punta a la otra en el sentido del recorrido.
    outer = [k % n for k in range(a, a + (b - a) % n)] if (b - a) % n < 16 and W[(a + 1) % n] == [-340.7, 477.4] else [k % n for k in range(b, b + (a - b) % n)]
    c, d = i[(-386.4, 469.8)], i[(-355.9, 487.2)]
    inner = [k % n for k in range(c, c + (d - c) % n)] if W[(c + 1) % n] == [-380.3, 468.4] else [k % n for k in range(d, d + (c - d) % n)]
    FL, G, N = 4.2, 4.6, 13
    top = G + FL * N
    H = top + 3.0
    Lo, Li = path(W, outer), path(W, inner)
    k = bays(Lo, 1.9)
    rest = [e for e in range(n) if e not in outer and e not in inner]
    crown = [belt(top, 3.0, 0.3, 'losa'), belt(top - 0.12, 0.14, 0.5, 'losa')]
    masses = [mass(W, 0, H, 'blanco', [
        face(outer, smooth=True, rows=[row(G, FL, N, [[0, 0, k]], *(['w-paño'] * 5 + ['w-oscuro'] + ['w-paño'] * 7 + ['w-oscuro', 'w-oscuro'] + ['w-paño'] * 8)), row(0, 4.2, 1, [[0.6, -0.6, bays(Lo, 2.8)]], 'w-local')],
             belts=[belt(G - 0.75, 0.75, 0.3, 'losa'), *crown, belt(G + FL - 0.05, 0.1, 0.05, '#40696a', every=[FL, N - 1], faces='')], ribs=[rib(G, top, 0.07, 0.07, '#5a8080', spans=[[0, 0, k // 2]])]),
        face(inner, smooth=True, rows=[row(G, FL, N, [[1.0, -1.0, bays(Li, 2.2)]], 'w-ventana'), row(0, 4, 1, [[2, -2, bays(Li, 3.4)]], 'w-local')], belts=[belt(G - 0.4, 0.4, 0.2, 'losa'), belt(H - 0.4, 0.4, 0.2, 'losa')]),
        *[face([e], rows=[row(G, FL, N, [[path(W, [e]) / 2 - 1.6, path(W, [e]) / 2 + 1.6, 1]], 'w-ventana')], belts=[belt(H - 0.4, 0.4, 0.2, 'losa')]) for e in rest],
    ], roof='techo', parapet=[1.0, 0.3])]
    # El letrero, sobre la corona blanca, donde la curva mira al río.
    p, q = [-352.6, 462.2], [-346.2, 468.8]
    fr = Frame(p, q)
    if fr.uv([-363, 472.7])[1] < 0:
        fr = Frame(q, p)
    return {'id': 'wyndham', 'name': 'Wyndham', 'base': 3.8, 'masses': masses,
            'signs': [{'text': 'WYNDHAM', 'size': [9.0, 1.7], 'background': C['losa'], 'color': '#1d3f73', 'fill': 0.7, 'depth': 0, 'at': fr.at(fr.length / 2, -0.95), 'y': top + 1.55, 'angle': fr.out, 'glow': {'color': '#ffffff', 'intensity': 1.0}, 'source': 'Letras sobre el muro blanco de arriba: Mapillary kaartcam 2016-06-16 (?pKey=132657435563759); el lado del río: DECISIONES (lugar exacto estimado)'}],
            'source': 'Puerto Santa Ana. Guayaquil, Guayas, Ecuador.jpg (Commons, 2015-09-03, CC0): muro cortina curvo verde azulado con corona blanca; alto medido ahí contra The Point (62 m; OSM: 14 pisos). Lado de la calle: Mapillary kaartcam 2016-06-16 (?pKey=317715749749025)'}


def parqueo():
    K3, K0, K1, K2 = [-380.4, 514.6], [-478.1, 476.1], [-486.3, 496.6], [-388.6, 535.1]
    fr = Frame(K0, K3)
    if fr.uv(K1)[1] < 0:
        fr = Frame(K3, K0)
    L, D = fr.length, 22.0
    FL = 3.4
    corner = fr.uv(K3)[0] > L / 2  # el torreón azul, del lado del redondel
    t = (L - 5.5, L) if corner else (0, 5.5)
    s = (0, L - 5.5) if corner else (5.5, L)
    n = 12
    span = [[s[0] + 0.4, s[1] - 0.4 if s[1] < L else -0.4, n]]
    bands = [belt(FL - 0.55, 1.35, 0.35, 'crema', every=[FL, 3]), belt(FL - 0.6, 0.1, 0.5, 'crema', every=[FL, 3])]
    ring = fr.rect(0, L, 0, D)
    masses = [mass(ring, 0, FL * 4, 'crema', [
        face([0], rows=[row(0, FL, 1, span, 'k-bajo'), row(FL - 0.5, FL, 3, span, 'k-nivel')], belts=[*bands, belt(0, 0.6, 0.12, 'azul'), belt(FL * 4 - 0.35, 0.35, 0.8, 'azulborde')], ribs=[rib(0.6, 2.85, 0.11, 0.06, 'barrote', spans=[[s[0] + 0.5, s[1] - 0.5 if s[1] < L else -0.5, 250]])]),
        face([1, 3], rows=[row(FL - 0.5, FL, 3, [[1.0, -1.0, 3]], 'k-nivel')], belts=[*bands, belt(FL * 4 - 0.35, 0.35, 0.8, 'azulborde')]),
    ], roof='gris', parapet=[0.15, 0.3])]
    masses.append(mass(fr.rect(t[0], t[1], -0.6, 6.0), 0, FL * 4 + 1.6, 'azul', [face([0], rows=[row(0.0, 3, 1, [[1.2, -1.2, 1]], 'k-bajo')])], roof='gris', parapet=[0.3, 0.25]))
    return {'id': 'edificio-de-parqueo', 'name': 'Edificio de parqueo', 'base': 4.2, 'masses': masses,
            'source': 'Mapillary kaartcam 2016-06-16 (?pKey=809730416346186, ?pKey=804670003543695): zócalo azul, barrotes crema, antepechos crema y esquina azul, sin carteles; OSM: 4 pisos'}


def maxximus():
    A, B, Cc, D = [-379.3, 392.2], [-360.6, 426.2], [-410.4, 449.6], [-430.1, 413.4]
    block = [[-430.1, 413.4], [-410.4, 449.6], [-424.9, 476.8], [-460.4, 460.9], [-449.9, 435.2], [-442.1, 416.9]]
    core = Frame([-404.5, 409.5], [-391.0, 434.0])
    if core.uv([-420, 430])[1] < 0:
        core = Frame([-391.0, 434.0], [-404.5, 409.5])
    ring = [A, B, Cc, D]
    ledge = inset(outward(ring), -1.3)
    masses = [mass(outward(block), 0, 41.0, 'hormigon', [face(range(6), belts=[belt(3.6, 0.3, 0.06, 'hormigonclaro', every=[3.6, 11])])], pattern='slabs', scale=[1.0, 2.4], roof='hormigonbajo', parapet=[0.9, 0.2])]
    return {'id': 'maxximus', 'name': 'Torre Maxximus (en obra)', 'base': 2.1, 'masses': masses,
            'plates': [{'ring': ledge, 'y': 6.4, 'h': 0.7, 'color': 'hormigonclaro', 'soffit': 'hormigonbajo'}],
            'frame': {'ring': ring, 'floors': 43, 'height': 155.0, 'slab': 0.32, 'overhang': 1.2,
                      'waves': [{'edge': 0, 'sag': 5.2, 'swing': 2.4, 'period': 26, 'phase': 4}, {'edge': 1, 'sag': 0.5, 'swing': 0.7, 'period': 17, 'phase': 0}, {'edge': 3, 'sag': 0.5, 'swing': 0.7, 'period': 21, 'phase': 8}],
                      'columns': {'along': [0.045, 0.33, 0.67, 0.955], 'deep': [0.17, 0.37, 0.56, 0.75, 0.94], 'size': [1.15, 1.7], 'color': 'hormigonclaro'},
                      'core': {'ring': core.rect(0, core.length, 0, 11), 'over': 2.5, 'color': 'hormigonbajo'},
                      'infill': {'floors': 14, 'share': 0.25, 'color': 'bloque'},
                      'color': 'hormigonclaro', 'soffit': 'hormigonbajo',
                      'nets': {'floors': 3, 'out': 1.6, 'over': 2.2, 'color': 'malla'}, 'rebar': {'h': 2.2, 'spacing': 1.6, 'color': 'varilla'}},
            'crane': {'at': core.at(core.length / 2, 14.5), 'y': [120, 182], 'jib': [46, 13], 'turn': 205, 'size': 2.0, 'color': 'grua', 'weight': 'contrapeso'},
            'source': 'Torre Maxximus.jpg (Demmerittto, 2025-09-08, CC BY 4.0): pilares, losas en arco hacia el río, mallas y cuerpo ciego; Puerto Santa Ana, Guayaquil.jpg (Commons, 2026-03-29, CC0): silueta y grúa. 43 pisos y 155 m: DECISIONES (Wikipedia, 2026-12-08). En `frame`: `floors` y `height`, porque sube cada mes; la grúa, en `crane`'}


def emporium():
    N = outward([[-498.7, 358.5], [-492.9, 373.1], [-457.1, 358.9], [-459.3, 354.5], [-464.0, 349.9], [-470.1, 348.7], [-477.4, 349.7]])
    i = {tuple(p): k for k, p in enumerate(N)}
    e = lambda a, b: i[a] if (i[a] + 1) % 7 == i[b] else i[b]
    south = e((-492.9, 373.1), (-457.1, 358.9))
    west = e((-498.7, 358.5), (-492.9, 373.1))
    curve = [k for k in range(7) if k not in (south, west)]
    # Seguidos en el sentido del recorrido.
    while (curve[0] - 1) % 7 in curve:
        curve = curve[1:] + curve[:1]
    FL, G, n = 3.7, 6.2, 20
    H = G + FL * n + 1.2
    Lc = path(N, curve)
    cap_ = [belt(H - 0.35, 0.35, 0.25, 'losa')]
    base = [belt(5.7, 0.5, 0.25, 'gris')]
    return {'id': 'emporium', 'name': 'Emporium', 'base': 2.75, 'masses': [
        mass(N, 0, H, 'blanco', [
            face([south], rows=[row(G, FL, n, [[0.8, 7.7, 1], [8.4, 15.4, 1], [16.2, 23.4, 1]], 'e-larga'), row(G, FL, n, [[26.4, 29.1, 1], [32.6, 35.2, 1]], 'e-chica'), row(0, 5, 1, [[1.2, -1.2, 9]], 'b-lobby')], belts=[*cap_, *base], ribs=[rib(G, H, 0.06, 0.04, 'gris', s=[8.05])]),
            face([west], rows=[row(G, FL, n, [[4.0, -4.0, 2]], 'e-chica')], belts=[*cap_, *base]),
            face(curve, smooth=True, rows=[row(G, FL, n, [[0.6, -0.6, bays(Lc, 2.6)]], 'e-curva'), row(0, 5, 1, [[1.0, -1.0, bays(Lc, 3.2)]], 'b-lobby')], belts=[*cap_, *base, belt(G + 0.0, 0.5, 0.18, 'losa', every=[FL, n])]),
        ], roof='techo', parapet=[0.8, 0.3]),
        mass(inset(outward([[-492.9, 370.0], [-478.0, 364.0], [-480.5, 357.5], [-495.0, 363.5]]), 0.4), H - 0.8, H + 3.4, 'blanco', roof='techo'),
    ], 'source': 'Puerto Santa Ana. Guayaquil, Guayas, Ecuador.jpg (Commons, 2015-09-03, CC0) y Mapillary kaartcam 2016-06-16 (?pKey=317715749749025): torre blanca con ventanas oscuras corridas; unos 80 m y 3,7 m por piso medidos ahí contra The Point. Vidrio azul oscuro y zócalo gris: DECISIONES. Lado norte: estimado'}


def bellini(key, name, sw, se, nw, ne, free, corner='right', back=None):
    """Una torre: podio de bandas blancas, vidrio negro arriba, dos planos blancos que suben y la esquina con líneas de losa.

    `sw` → `se` es el frente sureste (de izquierda a derecha visto desde afuera); `free`, los lados que dan al aire
    (0 = sureste, 1 = punta derecha, 2 = noroeste, 3 = punta izquierda); `corner`, la punta con la esquina de líneas.
    """
    ring = [sw, se, ne, nw]
    fr = Frame(sw, se)
    L, D = fr.length, (math.dist(se, ne) + math.dist(sw, nw)) / 2
    G, PF, NP = 5.2, 3.75, 6
    P = G + PF * NP
    FL, N = 4.15, 10
    H = P + FL * N
    masses = []

    def podium(length, lobby=True):
        rows = [row(G, PF, NP, [[0.5, -0.5, bays(length, 3.6)]], 'b-podio')]
        if lobby:
            rows.append(row(0, 5, 1, [[0.8, -0.8, bays(length, 3.4)]], 'b-lobby'))
        return dict(rows=rows, belts=[belt(G - 0.55, 1.75, 0.4, 'blanco', every=[PF, NP + 1])])

    def upper(length, lined):
        """`lined`: tramo [desde, hasta] con las líneas blancas de losa."""
        b = [belt(P + FL - 0.35, 0.35, 0.16, 'losa', every=[FL, N - 1], at=lined)] if lined else []
        return dict(rows=[row(P, FL, N, [[0, 0, bays(length, 1.8)]], 'b-paño')], belts=[*b, belt(H - 0.5, 0.55, 0.3, 'losa')])

    tower = inset(ring, 0.45)
    tl = [math.dist(tower[k], tower[(k + 1) % 4]) for k in range(4)]
    line = {0: [-6.3, 0] if corner == 'right' else [0, 6.3], 1: [0, 0] if corner == 'right' else None, 2: [0, 6.3] if corner == 'right' else [-6.3, 0], 3: [0, 0] if corner == 'left' else None}
    line = {k: ([0, tl[k]] if v == [0, 0] else v) for k, v in line.items()}
    masses.append(mass(ring, 0, P + 0.65, 'blancofrio', [face([k], **podium(math.dist(ring[k], ring[(k + 1) % 4]))) for k in free], roof='techo', parapet=[0.1, 0.3]))
    masses.append(mass(tower, P + 0.5, H, 'grisoscuro', [face([k], **upper(tl[k], line[k])) for k in free], roof='techo', parapet=[0.5, 0.3]))
    bk = Frame(ne, nw)
    for frame, side in ((fr, 0), (bk, 2)):
        if side not in free:
            continue
        right = (corner == 'right') == (side == 0)
        pos = (lambda a, b: (frame.length - b, frame.length - a)) if right else (lambda a, b: (a, b))
        p0, p1 = pos(6.4, 8.2)
        masses.append(mass(frame.rect(p0, p1, -0.95, 1.5), 0, H + 2.6, 'blanco', ghost=True))
        w0, w1 = pos(13.4, 19.4)
        masses.append(mass(frame.rect(w0, w1, -0.95, 3.0), 0, H + 3.4, 'blanco', [face([0], ribs=[rib(5, H + 3, 0.05, 0.03, 'gris', s=[3.0])])], ghost=True, roof='techo'))
        masses.append(mass(frame.rect(*pos(-0.4, 6.4), -0.2, 5.0), H - 0.05, H + 0.6, 'losa', ghost=True, soffit='losa'))
    masses.append(mass(fr.rect(L * 0.38, L * 0.62, D * 0.32, D * 0.7), H - 0.5, H + 4.0, 'blancofrio', roof='techo'))
    end = {'right': 1, 'left': 3}[corner]
    plates = []
    if end in free:
        e = Frame(ring[end], ring[(end + 1) % 4])
        plates.append({'ring': e.rect(2.0, e.length - 2.0, -4.2, 0.0), 'y': 4.4, 'h': 0.45, 'color': 'losa', 'soffit': 'blanco'})
    posts = [{'at': [e.at(u, -3.7) for u in (3.0, e.length / 2, e.length - 3.0)], 'y': [0, 4.4], 'size': [0.35], 'round': 12, 'color': 'losa'}] if plates else []
    return {'id': key, 'name': name, 'base': back or 2.75, 'masses': masses, 'plates': plates, 'posts': posts,
            'source': 'Puerto Santa Ana. Guayaquil, Guayas, Ecuador.jpg (Commons, 2015-09-03, CC0) y Puerto Santa Ana, Guayaquil.jpg (Commons, 2026-03-29, CC0): podio de bandas blancas, vidrio oscuro con líneas de losa y dos planos blancos que suben; alto medido ahí contra The Point (~71 m; OSM: 17 pisos). ' + ('Los lados que no se ven en ellas: estimados' if key in ('bellini-i', 'bellini-iii') else 'Sin foto propia: igual a Bellini I y III, del mismo conjunto (estimado)')}


BASE_N = 2.75
rio = [*riverfront(), wyndham(), parqueo()]
write('psa-rio', 'Ciudad del Río, frente al paseo', {'near': 230, 'far': 620}, C, {k: O[k] for k in O if k[0] in 'rwk'}, {}, RAILS, rio, [PLANO, 'Fotos en `source` de cada edificio'], [])
# El cerco de la obra, de plancha, pegado a la vereda. Sin foto a la altura de la calle: alto y color neutros (estimado), y sin letreros.
C['plancha'] = '#a9b1b3'
lote = inset(outward([[-430.1, 413.4], [-442.1, 416.9], [-449.9, 435.2], [-460.4, 460.9], [-424.9, 476.8], [-410.4, 449.6], [-360.6, 426.2], [-379.3, 392.2]]), -1.2)
cerco = {'id': 'cerco-maxximus', 'name': 'Cerco de la obra', 'base': 2.1, 'masses': [
    mass(f.rect(-0.05, f.length + 0.05, 0, 0.1), 0, 2.5, 'plancha', pattern='slabs', scale=[1.1, 2.5]) for f in (Frame(a, b) for a, b in zip(lote, lote[1:] + lote[:1]))],
    'source': 'Estimado: toda obra de la ciudad lleva cerco; medidas neutras'}
BUSTOS = [('Busto de Mahatma Gandhi', 'n5908212789', [-362.6, 371.0], 2.39, [0.94, 0.34]), ('Busto de Galo Plaza Lasso', 'n6418457866', [-429.7, 339.5], 2.39, [0.94, 0.34])]
C['bronce'], C['pedestal'] = '#38332c', '#8f8d87'
pedestales = {'id': 'bustos', 'name': 'Pedestales de los bustos', 'base': 2.39, 'masses': [
    m for _, _, (x, z), y, _ in BUSTOS for m in (
        mass([[x - 0.42, z - 0.42], [x + 0.42, z - 0.42], [x + 0.42, z + 0.42], [x - 0.42, z + 0.42]], 0, y - 2.39 + 0.18, 'pedestal'),
        mass([[x - 0.3, z - 0.3], [x + 0.3, z - 0.3], [x + 0.3, z + 0.3], [x - 0.3, z + 0.3]], y - 2.39 + 0.17, y - 2.39 + 1.32, 'pedestal'))],
    'source': 'OpenStreetMap: lugar. Sin foto: pedestal y busto neutros (estimado), sin letras'}
write('psa-maxximus', 'Torre Maxximus', {'near': 260, 'far': 700}, C, {'m-hueco': O['m-hueco']}, {}, {}, [maxximus(), cerco, pedestales], [PLANO, 'DECISIONES: 43 pisos y 155 m, en obra'], [],
      [{'id': 'busto', 'name': n, 'at': p, 'y': y + 1.27, 'face': f, 'solid': 0.4, 'source': f'OpenStreetMap ({o}): lugar. Sin foto: busto neutro (estimado)'} for n, o, p, y, f in BUSTOS], 190)
bell = [
    emporium(),
    bellini('bellini-i', 'Bellini I', [-462.2, 321.5], [-420.6, 302.8], [-472.7, 295.9], [-430.3, 278.0], [0, 1, 2]),
    bellini('bellini-ii', 'Bellini II', [-504.3, 338.6], [-462.2, 321.5], [-514.8, 313.0], [-472.7, 295.9], [0, 3, 2], 'left'),
    bellini('bellini-iii', 'Bellini III', [-491.0, 260.9], [-445.2, 243.1], [-500.8, 237.0], [-454.7, 220.8], [0, 1, 2]),
    bellini('bellini-iv', 'Bellini IV', [-528.5, 276.0], [-491.0, 260.9], [-538.3, 252.2], [-500.8, 237.0], [0, 3, 2], 'left'),
    bellini('spazio', 'Spazio', [-514.8, 313.0], [-488.4, 302.3], [-528.5, 276.0], [-503.3, 265.8], [1, 3], 'left'),
]
clear = [[p for p in m['ring']] for b in bell for m in b['masses'][:1]]
# Cuatro casetas de los datos (14 m²) entre Bellini I y The Point: el juego les pondría letreros de puesto.
clear += [[[-420.1, 336.6], [-419.0, 332.8], [-422.7, 331.8], [-423.8, 335.6]], [[-437.3, 335.6], [-436.3, 332.2], [-440.3, 331.1], [-441.2, 334.5]], [[-430.9, 335.5], [-430.5, 332.5], [-434.7, 332.0], [-435.1, 334.9]], [[-429.2, 334.6], [-424.8, 335.8], [-423.8, 332.4], [-428.2, 331.2]]]
write('psa-bellini', 'Ciudad del Río, norte', {'near': 260, 'far': 700}, C, {k: O[k] for k in O if k[0] in 'eb'}, {}, RAILS, bell, [PLANO, 'Fotos en `source` de cada edificio'], [[q[:2] for q in r] for r in clear])
