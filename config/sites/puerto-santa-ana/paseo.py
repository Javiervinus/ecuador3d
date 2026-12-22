# Los edificios bajos del paseo: Barlovento, El Astillero, Torreón, Sotavento, Los Silos y las casas del final de Las Peñas.
C = {
    'durazno': '#b8a088', 'ocre': '#8e6a41', 'blanco': '#c9c9c4', 'gris': '#8f9294', 'acero': '#5d6468', 'azulviga': '#1f3a52', 'cielo': '#a9a69c', 'techo': '#85827a',
    'zocalo': '#3b3a38', 'crema': '#b4b299', 'cremaclaro': '#bcbaa5', 'verde': '#4b6350', 'verdeclaro': '#6d8570', 'marmol': '#c3c0b8', 'basalto': '#4a463f', 'amarillo': '#b4a152',
    'salmon': '#aa6864', 'ladrillo': '#844f42', 'grisclaro': '#a4a3a1', 'marfil': '#bab29f', 'toldorojo': '#5a2431', 'toldoazul': '#152c55',
    'sol': '#baa680', 'azul': '#27507f', 'piedra': '#ac8766', 'piedraclara': '#b69e82', 'raya': '#b3aca0', 'silos': '#b6998e', 'silosmarco': '#c0b8a9', 'balcon': '#bcb6a5',
    'casa': '#b6ac8e', 'casagris': '#7f8579', 'pilsener': '#54585a', 'casajunta': '#5d6163', 'naranja': '#b07c48', 'casablanca': '#b7b2a4', 'casaocre': '#a98a57', 'casaazul': '#7d939c', 'casarosa': '#ab8c84', 'casaverde': '#8c9a86', 'teja': '#7d4a35', 'hierro': '#1d1f20', 'bronce': '#38332c',
}
B3 = {'w': 0.05, 'out': 0.05, 'color': 'blanco'}
O = {
    # Barlovento
    'b-ventana': opening(0, 2.2, 0.85, 0.14, 'oscuro', [2, 1], bars={'n': [2, 3], **B3}),
    'b-alta': opening(0, 2.75, 0.7, 0.14, 'oscuro', [2, 1], bars={'n': [2, 4], **B3}),
    'b-atico': opening(0, 1.7, 0.7, 0.1, 'oscuro', [2, 1], bars={'n': [2, 2], **B3}),
    'b-vitrina': opening(0, 3.2, 0.15, 0.1, 'vitrina', [1, 1], bars={'n': [1, 4], 'w': 0.07, 'out': 0.06, 'color': 'blanco'}),
    # El Astillero
    'a-arco': opening(8.2, 9.5, 0, 0.35, 'apagado', [1, 1], arch=1.1, bars={'n': [6, 8], 'w': 0.05, 'out': 0.03, 'color': '#23292d', 'far': False}),
    'a-tira': opening(2.2, 11.0, 0, 0.3, 'apagado', [1, 1], arch=0.25, bars={'n': [2, 9], 'w': 0.05, 'out': 0.03, 'color': '#23292d'}),
    'a-tirab': opening(2.2, 7.2, 0, 0.3, 'apagado', [1, 1], arch=0.25, bars={'n': [2, 6], 'w': 0.05, 'out': 0.03, 'color': '#23292d'}),
    'a-paño': opening(0, 9.4, 0, 0.3, 'apagado', [1, 1], bars={'n': [4, 8], 'w': 0.05, 'out': 0.03, 'color': '#23292d'}),
    'a-cuadrada': opening(1.9, 1.5, 0, 0.2, 'apagado', [2, 1], frame={'w': 0.16, 'out': 0.08, 'color': 'amarillo'}, bars={'n': [2, 1], 'w': 0.05, 'out': 0.04, 'color': 'blanco'}),
    'a-porton': opening(3.4, 3.2, 0.05, 0.6, 'cerrada', [1, 1], bars={'n': [4, 3], 'w': 0.09, 'out': 0.06, 'color': 'amarillo'}),
    'a-entrada': opening(7.6, 3.3, 0.05, 0.5, 'cerrada', [1, 1], bars={'n': [6, 2], 'w': 0.08, 'out': 0.06, 'color': 'blanco'}),
    'a-reja': opening(3.2, 1.9, 0.1, 0.12, 'metal', [1, 1], bars={'n': [4, 8], 'w': 0.05, 'out': 0.03, 'color': '#2b3230'}),
    # Torreón
    't-paño': opening(0, 15.0, 0, 0.35, 'oscuro', [5, 12], lit=[3, 4], bars={'n': [5, 16], 'w': 0.075, 'out': 0.06, 'color': 'blanco', 'far': True}),
    't-arco': opening(0, 14.2, 0, 0.35, 'oscuro', [5, 12], lit=[3, 4], arch=0.9, bars={'n': [5, 16], 'w': 0.075, 'out': 0.06, 'color': 'blanco', 'far': True}),
    't-tira': opening(0, 18.6, 0, 0.3, 'oscuro', [2, 18], lit=[1, 6], bars={'n': [2, 19], 'w': 0.07, 'out': 0.05, 'color': 'blanco', 'far': True}),
    't-vitrina': opening(0, 3.3, 0.1, 0.12, 'vitrina', [1, 1], bars={'n': [2, 3], 'w': 0.07, 'out': 0.05, 'color': 'grisclaro'}),
    't-atico': opening(0, 0.9, 0, 0.2, 'oscuro', [3, 1]),
    't-ojo': opening(0.55, 0.4, 0, 0.25, 'hueco', [1, 1]),
    't-ventana': opening(1.5, 1.6, 0.9, 0.18, 'oscuro', [2, 1], frame={'w': 0.14, 'out': 0.06, 'color': 'marfil'}, bars={'n': [2, 1], 'w': 0.05, 'out': 0.04, 'color': 'blanco'}),
    # Sotavento
    's-ventana': opening(1.05, 1.65, 0.75, 0.16, 'oscuro', [2, 2], bars={'n': [2, 2], 'w': 0.05, 'out': 0.05, 'color': 'blanco'}, ledge={'h': 0.1, 'out': 0.1, 'over': 0.08, 'color': 'raya'}, hood={'h': 0.13, 'out': 0.12, 'over': 0.17, 'color': 'raya', 'key': True}),
    's-azul': opening(1.0, 1.6, 0.8, 0.14, 'oscuro', [2, 2], bars={'n': [2, 2], 'w': 0.05, 'out': 0.05, 'color': 'blanco'}),
    's-angosta': opening(0.78, 1.6, 0.8, 0.14, 'oscuro', [2, 2], bars={'n': [2, 2], 'w': 0.045, 'out': 0.05, 'color': 'blanco'}),
    's-puerta': opening(1.9, 2.3, 0.05, 0.16, 'oscuro', [2, 1], bars={'n': [2, 3], 'w': 0.06, 'out': 0.05, 'color': 'blanco'}, hood={'h': 0.14, 'out': 0.12, 'over': 0.17, 'color': 'raya', 'key': True}),
    's-estrella': opening(0.95, 0.95, 1.35, 0.14, 'oscuro', [1, 1], bars={'n': [2, 2], 'w': 0.055, 'out': 0.05, 'color': 'blanco', 'cross': True}),
    's-tira': opening(1.9, 11.6, 0, 0.25, 'oscuro', [2, 14], lit=[1, 4], frame={'w': 0.22, 'out': 0.1, 'color': 'raya'}, bars={'n': [2, 14], 'w': 0.06, 'out': 0.05, 'color': 'blanco', 'far': True}),
    's-rejilla': opening(0.8, 0.4, 2.55, 0.08, 'hueco', [1, 3], bars={'n': [1, 4], 'w': 0.04, 'out': 0.04, 'color': 'azul'}),
    's-vitrina': opening(2.5, 3.0, 0.1, 0.25, 'vitrina', [1, 1], bars={'n': [3, 3], 'w': 0.07, 'out': 0.06, 'color': 'raya'}),
    's-alta': opening(0.75, 0.75, 2.3, 0.14, 'oscuro', [1, 1], frame={'w': 0.09, 'out': 0.05, 'color': 'piedraclara'}, bars={'n': [1, 1], 'w': 0.05, 'out': 0.04, 'color': 'raya'}),
    's-cuadro': opening(0.55, 0.55, 0.35, 0.08, 'metal', [1, 1]),
    # Los Silos
    'l-ventana': opening(0.75, 1.45, 0.8, 0.14, 'oscuro', [1, 2], frame={'w': 0.13, 'out': 0.06, 'color': 'silosmarco'}),
    'l-eje': opening(0.55, 1.35, 0.85, 0.14, 'oscuro', [1, 1]),
    'l-puerta': opening(0.95, 2.1, 0.02, 0.14, 'puerta', [1, 1]),
    'l-local': opening(1.7, 2.2, 0.05, 0.16, 'oscuro', [2, 1]),
    'l-portal': opening(2.9, 5.9, 0, 1.0, 'oscuro', [2, 4], jamb='silosmarco', bars={'n': [2, 4], 'w': 0.06, 'out': 0.05, 'color': 'grisclaro'}),
    # Casas
    'c-doble': opening(1.05, 1.95, 0.75, 0.18, 'oscuro', [2, 1], frame={'w': 0.16, 'out': 0.08, 'color': 'casablanca'}),
    'c-reja': opening(1.15, 2.4, 0.6, 0.2, 'oscuro', [1, 1], bars={'n': [6, 2], 'w': 0.03, 'out': 0.14, 'color': 'hierro'}),
    'c-ancha': opening(2.6, 1.9, 0.75, 0.2, 'oscuro', [3, 1], frame={'w': 0.14, 'out': 0.08, 'color': 'casablanca'}),
    'c-puerta': opening(1.5, 2.6, 0.02, 0.18, 'puerta', [2, 3], frame={'w': 0.2, 'out': 0.08, 'color': 'naranja'}),
    'c-simple': opening(1.0, 1.4, 0.95, 0.16, 'oscuro', [2, 1], frame={'w': 0.1, 'out': 0.05, 'color': 'casablanca'}),
    'c-larga': opening(1.05, 2.35, 0.08, 0.18, 'oscuro', [2, 3], frame={'w': 0.13, 'out': 0.06, 'color': 'casablanca'}),
    'c-fondo': opening(1.0, 1.4, 0.95, 0.16, 'oscuro', [2, 1]),
    'c-llana': opening(1.0, 2.2, 0.02, 0.14, 'puerta', [1, 2]),
}
RAILS = {
    'aspas': {'kind': 'cross', 'h': 1.0, 'post': 1.35, 'size': 0.055, 'color': 'blanco'},
    'tubo': {'kind': 'tubes', 'h': 1.0, 'post': 1.6, 'size': 0.045, 'color': 'gris', 'lines': 4},
    'silos': {'kind': 'tubes', 'h': 0.55, 'post': 1.2, 'size': 0.05, 'color': 'acero', 'lines': 2},
    'balaustres': {'kind': 'balusters', 'h': 0.95, 'post': 1.2, 'size': 0.1, 'color': 'casablanca'},
    'hierro': {'kind': 'bars', 'h': 0.95, 'post': 0.2, 'size': 0.03, 'color': 'hierro'},
}
F = {}


def barlovento():
    ring = outward([[-169.8, 692.9], [-142.7, 689.0], [-134.8, 733.7], [-163.1, 738.2]])
    # Quedan: sur, este (río), norte y oeste según el recorrido; se nombran por su medio.
    n = len(ring)
    mid = [((ring[i][0] + ring[(i + 1) % n][0]) / 2, (ring[i][1] + ring[(i + 1) % n][1]) / 2) for i in range(n)]
    south, east = max(range(n), key=lambda i: mid[i][1]), max(range(n), key=lambda i: mid[i][0])
    north, west = min(range(n), key=lambda i: mid[i][1]), min(range(n), key=lambda i: mid[i][0])
    G, FL, N = 4.25, 3.3, 3
    top = G + FL * N
    groups = {  # tramos de ventanas de cada lado [desde, hasta, cuántas]
        south: [[0.75, 11.05, 6], [12.0, 18.9, 4], [19.75, 28.0, 5]],
        north: [[0.6, 2.2, 1], [3.1, 10.1, 4], [10.9, 17.9, 4], [18.8, 24.0, 3], [24.9, 26.6, 1]],
        east: [[0.8, 5.8, 3], [6.8, 15.2, 5], [16.2, 19.5, 2], [20.6, 29.0, 5], [30.0, 38.4, 5], [39.4, 44.5, 3]],
        west: [[0.8, 7.6, 4], [8.7, 17.1, 5], [18.2, 26.6, 5], [27.7, 36.1, 5], [37.2, 44.9, 4]],
    }
    boxes = {south: (11.5, 19.35), north: (10.4, 18.4), east: (15.7, 29.5), west: (17.6, 27.2)}
    faces = []
    for e in range(n):
        spans = groups[e]
        faces.append(face([e], rows=[row(G, FL, N, spans, 'b-ventana')],
                          ribs=[rib(G + 0.25, G + 3.05, 0.13, 0.13, 'blanco', every=[FL, N], spans=spans, far=True)],
                          belts=[belt(G - 0.05, 0.28, 0.12, 'durazno'), belt(top - 0.12, 0.12, 0.06, 'durazno')],
                          racks=[{'y': [G - 0.02], 'out': 1.0, 'rise': 0.1, 'slats': 6, 'thick': 0.05, 'brackets': 4.4, 'color': 'blanco', 'steel': 'grisclaro', 'tie': 0},
                                 {'y': [G + 2.72 + FL * k for k in range(N)], 'at': [0.2, -0.2], 'out': 1.35, 'rise': 0.12, 'slats': 8, 'thick': 0.05, 'brackets': 2.9, 'color': 'blanco', 'steel': 'grisclaro', 'tie': 0.75}]))
    masses = [mass(ring, G - 0.35, top, 'durazno', faces, soffit='cielo', roof='techo', parapet=[0.02, 0.3], rail={'kind': 'tubo', 'edges': list(range(n)), 'inset': 0.25})]
    # Planta baja de vidrio, metida detrás de los pilares.
    low = inset(ring, 3.1)
    masses.append(mass(low, 0, G - 0.3, 'zocalo', [face([e], rows=[row(0, 3.6, 1, [[0.3, -0.3, max(1, round((math.dist(low[e], low[(e + 1) % n]) - 0.6) / 2.4))]], 'b-vitrina')]) for e in range(n)]))
    # Ático metido, con su cubierta de alas inclinadas, y los cuerpos altos al medio de cada frente.
    A = 3.05
    attic = inset(ring, 3.0)
    masses.append(mass(attic, top - 0.1, top + A, 'durazno', [face([e], rows=[row(top, A, 1, [[1.2, -1.2, max(2, round((math.dist(attic[e], attic[(e + 1) % n]) - 2.4) / 1.75))]], 'b-atico')]) for e in range(n)], roof='techo', parapet=[0.15, 0.2]))
    plates, beams = [], []
    for e in range(n):
        fr = Frame(ring[e], ring[(e + 1) % n])
        u0, u1 = boxes[e]
        L = fr.length
        k = max(2, round((u1 - u0 - 1.2) / 1.75))
        masses.append(mass(fr.rect(u0, u1, 0.0, 6.0), top, top + 4.6, 'durazno', [
            face([0], rows=[row(top, 4.6, 1, [[0.6, -0.6, k]], 'b-alta')], ribs=[rib(top + 0.1, top + 3.45, 0.13, 0.13, 'blanco', spans=[[0.6, -0.6, k]], far=True)],
                 racks=[{'y': [top + 3.55], 'at': [-0.0, 0], 'out': 1.35, 'rise': 0.12, 'slats': 8, 'thick': 0.05, 'brackets': 2.6, 'color': 'blanco', 'steel': 'grisclaro', 'tie': 0.7}])], roof='techo', parapet=[0.4, 0.25]))
        # Alas: del muro del ático al canto, subiendo hacia afuera; en las esquinas cierran a inglete.
        yin, yout, v0, v1 = top + 2.55, top + 3.3, -0.9, 3.3
        for a, b, corner in ((None, u0, 'a'), (u1, None, 'b')):
            p = [(a if a is not None else v0, v0), (b if b is not None else L - v0, v0), (b if b is not None else L - v1, v1), (a if a is not None else v1, v1)]
            plates.append({'ring': fr.ring(p), 'heights': [yout, yout, yin, yin], 'h': 0.12, 'color': 'azulviga', 'top': 'techo', 'soffit': 'cielo'})
            lo, hi = (0.4, b) if a is None else (a, L - 0.4)
            m = max(1, round((hi - lo) / 3.6))
            for i in range(m + 1):
                u = lo + (hi - lo) * i / m
                if (a is None and u < 2.6) or (a is not None and u > L - 2.6):
                    continue
                beams.append([fr.p3(u, yin - 0.12, 3.05), fr.p3(u, yout - 0.12, -0.8)])
        # La viga de la limatesa, en la esquina.
        beams.append([fr.p3(3.05, yin - 0.12, 3.05), fr.p3(-0.8, yout - 0.12, -0.8)])
        beams.append([fr.p3(-0.75, yout - 0.1, -0.75), fr.p3(u0, yout - 0.1, -0.75)])
        beams.append([fr.p3(u1, yout - 0.1, -0.75), fr.p3(L + 0.75, yout - 0.1, -0.75)])
    posts = []
    for e in range(n):
        fr = Frame(ring[e], ring[(e + 1) % n])
        m = max(2, round((fr.length - 2.4) / 8.6))
        for i in range(m):
            posts.append({'at': [fr.at(1.2 + (fr.length - 2.4) * i / m, 1.0)], 'y': [0, G - 0.35], 'size': [0.85, 0.75], 'head': [1.55, 1.0], 'turn': fr.turn, 'color': 'ocre', 'foot': {'h': 0.12, 'out': 0.04, 'color': 'zocalo'}})
    return {
        'id': 'barlovento', 'name': 'Barlovento', 'base': 2.6, 'masses': masses, 'plates': plates, 'posts': posts, 'beams': [{'lines': beams, 'size': [0.16, 0.24], 'color': 'azulviga', 'far': True}],
        'source': 'Edificio Barlovento.jpg y Edificio en Puerto Santa Ana.jpg (Freddy eduardo, 2024-02-02, CC BY-SA 4.0), Barlovento (1) y (2) (el mismo, 2013-06-30, CC BY-SA 3.0): ventanas por tramos, lamas, planta baja y cubierta. Lado oeste: estimado',
    }


def astillero():
    Q = [[-173.5, 710.3], [-197.1, 713.6], [-193.7, 742.4], [-188.2, 741.8], [-187.2, 746.4], [-173.0, 745.3], [-173.9, 738.9], [-168.5, 738.7]]
    ring = outward(Q)
    P0 = 1.92  # la plataforma alta, sobre la planta baja
    front = Frame([-187.2, 746.4], [-173.0, 745.3])
    side = Frame([-168.5, 738.7], [-173.5, 710.3])
    top, high = 18.6, 20.4
    cream = [belt(6.5, 0.35, 0.28, 'verdeclaro'), belt(6.15, 0.35, 0.16, 'verde')]
    crown = lambda y: [belt(y - 1.75, 0.22, 0.2, 'verde'), belt(y - 1.45, 0.4, 0.38, 'verdeclaro'), belt(y - 0.12, 0.12, 0.12, 'verdeclaro')]
    joints = lambda *ys: [belt(y, 0.05, 0.02, '#98906a', at=at) for y in ys for at in ([0, 2.45], [10.75, 0])]
    # Cuerpo del arco, el bajo de atrás y la banda de piedra del lado del callejón.
    body = [p for p in ring]
    i7, i0 = body.index([-168.5, 738.7]), body.index([-173.5, 710.3])
    e_side = i7 if body[(i7 + 1) % 8] == [-173.5, 710.3] else i0
    masses = []
    main = front.rect(0, 14.24, 0, 8.0)
    masses.append(mass(main, 0, high, 'crema', [
        face([0], rows=[row(7.0, 13, 1, [[2.2, 11.0, 1]], 'a-arco')], belts=[*cream, *crown(high), *joints(9.6, 13.0, 16.4)]),
        face([1], rows=[row(7.0, 13, 1, [[0.6, 3.4, 1]], 'a-tira')], belts=[*cream, *crown(high)]),
        face([3], belts=[*cream, *crown(high), belt(9.6, 0.05, 0.02, '#98906a'), belt(13.0, 0.05, 0.02, '#98906a'), belt(16.4, 0.05, 0.02, '#98906a')]),
    ], parapet=[0.7, 0.3], roof='techo'))
    back = outward([[-173.5, 710.3], [-197.1, 713.6], [-193.7, 742.4], [-188.2, 741.8], [-173.9, 738.9], [-168.5, 738.7]])
    names = {tuple(p): k for k, p in enumerate(back)}

    def edge(a, b):
        i, j = names[a], names[b]
        return i if (i + 1) % len(back) == j else j

    E, S, N, W = edge((-168.5, 738.7), (-173.5, 710.3)), edge((-173.9, 738.9), (-168.5, 738.7)), edge((-173.5, 710.3), (-197.1, 713.6)), edge((-197.1, 713.6), (-193.7, 742.4))
    masses.append(mass(back, 0, top, 'crema', [
        face([E], rows=[row(6.95, 13, 1, [[1.2, 7.6, 1], [9.6, 18.8, 1], [20.8, 27.4, 1]], 'a-paño'), row(0, 4.5, 1, [[3.2, 8.2, 1], [11.6, 16.6, 1], [20.0, 25.0, 1]], 'a-porton')], belts=[*cream, *crown(top)],
             ribs=[rib(6.9, top - 1.8, 0.35, 0.18, 'cremaclaro', s=[0.6, 8.6, 19.8, 28.2], far=True)]),
        face([S], rows=[row(7.0, 9, 1, [[1.4, 4.4, 1]], 'a-tirab'), row(15.0, 2, 1, [[1.6, 4.4, 1]], 'a-cuadrada')], belts=[*cream, *crown(top)]),
        face([N], rows=[row(8.0, 3.3, 3, [[2.5, 20.5, 5]], 'b-ventana'), row(0, 4.5, 1, [[6, 11, 1]], 'a-porton')], belts=[*cream, *crown(top)]),
        face([W], belts=crown(top)),
    ], parapet=[0.7, 0.3], roof='techo'))
    # Zócalo de piedra oscura hacia la plaza baja y el portal blanco del lado alto, con su marquesina de lamas.
    fr = Frame(back[E], back[(E + 1) % len(back)])
    masses.append(mass(fr.rect(-0.02, fr.length, -0.12, 1.0), 0, 4.45, 'basalto', [face([0], rows=[row(0, 4.45, 1, [[3.2, 8.2, 1], [11.6, 16.6, 1], [20.0, 25.0, 1]], 'a-porton')])], pattern='blocks', scale=[0.5, 0.5], ghost=True))
    s = Frame(back[S], back[(S + 1) % len(back)])
    masses.append(mass(s.rect(0.0, s.length + 0.1, -0.12, 0.6), 0, 6.1, 'basalto', pattern='blocks', scale=[0.5, 0.5], ghost=True))
    masses.append(mass(front.rect(-1.2, 14.6, -1.1, 1.0), 0, P0 + 4.35, 'marmol', [
        face([0], rows=[row(P0, 4, 1, [[2.4, 11.6, 1]], 'a-entrada')], belts=[belt(P0 + 3.95, 0.4, 0.3, 'verdeclaro')], racks=[{'y': [P0 + 3.45], 'at': [1.6, -2.4], 'out': 1.5, 'rise': 0.05, 'slats': 8, 'gap': 0, 'thick': 0.07, 'brackets': 1.9, 'color': 'verdeclaro', 'steel': 'verde', 'tie': 0}]),
        face([1, 3], belts=[belt(P0 + 3.95, 0.4, 0.3, 'verdeclaro')]),
    ], roof='techo', parapet=[0.2, 0.25]))
    return {
        'id': 'el-astillero', 'name': 'El Astillero', 'base': 2.6, 'masses': masses,
        'source': 'Astillero - Puerto Santa Ana.JPG (Freddy eduardo, 2013-06-30, CC BY-SA 3.0), psa-piletas (Sageo, 2012-04-11, CC BY-SA 3.0) y la foto de prensa del 2026-11-14 (solo mirada): vidrio espejado, banda verde y base crema siguen igual. Evacuado desde el 14-nov-2026: entero, cerrado y sin luces. Lados norte y oeste: estimados',
    }


def torreon():
    R = outward([[-186.6, 666.6], [-190.5, 668.0], [-193.0, 662.6], [-202.9, 666.5], [-200.4, 672.6], [-207.3, 674.6], [-195.0, 705.3], [-175.7, 698.0]])
    idx = {tuple(p): k for k, p in enumerate(R)}

    def e(a, b):
        i, j = idx[a], idx[b]
        return i if (i + 1) % 8 == j else j

    EAST = e((-186.6, 666.6), (-175.7, 698.0))
    SOUTH = e((-175.7, 698.0), (-195.0, 705.3))
    WEST = e((-195.0, 705.3), (-207.3, 674.6))
    NW = e((-207.3, 674.6), (-200.4, 672.6))
    ea = Frame(R[EAST], R[(EAST + 1) % 8])
    L = ea.length
    P = 0.95  # pilastras
    bay = (L - P * 6) / 5
    bays = [[P + k * (bay + P), P + k * (bay + P) + bay, 1] for k in range(5)]
    so = Frame(R[SOUTH], R[(SOUTH + 1) % 8])
    y0, y1 = 5.7, 20.9
    cornice = [belt(21.2, 0.3, 0.18, 'marfil'), belt(21.5, 0.35, 0.36, 'marfil'), belt(22.3, 0.25, 0.3, 'marfil')]
    base = [belt(4.2, 0.28, 0.32, 'marfil'), belt(5.45, 0.22, 0.2, 'marfil')]
    body = [ea.at(0, 0), ea.at(L, 0)]
    main = outward([[-186.6, 666.6], [-190.5, 668.0], [-200.4, 672.6], [-207.3, 674.6], [-195.0, 705.3], [-175.7, 698.0]])
    k = {tuple(p): i for i, p in enumerate(main)}

    def m(a, b):
        i, j = k[a], k[b]
        return i if (i + 1) % 6 == j else j

    E2, S2, W2 = m((-186.6, 666.6), (-175.7, 698.0)), m((-175.7, 698.0), (-195.0, 705.3)), m((-195.0, 705.3), (-207.3, 674.6))
    NW2, N2 = m((-207.3, 674.6), (-200.4, 672.6)), m((-190.5, 668.0), (-186.6, 666.6))
    masses = [
        mass(main, 4.0, 22.55, 'grisclaro', [
            face([E2], rows=[row(y0, 16, 1, [bays[0], bays[1]], 't-paño'), row(y0, 16, 1, [bays[2]], 't-arco'), row(y0, 16, 1, [bays[3], bays[4]], 't-paño')], belts=[*cornice, *base],
                 ribs=[rib(5.67, 21.2, P, 0.32, 'salmon', s=[P / 2 + i * (bay + P) for i in range(6)], far=True), rib(4.48, 5.67, P + 0.25, 0.42, 'marfil', s=[P / 2 + i * (bay + P) for i in range(6)], far=True), rib(21.0, 21.75, P + 0.2, 0.46, 'marfil', s=[P / 2 + i * (bay + P) for i in range(6)], far=True)]),
            face([S2], rows=[row(y0, 16, 1, [[1.2, 6.2, 1]], 't-paño'), row(6.2, 3.7, 4, [[9.0, 18.6, 3]], 't-ventana')], belts=[*cornice, *base],
                 ribs=[rib(5.67, 21.2, 0.9, 0.3, 'salmon', s=[0.45, 7.0, -0.45], far=True), rib(4.48, 5.67, 1.15, 0.4, 'marfil', s=[0.55, 7.0, -0.55], far=True)]),
            face([NW2], rows=[row(y0, 16, 1, [[0.9, -0.9, 1]], 't-paño')], belts=cornice, ribs=[rib(4.0, 21.2, 0.9, 0.25, 'salmon', s=[0.45], far=True)]),
            face([N2], rows=[row(y0, 16, 1, [[0.8, -0.9, 1]], 't-paño')], belts=[*cornice, *base], ribs=[rib(5.67, 21.2, 0.8, 0.28, 'salmon', s=[-0.4], far=True)]),
            face([W2], belts=cornice),
        ], roof='techo', parapet=[0.1, 0.3], soffit='grisclaro'),
        # Planta baja: vidrieras metidas entre pilares salmón.
        mass(inset(main, 1.5), 0, 4.1, 'ladrillo', [face([E2], rows=[row(0, 4, 1, [[0.6, -0.6, 10]], 't-vitrina')]), face([S2], rows=[row(0, 4, 1, [[1.0, -4.0, 5]], 't-vitrina')])]),
        # Ático gris metido y el remate salmón con ojos sobre el paño del arco.
        mass(ea.rect(1.2, L - 1.2, 1.6, 14.0), 22.4, 24.3, 'grisclaro', [face([0], rows=[row(22.75, 1.5, 1, [[1.5, 10.0, 3], [-10.0, -1.5, 3]], 't-atico')], belts=[belt(24.05, 0.25, 0.25, 'marfil')])], roof='techo', parapet=[0.05, 0.2]),
        mass(ea.rect(L / 2 - bay / 2 - P, L / 2 + bay / 2 + P, -0.34, 6.0), 20.85, 25.6, 'salmon', [face([0], rows=[row(23.9, 1, 1, [[1.2, -1.2, 5]], 't-ojo')], belts=[belt(22.6, 0.3, 0.18, 'marfil'), belt(24.75, 0.3, 0.2, 'marfil'), belt(25.35, 0.25, 0.1, 'marfil')])], roof='techo', soffit='salmon', parapet=[0.1, 0.3]),
    ]
    # La torre gris del norte, con su franja de vidrio de piso a techo.
    t = Frame([-202.9, 666.5], [-193.0, 662.6])
    if t.uv([-190.5, 668.0])[1] < 0:
        t = Frame([-193.0, 662.6], [-202.9, 666.5])
    masses.append(mass(t.rect(0, t.length, 0, 9.5), 0, 24.8, 'grisclaro', [
        face([0], rows=[row(0.4, 19, 1, [[3.6, 7.0, 1]], 't-tira'), row(19.0, 4, 1, [[3.6, 7.0, 1]], 't-atico')], belts=[belt(21.9, 0.3, 0.2, 'marfil'), belt(23.2, 0.35, 0.3, 'marfil'), belt(5.0, 0.25, 0.12, 'marfil', at=[0, 3.5]), belt(5.0, 0.25, 0.12, 'marfil', at=[7.1, 0])]),
        face([1, 3], belts=[belt(21.9, 0.3, 0.2, 'marfil'), belt(23.2, 0.35, 0.3, 'marfil'), belt(5.0, 0.25, 0.12, 'marfil')], ribs=[rib(5.2, 21.9, 0.05, 0.03, '#8b8b8e', s=[4.7])]),
    ], roof='techo', parapet=[0.4, 0.3]))
    masses.append(mass(t.rect(-0.12, 3.5, -0.12, 9.6), 0, 5.0, 'ladrillo', ghost=True, roof='marfil'))
    masses.append(mass(t.rect(7.1, t.length + 0.12, -0.12, 9.6), 0, 5.0, 'ladrillo', ghost=True, roof='marfil'))
    masses.append(mass(t.rect(1.2, t.length - 1.2, 0.5, 7.5), 24.7, 26.6, 'salmon', [face([0, 1, 2, 3], belts=[belt(26.35, 0.25, 0.15, 'marfil')])], roof='techo'))
    posts = []
    for fr, us in ((ea, [P / 2 + i * (bay + P) for i in range(6)]), (so, [7.0, 13.5, so.length - 0.55])):
        for u in us:
            posts.append({'at': [fr.at(u, 0.35)], 'y': [0, 4.1], 'size': [0.95, 0.8], 'turn': fr.turn, 'color': 'ladrillo', 'foot': {'h': 0.18, 'out': 0.03, 'color': 'zocalo'}, 'cap': {'h': 0.3, 'out': 0.07, 'color': 'marfil'}})
    masses[0]['faces'][0]['add']['awnings'] = [{'y': 4.1, 'at': [b[0], b[1]], 'out': 1.7, 'drop': 0.75, 'skirt': 0.28, 'color': 'toldorojo'} for b in bays]
    masses[0]['faces'][1]['add']['awnings'] = [{'y': 4.1, 'at': [1.2, 6.2], 'out': 1.5, 'drop': 0.75, 'skirt': 0.28, 'color': 'toldorojo'}]
    return {
        'id': 'torreon', 'name': 'Torreón', 'base': 2.6, 'masses': masses, 'posts': posts,
        'source': 'Torreón (1) y (2) y Puerto Santa Ana.JPG (Freddy eduardo, 2013-06-30, CC BY-SA 3.0); Monumento a Frederick Ashton Fulcher.jpg (el mismo, 2024-02-02, CC BY-SA 4.0: lado sur, salmón, gris y toldos granate siguen); Mapillary de Bron, 2026-07-30 (vidrio, junquillos blancos y salmón, igual). Lado oeste: estimado',
    }


def sotavento():
    S = [[-191.8, 618.7], [-176.4, 613.7], [-158.4, 656.1], [-173.3, 662.3], [-180.4, 656.4], [-189.8, 630.6]]
    fr = Frame(S[2], S[1])  # frente al río, de sur a norte
    L = fr.length
    T = 7.6  # terraza
    FL = 3.3
    D = 16.1
    # Zócalo alto: recto al río, curvo a la calle (el arco pasa por los dos quiebres de OSM).
    chord = math.dist(fr.at(L, D), fr.at(0, D))
    plinth = [fr.at(0, 0), fr.at(L, 0), fr.at(L, D), fr.at(0, D)]
    plinth[2] = [*plinth[2], 2 * 4.3 / chord]
    stone = lambda ys: [belt(y, 0.16, 0.025, 'raya') for y in ys]
    grooves = lambda y0, n, step=1.1: [belt(y0, 0.05, 0.02, '#94805a', every=[step, n])]
    band = [belt(4.0, 0.22, 0.3, 'raya'), belt(4.22, 0.3, 0.2, 'raya'), belt(T - 0.35, 0.35, 0.12, 'raya')]
    ends = 9.0
    long_face = lambda n: dict(rows=[row(4.4, 3, 1, [[ends + 2.2, L / 2 - 3.2, n], [L / 2 + 3.2, L - ends - 2.2, n]], 's-estrella')], belts=[*band, *grooves(4.95, 3, 0.85)])
    masses = [
        # Planta baja de piedra, metida: el soportal.
        mass(fr.rect(0.9, L - 0.9, 3.0, D - 0.4), 0, 4.1, 'piedra', [
            face([0], rows=[row(0, 4, 1, [[1.5, -1.5, 12]], 's-vitrina')], belts=stone([0.55, 1.9, 3.3])),
            face([2], rows=[row(0, 4, 1, [[2.0, -2.0, 11]], 's-vitrina', 's-vitrina', '')], belts=stone([0.55, 1.9, 3.3])),
            face([1, 3], rows=[row(0, 4, 1, [[1.0, 6.2, 4]], 's-alta'), row(0, 4, 1, [[-5.0, -1.2, 1]], 's-vitrina')], belts=stone([0.55, 1.9, 3.3])),
        ], pattern='slabs', scale=[2.4, 2.9]),
        mass(plinth, 4.0, T + 0.12, 'sol', [
            face([0], **long_face(4)),
            face([2], **{**long_face(6), 'rows': [row(4.4, 3, 1, [[ends + 1.5, L / 2 - 2.4, 5], [L / 2 + 4.4, L - ends + 1.0, 5]], 's-estrella')]}),
            face([1, 3], 'piedra-alta'),
        ], soffit='raya', roof='piedraclara', rail={'kind': 'aspas', 'edges': [0, 2], 'inset': 0.15}, parapet=[0.12, 0.35]),
        # Los dos extremos de piedra del segundo piso, que vuelan sobre la planta baja.
        mass(fr.rect(-0.5, ends - 0.6, -0.5, D + 0.4), 3.55, T, 'piedra', [face([0, 2], 'piedra-larga'), face([3], 'piedra-alta')], pattern='slabs', scale=[2.4, 2.9], soffit='piedraclara', roof='piedraclara', rail={'kind': 'aspas', 'edges': [3], 'inset': 0.12}),
        mass(fr.rect(L - ends + 0.6, L + 0.5, -0.5, D + 0.4), 3.55, T, 'piedra', [face([0, 2], 'piedra-larga'), face([1], 'piedra-alta')], pattern='slabs', scale=[2.4, 2.9], soffit='piedraclara', roof='piedraclara', rail={'kind': 'aspas', 'edges': [1], 'inset': 0.12}),
    ]
    F['piedra-alta'] = {'belts': [*stone([4.3, 6.75]), belt(5.55, 0.42, 0.03, 'raya')], 'rows': [row(4.25, 3, 1, [[1.4, -1.4, 6]], 's-estrella', 's-estrella', '')]}
    F['piedra-larga'] = {'belts': stone([4.3, 5.55, 6.75]), 'rows': [row(5.0, 0.8, 2, [[4.4, -0.4, 5]], 's-cuadro')]}
    # Alas amarillas: tres pisos afuera y cuatro adentro; vuelan sobre la terraza.
    three = [[0.7, -0.5, 3]]
    wing = lambda floors: dict(rows=[row(T, FL, floors, three, 's-ventana')], belts=[belt(T + FL - 0.3, 0.3, 0.12, 'raya', every=[FL, floors]), *grooves(T + 0.9, 1), belt(T + 0.85, 0.05, 0.02, '#94805a', every=[FL, floors]), belt(T + 1.95, 0.05, 0.02, '#94805a', every=[FL, floors])])
    wa, wb = 0.9, ends
    y3, y4 = T + FL * 3, T + FL * 4
    for u0, u1, tip in ((wa, wb, 3), (L - wb, L - wa, 1)):
        w = wing(3)
        masses.append(mass(fr.rect(u0, u1, 0.0, D), T - 1.7, y3 + 0.55, 'sol', [face([0, 2], **w), face([tip], 'punta')], roof='piedraclara', parapet=[0.55, 0.3]))
        inner = (u0 + 2.4, u1) if tip == 3 else (u0, u1 - 2.4)
        masses.append(mass(fr.rect(*inner, 0.5, D - 0.5), y3, y4 + 0.5, 'sol', [face([0, 2], rows=[row(y3, FL, 1, [[0.6, -0.5, 2]], 's-ventana')], belts=[belt(y4 + 0.1, 0.4, 0.2, 'raya')]), face([tip], rows=[row(y3, FL, 1, [[3.0, -3.0, 3]], 's-puerta')], belts=[belt(y4 + 0.1, 0.4, 0.2, 'raya')])], roof='techo', parapet=[0.4, 0.3]))
    F['punta'] = {'rows': [row(T, FL, 3, [[0.9, 3.9, 1], [-3.9, -0.9, 1]], 's-puerta')], 'belts': [belt(T + FL - 0.3, 0.3, 0.12, 'raya', every=[FL, 3]), belt(T + 1.95, 0.05, 0.02, '#94805a', every=[FL, 3])]}
    # Cuerpo del medio: gris con tiras de vidrio, los dos volúmenes azules y el remate con su arco.
    g0, g1 = wb, L - wb
    m0, m1 = L / 2 - 4.2, L / 2 + 4.2
    b0 = g0 + 3.1
    yb = T + FL * 5.35
    strip = lambda spans: dict(rows=[row(T + 2.6, 13, 1, spans, 's-tira')], belts=[belt(T + 1.95, 0.22, 0.16, 'raya'), belt(T + 14.8, 0.35, 0.25, 'raya'), belt(T + 15.45, 0.25, 0.4, 'raya')])
    masses.append(mass(fr.rect(g0, g1, 0.9, D - 0.9), T, T + 15.7, 'grisclaro', [
        face([0, 2], **strip([[0.4, 2.8, 1], [m0 - g0 + 0.7, m0 - g0 + 3.6, 1], [m1 - g0 - 3.6, m1 - g0 - 0.7, 1], [g1 - g0 - 2.8, g1 - g0 - 0.4, 1]]), awnings=[{'y': T + 2.45, 'at': [a, b], 'out': 1.0, 'drop': 0.7, 'skirt': 0.15, 'color': 'toldoazul'} for a, b in ((0.3, 2.9), (m0 - g0 + 0.5, m1 - g0 - 0.5), (g1 - g0 - 2.9, g1 - g0 - 0.3))]),
    ], roof='techo', parapet=[0.4, 0.3]))
    blue = dict(rows=[row(T, FL, 5, [[0.5, -0.5, 3]], 's-azul')], belts=[belt(T + FL - 0.35, 0.28, 0.1, 'raya'), belt(yb - 0.3, 0.3, 0.22, 'azul')])
    for u0, u1 in ((b0, m0), (m1, L - b0)):
        masses.append(mass(fr.rect(u0, u1, 0.1, D - 0.1), T, yb + 0.6, 'azul', [face([0, 2], **blue)], roof='techo', parapet=[0.5, 0.3]))
    masses.append(mass(fr.rect(m0 - 1.2, m1 + 1.2, 0.8, D - 0.8), T + 15.6, 28.4, 'sol', [face([0, 2], 'remate')], roof='techo', parapet=[0.5, 0.3], soffit='sol'))
    F['remate'] = {'belts': [belt(26.4, 0.3, 0.25, 'raya'), belt(28.0, 0.4, 0.35, 'raya')], 'rows': [row(23.4, 3, 1, [[2.2, -2.2, 1]], 's-arco')]}
    O['s-arco'] = opening(5.6, 0.6, 0, 0.9, 'oscuro', [4, 1], arch=1.9, jamb='sol')
    # Las paredes azules de las dos puntas, con sus balcones a los lados.
    p0, p1 = 4.4, 12.3
    balconies = []
    for tip, (u, s) in ((3, (0.0, -1)), (1, (L, 1))):
        out = u + s * 0.75
        a, b = (out, wa + 0.4) if tip == 3 else (L - wa - 0.4, out)
        masses.append(mass(fr.rect(min(a, b), max(a, b), p0, p1), T - 0.9, y3 + 1.6, 'azul', [face([tip], rows=[row(T, FL, 3, [[0.55, -0.55, 7]], 's-angosta', 's-angosta', '', 's-rejilla', '', 's-angosta', 's-angosta')])], roof='techo', soffit='azul', parapet=[0.4, 0.3]))
        floors = [T + FL * k for k in (1, 2, 3)]
        for v0, v1, corner in ((0.15, p0, 0), (p1, D - 0.15, 1)):
            uo, ui = (u - 1.0, wa) if tip == 3 else (L - wa, u + 1.0)
            r = fr.rect(uo, ui, v0, v1)
            balconies.append({'ring': r, 'y': floors, 'slab': 0.42, 'color': 'raya', 'rail': 'aspas', 'edges': [tip, 0 if corner == 0 else 2]})
    posts = []
    for v, us in ((0.75, [ends + 1.4 + i * (L - 2 * ends - 2.8) / 5 for i in range(6)]),):
        for u in us:
            posts.append({'at': [fr.at(u, v)], 'y': [0, 4.05], 'size': [0.95, 0.95], 'turn': fr.turn, 'color': 'piedra', 'pattern': 'slabs', 'scale': [2.4, 2.9], 'foot': {'h': 0.25, 'out': 0.05, 'color': 'piedraclara'}, 'cap': {'h': 0.35, 'out': 0.08, 'color': 'piedraclara'}})
    # Pilares de la calle, siguiendo la curva.
    R = (chord ** 2 / 8 / 4.3) + 4.3 / 2
    for i in range(8):
        u = L * (0.12 + 0.76 * i / 7)
        v = D + 4.3 - R + math.sqrt(R * R - (u - L / 2) ** 2) - 0.8
        a = -math.asin((u - L / 2) / R)
        posts.append({'at': [fr.at(u, v)], 'y': [0, 4.05], 'size': [0.95, 0.95], 'turn': fr.turn - math.degrees(a), 'color': 'piedra', 'pattern': 'slabs', 'scale': [2.4, 2.9], 'foot': {'h': 0.25, 'out': 0.05, 'color': 'piedraclara'}, 'cap': {'h': 0.35, 'out': 0.08, 'color': 'piedraclara'}})
    # El panel azul con cuadros que cuelga del medio de la terraza.
    masses.append(mass(fr.rect(L / 2 + 2.0, L / 2 + 4.0, D + 3.95, D + 4.45), 4.6, T + 2.6, 'azul', [face([2], rows=[row(6.6, 0.72, 4, [[0.25, -0.25, 2]], 's-cuadro2')])], ghost=True, soffit='azul'))
    O['s-cuadro2'] = opening(0.6, 0.55, 0.05, 0.03, 'cuadro', [1, 1])
    GLASSES['cuadro'] = glass('#a8623a', 0.33, 0, DARK, 'open')
    return {
        'id': 'sotavento', 'name': 'Sotavento', 'base': 2.6, 'masses': masses, 'balconies': balconies, 'posts': posts,
        'source': 'Edificio Sotavento.jpg y Edificio Sotavento junto al río.jpg (Freddy eduardo, 2024-02-02, CC BY-SA 4.0); Sotavento y Sotavento (2) (2013-06-30, CC BY-SA 3.0: lado de la calle); Vista del Puerto Santa Ana.jpg (Artudesign, 2015-10-04, CC BY-SA 4.0: frente al río). La punta norte, igual a la sur: estimado',
    }


def silos():
    fr = Frame([-218.5, 618.5], [-207.0, 637.5])
    if fr.uv([-229.6, 625.2])[1] < 0:
        fr = Frame([-207.0, 637.5], [-218.5, 618.5])
    L, D = fr.length, 13.0
    ST, G = 2.87, 3.55
    N = 6
    top = 22.3
    r = 4.7
    masses, balconies = [], []
    # Cada silo: un arco hacia afuera que se corta donde empieza el balcón, y ahí un rincón metido con las puertas.
    cut, nook, deg = 5.3, 2.6, 97.4
    for mirror in (False, True):
        U = (lambda u: L - u) if mirror else (lambda u: u)
        pts = [(U(0.05), 4.9), (U(cut), 0.25), (U(cut), nook), (U(9.4), nook), (U(9.4), D), (U(1.4), D), (U(0.05), 11.5)]
        if mirror:
            pts = [pts[1], pts[0], *pts[:1:-1]]
        ring = fr.ring(pts)
        ring[0] = [*ring[0], math.tan(math.radians(deg / 4))]
        arc = math.radians(deg) * 4.66
        flip = lambda a, b, w=arc: [w - b, w - a] if mirror else [a, b]
        side, doors, outer = (5, 4, 1) if mirror else (1, 2, 6)
        masses.append(mass(ring, 0, top, 'silos', [
            face([0], rows=[row(G, ST, N, [[*flip(3.3, 7.5), 3]], 'l-ventana'), row(0, 3, 1, [[*flip(3.6, 6.0), 1]], 'l-local')],
                 belts=[belt(3.0, 0.1, 0.08, 'silosmarco'), belt(top - 0.15, 0.15, 0.1, 'silos')],
                 racks=[{'y': [3.4, 9.35, 15.1, 21.0], 'at': flip(0.2, arc - 0.1), 'out': 1.0, 'rise': 0.02, 'slats': 6, 'thick': 0.05, 'brackets': 1.5, 'color': 'gris', 'steel': 'gris', 'tie': 0}]),
            face([outer], rows=[row(G, ST, N, [[1.2, -1.2, 2]], 'l-ventana')]),
            face([doors], rows=[row(G, ST, N, [[*flip(0.5, 2.3, 4.1), 1]], 'l-puerta')]),
        ], roof='techo', parapet=[0.5, 0.25]))
        # Balcones crema de frente curvo, en el rincón entre el silo y el eje.
        q = [(5.05, 0.45), (9.15, 0.45), (9.15, nook + 0.05), (5.05, nook + 0.05)]
        ring = fr.ring(q if not mirror else [(L - u, v) for u, v in (q[1], q[0], q[3], q[2])])
        ring[0] = [*ring[0], 0.55]
        balconies.append({'ring': ring, 'y': [G + ST * k for k in range(N + 1)], 'slab': 0.3, 'color': 'balcon', 'rail': 'silos', 'edges': [0]})
    # Antepecho macizo de los balcones (la crema de la foto).
    solid = []
    for b in balconies:
        solid.append({**b, 'y': [y + 0.62 for y in b['y']], 'slab': 0.92, 'rail': 'silos'})
    c0, c1 = L / 2 - 3.2, L / 2 + 3.2
    ring = fr.ring([(c0, 0.6), (c1, 0.6), (c1, D - 0.5), (c0, D - 0.5)])
    ring[0] = [*ring[0], 0.16]
    masses.append(mass(ring, 0, 24.6, 'silos', [face([0], rows=[row(G + 3.4, ST, 6, [[1.4, -1.4, 2]], 'l-eje')])], roof='techo', parapet=[0.4, 0.25]))
    p0, p1 = L / 2 - 2.8, L / 2 + 2.8
    masses.append(mass(fr.rect(p0, p1, -1.0, 2.0), 0, 7.1, 'silosmarco', [face([0], rows=[row(0, 6, 1, [[1.2, -1.2, 1]], 'l-portal')])], roof='silosmarco'))
    n = fr.at(L / 2, -1.0)
    return {
        'id': 'los-silos', 'name': 'Los Silos', 'base': 2.1, 'masses': masses, 'balconies': solid,
        'signs': [{'text': 'LOS SILOS', 'size': [3.9, 0.62], 'background': '#c6b794', 'color': '#5f5a52', 'fill': 0.8, 'depth': 0, 'at': n, 'y': 6.55, 'angle': fr.out, 'source': 'Letras del portal: Los Silos - Puerto Santa Ana.JPG (Freddy eduardo, 2013-06-30)'}],
        'source': 'Los Silos - Puerto Santa Ana.JPG (Freddy eduardo, 2013-06-30, CC BY-SA 3.0: frente, pisos, balcones y portal) y Mapillary de Bron, 2026-07-30 (?pKey=3130865813912125: color y lamas siguen igual). Atrás: estimado',
    }


def casas():
    """La casa del final de Las Peñas junto a las gradas y las otras tres casas del plano, sencillas."""
    a, b, c, d = [-188.4, 779.3], [-193.7, 788.7], [-219.9, 774.2], [-214.6, 764.8]
    ring = outward([a, b, c, d])
    fr = Frame(b, a) if (ring.index(b) + 1) % 4 == ring.index(a) else Frame(a, b)
    W = fr.length
    cor = [belt(9.3, 0.18, 0.12, 'casablanca'), belt(10.0, 0.22, 0.3, 'casablanca'), belt(10.22, 0.25, 0.55, 'casablanca')]
    hotel = mass(fr.rect(0, W, 0, 12.5), 0, 11.0, 'casa', [
        face([0], rows=[row(0.2, 3.4, 1, [[0.6, 5.0, 2], [5.8, 10.2, 2]], 'c-reja'), row(3.9, 3.0, 1, [[0.7, 5.0, 1], [5.8, 10.1, 1]], 'c-ancha'), row(6.7, 3.0, 1, [[0.9, 4.6, 2], [6.2, 9.9, 2]], 'c-doble')],
             belts=[belt(3.65, 0.22, 0.25, 'casablanca'), belt(6.45, 0.18, 0.12, 'casablanca'), *cor], ribs=[rib(9.75, 10.2, 0.16, 0.42, 'casablanca', spans=[[0.3, -0.3, 12]])]),
        face([1, 3], rows=[row(3.9, 3.0, 2, [[1.5, -1.5, 3]], 'c-simple')], belts=[belt(3.65, 0.22, 0.25, 'casablanca'), *cor]),
    ], roof='techo', parapet=[0.5, 0.25])
    socle = mass(fr.rect(-0.06, W + 0.06, -0.06, 12.0), 0, 3.65, 'pilsener', [face([0], rows=[row(0.2, 3.4, 1, [[0.66, 5.06, 2], [5.86, 10.26, 2]], 'c-reja')], belts=[belt(-0.6, 0.75, 0.07, '#4d534e'), belt(0.19, 0.36, 0.035, 'casajunta', every=[0.43, 8])])], ghost=True)
    balconies = [{'ring': fr.rect(u0, u1, -0.75, 0.0), 'y': [6.95], 'slab': 0.3, 'color': 'casablanca', 'rail': 'balaustres', 'edges': [0, 1, 3]} for u0, u1 in ((0.6, 4.9), (5.9, 10.2))]
    # El cuerpo naranja y crema sobre pilares, hacia la plataforma.
    L = 29.95
    rear = mass(fr.rect(0.3, W - 0.2, 12.4, L), 0, 7.6, 'casa', [
        face([1], rows=[row(3.5, 3.2, 1, [[0.8, -0.8, 6]], 'c-puerta'), row(0, 3.2, 1, [[1.0, -1.0, 5]], 'c-llana', 'c-simple')], belts=[belt(3.2, 0.3, 0.25, 'naranja'), belt(6.6, 0.3, 0.3, 'naranja'), belt(7.3, 0.3, 0.15, 'casablanca')], ribs=[rib(3.5, 6.6, 0.3, 0.12, 'naranja', spans=[[0.6, -0.6, 6]], far=True)]),
        face([2, 3], rows=[row(0.4, 3.3, 2, [[1.0, -1.0, 4]], 'c-simple')], belts=[belt(6.6, 0.3, 0.3, 'casablanca')]),
    ], roof='techo', parapet=[0.4, 0.25])
    p = Frame(fr.at(W - 0.2, 12.4), fr.at(W - 0.2, L))
    balconies.append({'ring': p.rect(0.4, p.length - 0.4, -1.3, 0.0), 'y': [3.5], 'slab': 0.25, 'color': 'naranja', 'rail': 'hierro', 'edges': [0, 1, 3]})
    house = {
        'id': 'casa-pilsener', 'name': 'Casa Pilsener', 'base': 7.08, 'masses': [hotel, socle, rear], 'balconies': balconies,
        'source': 'Guayaquil Ecuador312.JPG (Arabsalam, 2015-07-23, CC BY-SA 4.0): frente crema con cornisa y balcones de balaustres, y el cuerpo naranja y crema de al lado. Sin letreros',
    }
    out = [house]

    # Sin foto: casas de calle sencillas, del ancho y alto de las vecinas (planta baja y uno o dos pisos, balcón corrido,
    # cornisa o alero de teja). Una fila larga de OpenStreetMap se parte en casas de unos 10 m.
    def lot(fr, u0, u1, depth, floors, color, trim, look, side=()):
        H, w = 3.25, u1 - u0
        k = max(2, round((w - 1) / 2.5))
        top = H * floors
        door = ['c-llana'] + ['c-reja'] * (k - 1) if look % 2 else ['c-reja'] * (k - 1) + ['c-llana']
        front = [row(0, H, 1, [[0.6, -0.6, k]], *door), row(H, H, floors - 1, [[0.6, -0.6, k]], 'c-larga' if look % 3 != 2 else 'c-doble')]
        belts = [belt(-0.6, 1.35, 0.05, '#77746c'), belt(H - 0.12, 0.2, 0.1, trim), belt(top + 0.05, 0.2, 0.16, trim), belt(top + 0.25, 0.22, 0.32, trim)]
        ribs = [rib(0.75, top + 0.05, 0.32, 0.07, trim, s=[0.16, -0.16], far=True)]
        faces = [face([0], rows=front, belts=belts, ribs=ribs), face([2], rows=[row(0.2, H, floors, [[1, -1, k]], 'c-fondo')])]
        if side:
            faces.append(face(side, rows=[row(0.1, H, floors, [[1.2, -1.2, max(2, round(depth / 3.2))]], 'c-simple')], belts=belts))
        m = [mass(fr.rect(u0, u1, 0, depth), 0, top + 0.5, color, faces, roof='techo', parapet=[0.55, 0.2])]
        bal, plates = [], []
        if look % 3 != 2:
            a, b = (u0 + 0.35, u1 - 0.35) if look % 2 else (u0 + w * 0.3, u1 - 0.35)
            for f in range(1, floors):
                bal.append({'ring': fr.rect(a, b, -0.85, 0.0), 'y': [H * f + 0.02], 'slab': 0.18, 'color': trim, 'rail': 'hierro' if look % 2 else 'balaustres', 'edges': [0, 1, 3]})
        else:
            plates.append({'ring': fr.ring([(u0 - 0.15, -1.0), (u1 + 0.15, -1.0), (u1 + 0.15, 0.1), (u0 - 0.15, 0.1)]), 'heights': [top - 0.1, top - 0.1, top + 0.32, top + 0.32], 'h': 0.12, 'color': 'teja', 'top': 'teja', 'soffit': 'casablanca'})
        return m, bal, plates

    def house_of(key, base, parts, extra=()):
        ms, bs, ps = list(extra), [], []
        for m, b_, p_ in parts:
            ms += m; bs += b_; ps += p_
        return {'id': key, 'name': 'Casa', 'base': base, 'masses': ms, **({'balconies': bs} if bs else {}), **({'plates': ps} if ps else {}),
                'source': 'Sin foto: huella de OpenStreetMap, forma y colores neutros de casa de Las Peñas (estimado)'}

    f1 = Frame([-217.9, 797.7], [-212.5, 790.6])
    out.append(house_of('casa-1', 6.97, [lot(f1, 0, f1.length, 12.0, 2, 'casaocre', 'casablanca', 0, [1, 3])]))
    f2 = Frame([-186.6, 808.0], [-192.6, 817.8])
    out.append(house_of('casa-2', 6.76, [lot(f2, 0, f2.length, 17.3, 2, 'casablanca', 'casagris', 1, [1, 3])]))
    street = [[-254.3, 857.3], [-234.9, 845.2], [-215.2, 825.1], [-199.3, 797.4]]
    tones = ['casaocre', 'casaazul', 'casarosa', 'casablanca', 'casaverde', 'casa', 'casaazul', 'casarosa']
    tall = [2, 3, 2, 2, 3, 2, 3, 2]
    parts, i = [], 0
    for (p, q), n in zip(zip(street, street[1:]), (2, 3, 3)):
        f = Frame(p, q)
        for j in range(n):
            parts.append(lot(f, f.length * j / n, f.length * (j + 1) / n, 10.0 - 0.15 * (i % 3), tall[i], tones[i], 'casablanca' if tones[i] != 'casablanca' else 'casagris', i, [3] if i == 0 else [1] if i == 7 else ()))
            i += 1
    wings = []
    for ring, h, color in (([[-215.0, 806.5], [-233.7, 793.5], [-245.2, 805.3], [-225.5, 823.3]], 6.2, 'casagris'), ([[-229.5, 826.5], [-242.2, 815.7], [-253.1, 824.1], [-244.5, 837.0]], 5.9, 'casaocre')):
        ring = outward(ring)
        wings.append(mass(ring, 0, h, color, [face([e], rows=[row(0.1, 3.0, 2, [[1, -1, max(1, round((math.dist(ring[e], ring[(e + 1) % 4]) - 2) / 3))]], 'c-fondo')], belts=[belt(h - 0.3, 0.2, 0.12, 'casablanca')]) for e in range(4)], roof='techo', parapet=[0.4, 0.2]))
    out.append(house_of('casa-3', 7.45, parts, wings))
    return out


def hitos():
    """La base de Ashton y la placa de 2007, sin letras."""
    p = Frame([-205.1, 607.1], [-204.3, 607.1])
    return {'id': 'hitos', 'name': 'Bases y placas', 'base': 2.6, 'masses': [
        mass(outward([[-182.0, 703.2], [-180.8, 702.8], [-180.1, 705.0], [-181.3, 705.4]]), 0, 0.12, 'basalto', pattern='slabs', scale=[2.0, 2.0]),
        mass(p.rect(0, p.length, 0, 0.35), 0, 1.0, 'marmol'),
        mass(p.rect(0.08, p.length - 0.08, -0.03, 0.1), 0.3, 0.9, 'bronce', ghost=True),
    ], 'source': 'Base de piedra oscura: Monumento a Frederick Ashton Fulcher.jpg (2024-02-02); placa (OSM n949748047): lugar de OpenStreetMap, forma estimada, sin texto'}


paseo = [hitos(), barlovento(), astillero(), torreon(), sotavento(), silos()]
write('psa-paseo', 'Puerto Santa Ana, edificios del paseo', {'near': 190, 'far': 520}, C, O, F, RAILS, paseo,
      [PLANO, 'Fotos de Wikimedia Commons de Freddy eduardo (2013 y 2024), Sageo (2012), Artudesign (2015) y Mapillary de Bron (2026): en `source` de cada edificio', 'Alto de cada piso: medido en esas fotos contra el alto total del plano; colores bajados de tono para la exposición del juego'], [], [
          {'id': 'jaramillo', 'name': 'Monumento a Julio Jaramillo', 'at': [-165.72, 761.72], 'y': 4.52, 'face': [-0.62, 0.78], 'solid': 0.35, 'source': 'Edificio Barlovento.jpg (Freddy eduardo, 2024-02-02, CC BY-SA 4.0): traje, guitarra y un pie sobre la banca, junto a la balaustrada; lugar exacto estimado'},
          {'id': 'ashton', 'name': 'Monumento a Sir Frederick Ashton', 'at': [-181.2, 704.2], 'y': 2.72, 'face': [0.95, 0.31], 'solid': 0.4, 'source': 'Monumento a Frederick Ashton Fulcher.jpg (Freddy eduardo, 2024-02-02, CC BY-SA 4.0): de pie, traje, barco en la mano izquierda, base de piedra oscura; OSM: lugar'},
      ])
CASAS = casas()
write('psa-penas', 'Puerto Santa Ana, casas del final de Las Peñas', {'near': 170, 'far': 420}, C, {k: v for k, v in O.items() if k[0] == 'c'}, {}, {k: RAILS[k] for k in ('balaustres', 'hierro')}, CASAS,
      [PLANO, 'Guayaquil Ecuador312.JPG (Arabsalam, 2015-07-23, CC BY-SA 4.0)'],
      # Las casas de los datos que ocupaban estas mismas huellas no se dibujan.
      [[[-188.4, 779.3], [-193.7, 788.7], [-219.9, 774.2], [-214.6, 764.8]], [[-222.1, 783.4], [-212.5, 790.6], [-217.9, 797.7], [-227.4, 790.5]], [[-186.6, 808.0], [-171.8, 817.0], [-177.7, 826.8], [-192.6, 817.8]],
       [[-262.0, 846.2], [-254.3, 857.3], [-234.9, 845.2], [-215.2, 825.1], [-199.3, 797.4], [-208.1, 791.9], [-217.0, 805.1], [-233.7, 793.5], [-245.2, 805.3], [-226.9, 822.1], [-230.5, 825.5], [-242.2, 815.7], [-253.1, 824.1], [-245.4, 836.1]]])
