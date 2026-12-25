"""Pasos a desnivel: cómo se juntan los tableros con las calles de alrededor (paso `overpasses`).

El paso `bridges` resuelve cada puente por su cuenta; aquí se miran todos juntos con la red de
calles (`traffic.bin`), sin descargar nada:
  - Alturas: lo que cada tablero necesita librar baja por la red con la pendiente normal (7 %) hasta
    tocar el suelo. La rampa termina antes de la primera esquina si le alcanza con la pendiente
    tope (9 %); si no, la calle que entra sube con ella y baja por su lado. Donde dos calzadas se
    funden, comparten altura.
  - Calles de servicio: la que corre pegada a una rampa se corre a un lado.
  - Bordes: el tramo de borde que cae sobre otra calzada a casi la misma altura queda abierto.

Los tableros de partida quedan en `bridges-base.json`; el resultado, en `bridges.json`, con un dato
por tramo (`open`, ver OPEN_LEFT…) que usan el dibujo y el choque (src/world/bridges.ts).
"""

from __future__ import annotations

import copy
import itertools
import math
from collections import defaultdict
from collections.abc import Callable
from dataclasses import dataclass, field

import numpy as np
import shapely
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import breadth_first_order, connected_components, dijkstra
from scipy.spatial import cKDTree

# Contrato con src/world/bridges.ts (campo `open`, por tramo del punto k al k + 1).
OPEN_LEFT = 1
OPEN_RIGHT = 2
COVERED = 4
GATE = 8

SPAN, RAMP, STAIRS = 0, 1, 2
# Una calle de barrio sube `cornerLocal` m como mucho; una avenida, `cornerMax` si corre pegada a la
# rampa y hasta arriba si de verdad desemboca en ella; un ramal, hasta arriba.
LOCAL, AVENUE, LINK = 0, 1, 2
EPS = 1e-4


@dataclass
class Streets:
    """La red de traffic.bin y con qué ancho se dibuja cada tramo (`look`: ancho, carriles, sentido único, material)."""

    points: list[np.ndarray]
    start: np.ndarray
    end: np.ndarray
    bridge: np.ndarray
    half: np.ndarray
    look: list[dict]
    # Qué puede subir a un tablero (LOCAL, AVENUE o LINK).
    rank: np.ndarray
    # Carriles de ida y de vuelta.
    lanes: np.ndarray
    # Los mismos puntos antes de correr ninguna calle.
    origin: list[np.ndarray] | None = None

    def ends(self, split: dict[int, set]) -> tuple[np.ndarray, int]:
        """El nodo de cada punta con los de `split` ya separados (lo que va arriba, en uno propio), y cuántos nodos hay."""
        ends = np.stack([self.start, self.end]).astype(np.int64)
        count = int(ends.max()) + 1
        for k, (node, over) in enumerate(sorted(split.items())):
            here = np.isin(np.arange(ends.shape[1]), [e for e in over if e >= 0])
            ends[(ends == node) & (here | (self.bridge & any(e < 0 for e in over)))] = count + k
        return ends, count + len(split)


@dataclass
class Move:
    """Un eje que se corre de lado: puntos de antes y su desplazamiento."""

    axis: np.ndarray
    shift: np.ndarray
    # Vuelta en que se corrió: la segunda parte de los ejes ya corridos en la primera.
    turn: int = 0
    # Tramo de la red de tráfico al que pertenece (-1: un paso peatonal).
    edge: int = -1
    # El paso peatonal que se corre (su puesto en `bridges-base.json`).
    deck: int = -1

    @property
    def walk(self) -> bool:
        return self.edge < 0


@dataclass
class Piece:
    kind: str  # deck, street o service (rampa por una vía que no está en la red de tráfico)
    ref: int
    first: int
    count: int
    s: np.ndarray


@dataclass
class Net:
    """Tableros y calles cercanas en muestras seguidas, unidas donde comparten un nodo."""

    xy: np.ndarray
    ground: np.ndarray
    half: np.ndarray
    piece: np.ndarray
    deck: np.ndarray
    base: np.ndarray
    tangent: np.ndarray
    pieces: list[Piece]
    deck_piece: dict[int, int]
    nodes: list[list[int]]
    node_ids: list
    split: dict[int, set]
    links: tuple[np.ndarray, np.ndarray, np.ndarray]
    lines: np.ndarray
    hop: dict[int, list[int]] = field(default_factory=lambda: defaultdict(list))
    at_node: dict[int, list[int]] = field(default_factory=lambda: defaultdict(list))


def points_of(bridge: dict) -> np.ndarray:
    return np.reshape(np.asarray(bridge["pts"], dtype=np.float64), (-1, 3))


def arc_of(xy: np.ndarray) -> np.ndarray:
    return np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(xy[:, :2], axis=0).T))])


def unit(v: np.ndarray) -> np.ndarray:
    return v / max(float(np.hypot(*v)), 1e-9)


def tangents(xy: np.ndarray) -> np.ndarray:
    t = np.gradient(xy, axis=0)
    return t / np.maximum(np.hypot(*t.T), 1e-9)[:, None]


def lighten(line: np.ndarray, apart: float = 2.0) -> np.ndarray:
    """La misma polilínea sin puntos de más: traffic.bin guarda medio metro, y dos puntos muy juntos
    redondeados apuntan a cualquier lado."""
    line = shapely.get_coordinates(shapely.simplify(shapely.LineString(line), 0.12))
    keep = [0]
    for k in range(1, len(line) - 1):
        if min(math.dist(line[k], line[keep[-1]]), math.dist(line[k], line[-1])) >= apart:
            keep.append(k)
    return line[[*keep, len(line) - 1]]


def runs_of(mask: np.ndarray) -> list[tuple[int, int]]:
    """Tramos seguidos de True: [inicio, fin)."""
    cuts = np.flatnonzero(np.diff(np.concatenate([[0], mask.astype(np.int8), [0]])))
    return list(zip(cuts[::2].tolist(), cuts[1::2].tolist(), strict=True))


def build_net(bridges: list[dict], streets: Streets, ground: Callable, oc: dict, split: dict[int, set]) -> Net:
    """La red de muestras alrededor de los tableros. Un tablero aporta solo su vano: las rampas salen de las calles.
    `split`: nodos donde un viaducto pasa por encima, con los tramos y tableros (-1 - i) que van arriba."""

    def node_key(node: int, who: int) -> object:
        return ("over", node) if who in split.get(node, ()) else node

    road = [i for i, b in enumerate(bridges) if b["kind"] == "road"]
    spans: dict[int, np.ndarray] = {}
    for i in road:
        k = np.flatnonzero(np.asarray(bridges[i]["part"]) == SPAN)
        spans[i] = points_of(bridges[i])[k[0] : k[-1] + 1]
    span_lines = {i: shapely.LineString(p[:, :2]) for i, p in spans.items()}
    lines = np.asarray([shapely.LineString(p) for p in streets.points], dtype=object)

    # El tablero de cada tramo-puente de la red: el que lo sigue de punta a punta.
    tree = shapely.STRtree([span_lines[i] for i in road])
    deck_of: dict[int, int] = {}
    for e in np.flatnonzero(streets.bridge):
        probe = shapely.line_interpolate_point(lines[e], np.linspace(0, lines[e].length, 7))
        best = 1.0
        for k in tree.query(lines[e].buffer(2)):
            far = float(shapely.distance(span_lines[road[k]], probe).max())
            if far < best:
                best, deck_of[int(e)] = far, road[k]

    others = [shapely.LineString(points_of(b)[:, :2]).buffer(oc["footReach"]) for b in bridges if b["kind"] in ("foot", "steps")]
    zone = shapely.union_all([*(line.buffer(oc["reach"]) for line in span_lines.values()), *others])
    shapely.prepare(zone)
    ground_edges = [e for e in np.flatnonzero(shapely.intersects(zone, lines)).tolist() if e not in deck_of and e not in oc["still"] and lines[e].length > 0.3]

    xy: list[np.ndarray] = []
    pieces: list[Piece] = []
    half: list[np.ndarray] = []
    ends: tuple[list, list, list] = ([], [], [])
    nodes: dict[object, list[int]] = defaultdict(list)
    total = 0

    def add(line: np.ndarray, must: list[float], kind: str, ref: int, width: float) -> tuple[int, np.ndarray]:
        nonlocal total
        arc = arc_of(line)
        grid = np.linspace(0, arc[-1], max(1, math.ceil(arc[-1] / oc["step"])) + 1)
        s = np.unique(np.round(np.concatenate([grid, arc, must]), 3))
        keep = [0]
        for k in range(1, len(s)):
            if s[k] - s[keep[-1]] > 0.05:
                keep.append(k)
        s = s[keep]
        first = total
        xy.append(np.column_stack([np.interp(s, arc, line[:, 0]), np.interp(s, arc, line[:, 1])]))
        half.append(np.full(len(s), width))
        pieces.append(Piece(kind, ref, first, len(s), s))
        total += len(s)
        ends[0].extend(range(first, total - 1))
        ends[1].extend(range(first + 1, total))
        ends[2].extend(np.diff(s).tolist())
        return first, s

    joints: dict[int, set] = defaultdict(set)
    for e, i in deck_of.items():
        for node, p in ((int(streets.start[e]), streets.points[e][0]), (int(streets.end[e]), streets.points[e][-1])):
            joints[i].add((node, span_lines[i].project(shapely.Point(p))))
    deck_piece = {}
    base = []
    for i in road:
        deck_piece[i] = len(pieces)
        first, s = add(spans[i][:, :2], [at for _, at in joints[i]], "deck", i, bridges[i]["width"] / 2)
        base.append(np.interp(s, arc_of(spans[i]), spans[i][:, 2]))
        for node, at in joints[i]:
            nodes[node_key(node, -1 - i)].append(first + int(np.argmin(np.abs(s - at))))
    for e in ground_edges:
        first, s = add(streets.points[e], [], "street", e, float(streets.half[e]))
        nodes[node_key(int(streets.start[e]), e)].append(first)
        nodes[node_key(int(streets.end[e]), e)].append(first + len(s) - 1)

    # Rampas de partida por vías que no están en la red (de servicio): se guardan tal cual. Se miran con
    # las calles donde estaban: junto a la suya, ya corrida, la rampa de una calle parecería de servicio.
    street_tree = shapely.STRtree([shapely.LineString((streets.origin or streets.points)[e]) for e in ground_edges])
    leaving: dict[int, list[np.ndarray]] = defaultdict(list)
    straight = math.cos(math.radians(oc["maxTurnDeg"]))
    for e in ground_edges:
        line = lines[e]
        for node, ahead in ((int(streets.start[e]), line), (int(streets.end[e]), line.reverse())):
            tip, far = (np.asarray(ahead.interpolate(d).coords[0]) for d in (0, oc["ownStreet"]))
            leaving[node].append(unit(far - tip))
    for i in road:
        p = points_of(bridges[i])
        k = np.flatnonzero(np.asarray(bridges[i]["part"]) == SPAN)
        deck = pieces[deck_piece[i]]
        for run, joint in ((np.arange(k[0], -1, -1), deck.first), (np.arange(k[-1], len(p)), deck.first + deck.count - 1)):
            if len(run) < 2:
                continue
            _, gap = street_tree.query_nearest(shapely.points(p[run[1:], :2]), return_distance=True, all_matches=False)
            # La avenida que sale de frente de esa punta es la rampa, aunque al lado vaya otra vía de
            # servicio (el carril de la Metrovía): sin esto la avenida se quedaba al pie del muro.
            tip = deck.s[joint - deck.first]
            ahead = unit(np.array([np.interp(oc["ownStreet"], arc_of(p[run]), p[run, j]) for j in (0, 1)]) - p[run[0], :2])
            own = any(float(way @ ahead) > straight for node, at in joints[i] if abs(at - tip) < oc["ownStreet"] / 2 for way in leaving[node])
            if np.median(gap) > 1.2 and not own:
                first, _ = add(p[run, :2], [], "service", i, bridges[i]["width"] / 2)
                nodes[("service", joint)] = [first, joint]

    points = np.concatenate(xy)
    piece = np.repeat(np.arange(len(pieces)), [p.count for p in pieces])
    is_deck = np.asarray([p.kind == "deck" for p in pieces])[piece]
    base_y = np.full(total, np.nan)
    base_y[is_deck] = np.concatenate(base)

    # Puntas de tablero que la red no une (vías de servicio): lo que tengan encima, a su altura.
    near = cKDTree(points)
    joined = {q for v in nodes.values() for q in v}
    for i in road:
        deck = pieces[deck_piece[i]]
        for j in (deck.first, deck.first + deck.count - 1):
            if j in joined:
                continue
            for q in near.query_ball_point(points[j], 0.9):
                if piece[q] != piece[j] and not (is_deck[q] and abs(base_y[q] - base_y[j]) > 1):
                    nodes[("near", j)] = [j, q]
                    break

    pairs = [(v[0], q) for v in nodes.values() for q in v[1:]]
    a = np.asarray([*ends[0], *(p for p, _ in pairs)], dtype=np.int64)
    b = np.asarray([*ends[1], *(q for _, q in pairs)], dtype=np.int64)
    length = np.asarray([*ends[2], *(EPS for _ in pairs)])
    tangent = np.concatenate([tangents(q) if len(q) > 1 else np.zeros((1, 2)) for q in xy])
    net = Net(
        xy=points,
        ground=ground(points[:, 0], points[:, 1]),
        half=np.concatenate(half),
        piece=piece,
        deck=is_deck,
        base=base_y,
        tangent=tangent,
        pieces=pieces,
        deck_piece=deck_piece,
        nodes=list(nodes.values()),
        node_ids=list(nodes),
        split=split,
        links=(a, b, length),
        lines=np.asarray([shapely.LineString(q) if len(q) > 1 else shapely.Point(q[0]) for q in xy], dtype=object),
    )
    for p, q in zip(a.tolist(), b.tolist(), strict=True):
        net.hop[p].append(q)
        net.hop[q].append(p)
    for n, v in enumerate(net.nodes):
        for q in v:
            net.at_node[q].append(n)
    return net


class Heights:
    """Alturas de la red: lo que pide cada tablero, repartido con la pendiente de cada tramo."""

    def __init__(self, net: Net, wet: np.ndarray, oc: dict, deck: float, above: float) -> None:
        self.net = net
        self.oc = oc
        self.clear = oc["clearance"] + deck
        self.grade = np.full(len(net.links[0]), oc["grade"])
        self.merged: set[tuple[int, int]] = set()
        self.crossings: list[tuple[np.ndarray, int]] = []
        self.need = np.full(len(net.xy), -np.inf)
        # Lo que piden los valles rellenos (`fill_valleys`): vale para la pendiente con que se midió.
        self.level = np.full(len(net.xy), -np.inf)
        # Junto a una punta empinada (`steepTips`) el gálibo es `steepSpare` m menor.
        self.spare = np.zeros(len(net.xy))
        for p in net.pieces:
            ends = net.xy[[p.first, p.first + p.count - 1]]
            if p.kind == "deck" and any(math.dist(e, at) < 25 for e in ends for at in oc["steepTips"]):
                self.spare[p.first : p.first + p.count] = oc["steepSpare"]
        for p in net.pieces:
            if p.kind != "deck":
                continue
            k = np.arange(p.first, p.first + p.count)
            from_end = np.minimum(p.s, p.s[-1] - p.s)
            self.need[k] = net.ground[k] + np.minimum(above, 0.05 * from_end)
        river = wet & net.deck
        self.need[river] = np.maximum(self.need[river], net.base[river])
        # Los estribos macizos de un tablero de `raised`.
        self.solid = np.zeros(len(net.xy), dtype=bool)
        # Los de la lista que ya no encuentran su tablero.
        self.lost = [item for item in oc.get("raised", []) if not self.raise_deck(item)]
        self.tree = shapely.STRtree(net.lines)
        self.y = net.ground.copy()

    def raise_deck(self, item: dict) -> bool:
        """Un viaducto que no cruza nada (`raised`): la foto da el alto de su piso en unos puntos de su eje
        (`line`: x, z, y), y entre ellos va recto. Las puntas siguen bajando a la calle, y con `solid` el primer y el
        último tramo van sobre un muro y no sobre pilas. Devuelve si algún tablero pasa por esos puntos."""
        line = np.asarray(item["line"], dtype=float)
        spots = shapely.points(line[:, :2])
        decks = [k for k, p in enumerate(self.net.pieces) if p.kind == "deck"]
        far = np.asarray([shapely.distance(self.net.lines[k], spots).max() for k in decks])
        if far.min() > 2:
            return False
        p = self.net.pieces[decks[int(far.argmin())]]
        at = shapely.line_locate_point(self.net.lines[decks[int(far.argmin())]], spots)
        order = np.argsort(at)
        k = p.first + np.flatnonzero((p.s >= at.min()) & (p.s <= at.max()))
        self.need[k] = np.maximum(self.need[k], np.interp(p.s[k - p.first], at[order], line[order, 2]))
        if item.get("solid"):
            self.solid[p.first : p.first + p.count] = (p.s < at[order[1]]) | (p.s > at[order[-2]])
        return True

    @property
    def lift(self) -> np.ndarray:
        """Cuánto se levanta cada muestra de calle (0 en los tableros)."""
        return np.where(self.net.deck, 0.0, self.y - self.net.ground)

    def find_crossings(self, pieces: list[int], lifted: np.ndarray | None = None) -> int:
        """Lo que cada pieza cruza por encima sin compartir un nodo. Entre dos tableros va arriba el que ya iba arriba."""
        net = self.net
        found = 0
        for p in pieces:
            me = net.pieces[p]
            line = net.lines[p]
            for r in self.tree.query(line, predicate="intersects").tolist():
                other = net.pieces[r]
                if r == p or (other.kind == "service" and me.kind == "deck" and other.ref == me.ref):
                    continue
                if lifted is not None and other.kind == "deck":
                    continue
                for h in shapely.get_parts(shapely.intersection(line, net.lines[r])):
                    if shapely.get_type_id(h) != 0:
                        continue
                    at, at2 = line.project(h), net.lines[r].project(h)
                    k = me.first + int(np.argmin(np.abs(me.s - at)))
                    q = other.first + int(np.argmin(np.abs(other.s - at2)))
                    if lifted is not None and (lifted[k] < self.oc["solidMax"] or lifted[q] > lifted[k] - 1):
                        continue
                    if self.shares_node(k, me, q) or self.dead_end(q):
                        continue
                    if net.deck[q] and net.base[k] - net.base[q] < 2:
                        continue
                    t1, t2 = net.tangent[k], net.tangent[q]
                    sine = max(abs(float(t1[0] * t2[1] - t1[1] * t2[0])), self.oc["crossingMinSine"])
                    # Los carriles de abajo asoman por el lado ancho del tablero cuando el cruce es sesgado.
                    skew = net.half[k] * abs(float(t1 @ t2))
                    reach = (net.half[q] + self.oc["crossingPad"] + skew) / sine
                    over = me.first + np.flatnonzero(np.abs(me.s - at) <= reach)
                    self.crossings.append((np.union1d(over, [k]), q))
                    # Lo de abajo también sube o baja: cuenta cada muestra que queda bajo el tablero.
                    beside = other.first + np.flatnonzero(np.abs(other.s - at2) <= (net.half[k] + net.half[q]) / sine)
                    line_up = net.xy[me.first : me.first + me.count]
                    for r2 in beside.tolist():
                        far = np.hypot(*(line_up - net.xy[r2]).T)
                        j = int(np.argmin(far))
                        if r2 != q and far[j] < net.half[k] + net.half[r2] and not self.shares_node(me.first + j, me, r2):
                            self.crossings.append((me.first + np.flatnonzero(np.abs(me.s - me.s[j]) <= self.oc["step"]), r2))
                    found += 1
        return found

    def dead_end(self, q: int) -> bool:
        """La calle termina contra esta rampa (se separó de ella y no sigue del otro lado): no pide
        gálibo, se corta donde empieza el muro."""
        p = self.net.pieces[self.net.piece[q]]
        for tip in (p.first, p.first + p.count - 1):
            if abs(tip - q) <= 3 and any(self.net.node_ids[n] in self.net.split and len(self.net.nodes[n]) == 1 for n in self.net.at_node.get(tip, ())):
                return True
        return False

    def shares_node(self, k: int, me: Piece, q: int) -> bool:
        net = self.net
        for u in range(max(me.first, k - 3), min(me.first + me.count, k + 4)):
            for n in net.at_node.get(u, ()):
                if any(net.piece[z] == net.piece[q] and abs(z - q) <= 3 for z in net.nodes[n]):
                    return True
        return False

    def merge_cost(self) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        net = self.net
        if not self.merged:
            none = np.zeros(0, dtype=np.int64)
            return none, none, np.zeros(0)
        pairs = np.asarray(sorted(self.merged), dtype=np.int64)
        a, b = pairs[:, 0], pairs[:, 1]
        d = net.xy[b] - net.xy[a]
        along = np.minimum(np.abs((d * net.tangent[a]).sum(axis=1)), np.abs((d * net.tangent[b]).sum(axis=1)))
        return a, b, np.maximum(along * self.oc["mergeSlope"], EPS)

    def solve(self, grade: np.ndarray | None = None) -> np.ndarray:
        """Lo más bajo que cumple todo: cada pedido baja por la red con la pendiente de cada tramo
        (el camino más corto desde un punto común). Un tablero sobre otro pide su altura más el gálibo."""
        net = self.net
        n = len(net.xy)
        a, b, length = net.links
        ma, mb, mcost = self.merge_cost()
        cost = np.maximum(length * (self.grade if grade is None else grade), EPS)
        rows, cols, weights = np.concatenate([a, ma]), np.concatenate([b, mb]), np.concatenate([cost, mcost])
        need = np.maximum(self.need, self.level)
        top = 1000.0
        y = first = None
        for turn in range(8):
            k = np.flatnonzero(np.isfinite(need))
            graph = csr_matrix(
                (np.concatenate([weights, top - need[k]]), (np.concatenate([rows, np.full(len(k), n)]), np.concatenate([cols, k]))),
                shape=(n + 1, n + 1),
            )
            down = dijkstra(graph, directed=False, indices=n, limit=top + 10)[:n]
            now = np.maximum(top - down, net.ground)
            if y is not None and np.abs(now - y).max() < 0.02:
                break
            y = now
            # La rampa de una calle cuenta como la dejó la primera vuelta: una que pasa bajo su
            # propio tablero lo haría subir sin fin.
            if turn == 1:
                first = y.copy()
            for over, q in self.crossings:
                below = y[q] if net.deck[q] or first is None else min(y[q], first[q])
                need[over] = np.maximum(need[over], below + self.clear - self.spare[over])
        return y

    def merge(self, free: np.ndarray, rank: np.ndarray) -> None:
        """Dónde se funden dos calzadas: desde cada nodo común, mientras sigan encimadas. `free` son
        las alturas sin fundir nada: la calle que sigue encimada más de `mergeMax` m mientras la
        otra sube no entra a ella, le corre por debajo o al lado. Tampoco la avenida o la calle de
        barrio (`rank`, por muestra) que tendría que subir más de lo suyo."""
        net, oc = self.net, self.oc
        lifted = np.where(net.deck, 1.0, free - net.ground)
        most = np.asarray([oc["cornerLocal"], oc["cornerMax"], math.inf])[rank]
        hot = np.zeros(len(net.pieces), dtype=bool)
        hot[net.piece[lifted > 0.05]] = True

        def around(q: int) -> list[int]:
            seen, edge = {q}, [q]
            for _ in range(4):
                edge = [n for f in edge for n in net.hop[f] if n not in seen and not seen.add(n)]
            return list(seen)

        for node in net.nodes:
            if len(node) < 2 or not hot[net.piece[node]].any():
                continue
            for a0 in node:
                for b0 in node:
                    if net.piece[a0] >= net.piece[b0]:
                        continue
                    seen = {(a0, b0)}
                    todo, got, far = [(a0, b0)], [], 0.0
                    while todo and far <= oc["mergeMax"]:
                        pair = todo.pop()
                        for p, q in (pair, pair[::-1]):
                            close = np.asarray(around(q))
                            for p2 in net.hop[p]:
                                c = close[net.piece[close] != net.piece[p2]]
                                if not len(c):
                                    continue
                                gap = np.hypot(*(net.xy[c] - net.xy[p2]).T)
                                k = int(np.argmin(gap))
                                q2 = int(c[k])
                                if gap[k] >= net.half[p2] + net.half[q2] + oc["mergeSpare"]:
                                    continue
                                key = (min(p2, q2), max(p2, q2))
                                if key in seen:
                                    continue
                                seen.add(key)
                                got.append(key)
                                away = float(np.hypot(*(net.xy[p2] - net.xy[a0])))
                                if not (net.deck[p2] and net.deck[q2]) and abs(free[p2] - free[q2]) > oc["mergeDrop"]:
                                    low = p2 if free[p2] < free[q2] else q2
                                    # Un ramal que corre pegado a la rampa principal es la misma calzada.
                                    far = max(far, away * oc["mergeMax"] / oc["mergeLink"] if most[low] == math.inf else away)
                                    if abs(free[p2] - free[q2]) > most[low]:
                                        far = math.inf
                                if away <= oc["mergeReach"]:
                                    todo.append(key)
                    if far <= oc["mergeMax"]:
                        self.merged.update(got)

    def fill_valleys(self, reach: float) -> None:
        """Entre dos cruces cercanos (a menos de `reach` m) el tablero va parejo: no baja para volver a subir.
        Dos tableros seguidos con un pedazo de calle en alto entre ellos cuentan como uno."""
        lines = [np.arange(p.first, p.first + p.count) for p in self.net.pieces if p.kind == "deck" and p.count >= 3]
        for k in [*lines, *self.joined_decks(), *self.ramp_lines()]:
            y, s = self.y[k], arc_of(self.net.xy[k])
            near = np.abs(s[:, None] - s[None, :]) <= reach
            before = np.where(near & (s[None, :] <= s[:, None]), y[None, :], -np.inf).max(axis=1)
            after = np.where(near & (s[None, :] >= s[:, None]), y[None, :], -np.inf).max(axis=1)
            level = np.minimum(before, after)
            self.level[k] = np.where(level > y + 0.05, np.maximum(self.level[k], level), self.level[k])

    def joined_decks(self) -> list[np.ndarray]:
        """Tablero, calle y tablero que siguen de frente, si la calle mide menos de `joinGap` m y no baja de `joinOver` m."""
        ramps, net = Ramps(self), self.net
        out = []
        for i, here in net.deck_piece.items():
            p = net.pieces[here]
            for tip, way in ((p.first, 1), (p.first + p.count - 1, -1)):
                q, direction, used, path, long = tip, -ramps.heading(tip, way), set(), [], 0.0
                while True:
                    ahead = next(((j, d) for n in net.at_node.get(q, ()) for j in net.nodes[n] for d in (1, -1) if net.deck[j] and net.piece[j] != here and float(ramps.heading(j, d) @ direction) > ramps.min_turn), None)
                    if ahead is not None:
                        break
                    step = ramps.next_street(q, direction, used)
                    if step is None:
                        break
                    k, j, d = step
                    used.add(k)
                    s = net.pieces[k]
                    long += float(s.s[-1])
                    path += range(s.first, s.first + s.count) if d > 0 else range(s.first + s.count - 1, s.first - 1, -1)
                    if long > self.oc["joinGap"]:
                        break
                    q = path[-1]
                    direction = -ramps.heading(q, -d)
                if ahead is None or not path or self.lift[path].min() < self.oc["joinOver"]:
                    continue
                j, d = ahead
                s = net.pieces[net.piece[j]]
                # Cada par sale una vez.
                if s.ref > i:
                    mine = range(p.first + p.count - 1, p.first - 1, -1) if way > 0 else range(p.first, p.first + p.count)
                    out.append(np.asarray([*mine, *path, *(range(j, s.first + s.count) if d > 0 else range(j, s.first - 1, -1))]))
        return out

    def ramp_lines(self) -> list[np.ndarray]:
        """Cada tablero con la calle en alto que sigue de frente en una punta: la rampa tampoco baja para volver a subir."""
        ramps, net = Ramps(self), self.net
        out = []
        for here in net.deck_piece.values():
            p = net.pieces[here]
            for tip, way in ((p.first, 1), (p.first + p.count - 1, -1)):
                path = ramps.down_from(tip, -ramps.heading(tip, way), set(), self.lift)
                if len(path) > 2:
                    mine = range(p.first + p.count - 1, p.first - 1, -1) if way > 0 else range(p.first, p.first + p.count)
                    out.append(np.asarray([*mine, *path]))
        return out

    def clear_along(self, margin: float) -> None:
        """La calle que corre a lo largo de su viaducto: donde él ya va alto, sube hasta darle el gálibo
        completo, sin pasar de la pendiente normal desde sus puntas. El trecho que ni así llega al gálibo en
        ningún punto se queda como iba: subirlo a medias solo dejaría un lomo en la bajada."""
        net, oc = self.net, self.oc
        flat = np.flatnonzero(~net.deck & (self.lift <= oc["lift"]))
        tree = cKDTree(net.xy[flat])
        cos_max = math.cos(math.radians(oc["shift"]["maxAngleDeg"]))
        for p in net.pieces:
            if p.kind != "deck" or p.count < 3:
                continue
            k = np.arange(p.first, p.first + p.count)
            cap = np.minimum(self.y[k[0]] + oc["grade"] * p.s, self.y[k[-1]] + oc["grade"] * (p.s[-1] - p.s))
            want = np.full(p.count, -np.inf)
            for i, near in zip(k.tolist(), tree.query_ball_point(net.xy[k], float(net.half[k[0]] + net.half[flat].max())), strict=True):
                q = flat[near]
                gap = np.hypot(*(net.xy[q] - net.xy[i]).T)
                up = self.y[i] - self.y[q]
                under = (gap < net.half[i] + margin + net.half[q] - oc["shift"]["lane"]) & (np.abs(net.tangent[q] @ net.tangent[i]) > cos_max)
                under &= (up > oc["shift"]["wall"]) & (up < self.clear)
                if under.any():
                    want[i - p.first] = float(self.y[q[under]].max()) + self.clear
            asked = np.flatnonzero(np.isfinite(want))
            for run in np.split(asked, np.flatnonzero(np.diff(p.s[asked]) > 2 * oc["step"]) + 1):
                if len(run) and (cap[run] > want[run] - oc["lift"]).any():
                    self.need[k[run]] = np.maximum(self.need[k[run]], np.minimum(want[run], cap[run]))

    def soften_toes(self) -> None:
        """Donde la rampa termina en un bordo más alto (la orilla de una zanja), baja desde él con la
        pendiente tope en vez de caer con el terreno."""
        net, oc = self.net, self.oc
        up = net.deck | (self.lift > oc["lift"])
        a, b, length = net.links
        ma, mb, mcost = self.merge_cost()
        near = up[a] | up[b]
        toes = np.unique(np.concatenate([a[near & ~up[a]], b[near & ~up[b]]]))
        if not len(toes):
            return
        n, top = len(net.xy), 1000.0
        cost = np.maximum(length[near] * oc["maxGrade"], EPS)
        rows = np.concatenate([a[near], ma, np.full(len(toes), n)])
        cols = np.concatenate([b[near], mb, toes])
        graph = csr_matrix((np.concatenate([cost, mcost, top - net.ground[toes]]), (rows, cols)), shape=(n + 1, n + 1))
        down = dijkstra(graph, directed=False, indices=n, limit=top + 10)[:n]
        self.y = np.where(up, np.maximum(self.y, top - down), self.y)

    def round_grades(self, local: np.ndarray, margin: float) -> None:
        """Curvas verticales: redondea los quiebres de pendiente de tableros y rampas. Cada muestra se acerca a
        la recta entre sus dos vecinas de frente, sin bajar del gálibo (menos `round.give` m), sin
        subir más de `round.up` y sin levantar una calle de barrio (`local`) ni lo que tiene algo encima.
        Dos calzadas que se tocan (de costado o en una esquina) no se separan de alto: quedaría un escalón entre ellas."""
        net, rc = self.net, self.oc["round"]
        n = len(net.xy)
        a, b, length = net.links
        joint = length <= 2 * EPS
        count, node = connected_components(csr_matrix((np.ones(int(joint.sum())), (a[joint], b[joint])), shape=(n, n)), directed=False)
        up = net.deck | (self.lift > self.oc["lift"])
        was = self.y.copy()
        low = np.maximum(was - rc["down"], net.ground)
        need = np.maximum(self.need, self.level)
        finite = np.isfinite(need)
        low[finite] = np.maximum(low[finite], need[finite] - rc["give"])
        # Un tablero llano que va casi en el suelo tampoco sube: la calle de debajo tendría un escalón.
        slope = np.zeros(n)
        np.maximum.at(slope, np.concatenate([a, b]), np.tile(np.abs(was[a] - was[b]) / np.maximum(length, 1.0), 2))
        flat = net.deck & (was - net.ground < self.oc["openHeight"]) & (slope < rc["flat"])
        high = np.where((local & ~net.deck) | flat, was, was + rc["up"])
        for over, q in self.crossings:
            give = np.where(self.spare[over] > 0, 0.0, rc["give"])
            low[over] = np.maximum(low[over], was[q] + self.clear - self.spare[over] - give)
            high[q] = min(high[q], was[q])
        low = np.minimum(np.where(up, low, was), was) - was
        high = np.where(up, high, was) - was
        floor, roof = np.full(count, -np.inf), np.full(count, np.inf)
        np.maximum.at(floor, node, low)
        np.minimum.at(roof, node, high)
        # Las dos vecinas de cada nodo que siguen más de frente.
        beside: dict[int, list[tuple[int, float, np.ndarray]]] = defaultdict(list)
        for i, j, d in zip(a[~joint].tolist(), b[~joint].tolist(), length[~joint].tolist(), strict=True):
            if up[i] or up[j]:
                t = (net.xy[j] - net.xy[i]) / d
                beside[int(node[i])].append((j, d, t))
                beside[int(node[j])].append((i, d, -t))
        rows = []
        for c, near in beside.items():
            best = min(((float(u[2] @ v[2]), x, y) for x, u in enumerate(near) for y, v in enumerate(near[:x])), default=(1.0, 0, 0))
            if best[0] < -0.9:
                u, v = near[best[1]], near[best[2]]
                rows.append((c, u[0], v[0], u[1], v[1]))
        if not rows:
            return
        mid, one, two = (np.asarray([r[k] for r in rows], dtype=np.int64) for k in range(3))
        d1, d2 = (np.asarray([r[k] for r in rows]) for k in (3, 4))
        base = np.zeros(count)
        base[node] = was
        ma, mb, _ = self.merge_cost()
        path = ~joint & up[a] & up[b]
        tail, head = a[path], b[path]
        steepest = np.maximum(self.oc["maxGrade"] * length[path], np.abs(was[tail] - was[head]))
        reach = net.half + margin
        rise = np.flatnonzero(up)
        near = rise[cKDTree(net.xy[rise]).query_pairs(float(reach[rise].max()) * 2, output_type="ndarray")]
        p, q = near[:, 0], near[:, 1]
        gap = net.xy[q] - net.xy[p]
        apart, turn = np.hypot(*gap.T), np.abs((net.tangent[p] * net.tangent[q]).sum(axis=1))
        along = (apart < reach[p] + reach[q]) & (np.abs((gap * net.tangent[p]).sum(axis=1)) < self.oc["step"] / 2 + EPS)
        # En una esquina se pisan donde el eje de una cae dentro del ancho de la otra.
        corner = apart < np.maximum(reach[p], reach[q])
        touch = (net.piece[p] != net.piece[q]) & (np.abs(was[p] - was[q]) < rc["beside"]) & np.where(turn > 0.9, along, corner)
        tail, head = np.concatenate([tail, p[touch]]), np.concatenate([head, q[touch]])
        steepest = np.concatenate([steepest, np.maximum(np.abs(was[p] - was[q])[touch], self.oc["lift"])])

        def ease(off: np.ndarray, times: int) -> np.ndarray:
            """Nada queda más empinado que la tope (o que como estaba)."""
            for _ in range(times):
                y = was + off[node]
                rise = y[tail] - y[head]
                over = np.sign(rise) * np.maximum(np.abs(rise) - steepest, 0) / 2
                push, hits = np.zeros(count), np.zeros(count)
                np.add.at(push, node[tail], -over)
                np.add.at(push, node[head], over)
                np.add.at(hits, node[tail], over != 0)
                np.add.at(hits, node[head], over != 0)
                off = np.clip(off + push / np.maximum(hits, 1), floor, roof)
            return off

        off = np.zeros(count)
        for _ in range(rc["turns"]):
            y = was + off[node]
            step = np.zeros(count)
            step[mid] = 0.5 * ((y[one] * d2 + y[two] * d1) / (d1 + d2) - (base + off)[mid])
            off = np.clip(off + step, floor, roof)
            off = ease(off, 4)
            # Lo que va pegado se mueve junto.
            total, times = off.copy(), np.ones(count)
            np.add.at(total, node[ma], off[node[mb]])
            np.add.at(times, node[ma], 1)
            np.add.at(total, node[mb], off[node[ma]])
            np.add.at(times, node[mb], 1)
            off = np.clip(total / times, floor, roof)
        self.y = was + ease(off, 60)[node]

    def join_ramps(self, rank: np.ndarray, free: np.ndarray) -> None:
        """Dos rampas que corren encimadas en el mismo sentido y casi a la misma altura son una sola
        calzada, aunque la red no las una en un nodo."""
        net, oc = self.net, self.oc
        ramps = np.flatnonzero(~net.deck & (rank == LINK) & (net.half > 0))
        hot = np.zeros(len(net.pieces), dtype=bool)
        hot[net.piece[free - net.ground > oc["lift"]]] = True
        ramps = ramps[hot[net.piece[ramps]]]
        if not len(ramps):
            return
        for i, j in cKDTree(net.xy[ramps]).query_pairs(float(net.half[ramps].max()) * 2 + oc["mergeSpare"]):
            p, q = int(ramps[i]), int(ramps[j])
            gap = float(np.hypot(*(net.xy[p] - net.xy[q])))
            if net.piece[p] == net.piece[q] or gap >= net.half[p] + net.half[q] + oc["mergeSpare"] or max(free[p] - net.ground[p], free[q] - net.ground[q]) <= oc["lift"]:
                continue
            if abs(free[p] - free[q]) > 2 * oc["mergeDrop"] or abs(float(net.tangent[p] @ net.tangent[q])) < 0.95:
                continue
            beside = np.arange(max(q - 1, 0), min(q + 2, len(net.xy)))
            if gap <= np.hypot(*(net.xy[beside] - net.xy[p]).T).min() + 1e-9:
                self.merged.add((min(p, q), max(p, q)))

    def join_twins(self, margin: float) -> None:
        """Tableros pegados que ya iban casi a la misma altura (las dos calzadas de un puente): la misma."""
        net = self.net
        decks = np.flatnonzero(net.deck)
        reach = net.half + margin
        for i, j in cKDTree(net.xy[decks]).query_pairs(float(reach[decks].max()) * 2):
            p, q = int(decks[i]), int(decks[j])
            if net.piece[p] == net.piece[q] or abs(net.base[p] - net.base[q]) >= 2:
                continue
            gap = float(np.hypot(*(net.xy[p] - net.xy[q])))
            if gap >= reach[p] + reach[q] - 0.3:
                continue
            beside = np.arange(max(q - 1, 0), min(q + 2, len(net.xy)))
            if gap <= np.hypot(*(net.xy[beside] - net.xy[p]).T).min() + 1e-9:
                self.merged.add((min(p, q), max(p, q)))


def level_corners(h: Heights, margin: float) -> np.ndarray:
    """Tramos donde una calle levantada recibe a otra de costado: ahí la calzada va plana, para que
    las dos superficies calcen sin gradas en todo el ancho."""
    net = h.net
    lift = np.where(net.deck, h.y - net.ground, h.lift)
    a, b, length = net.links
    flat = np.zeros(len(a), dtype=bool)
    beside: dict[int, list[tuple[int, int, float]]] = defaultdict(list)
    for k, (p, q, d) in enumerate(zip(a.tolist(), b.tolist(), length.tolist(), strict=True)):
        beside[p].append((q, k, d))
        beside[q].append((p, k, d))
    for node in net.nodes:
        if len(node) < 2 or lift[node].min() < h.oc["lift"]:
            continue
        turn = net.tangent[node]
        if np.abs(turn @ turn.T).min() > math.cos(math.radians(h.oc["cornerDeg"])):
            continue
        reach = float(net.half[node].max()) + margin
        far = {node[0]: 0.0}
        todo = [node[0]]
        while todo:
            p = todo.pop()
            for q, k, d in beside[p]:
                if far[p] + d <= reach + h.oc["step"] / 2 and far[p] + d < far.get(q, math.inf):
                    far[q] = far[p] + d
                    todo.append(q)
                    flat[k] = True
    return flat


class Ramps:
    """Por qué calles baja cada tablero (`mains`) y cuáles suben con él desde una esquina."""

    def __init__(self, heights: Heights) -> None:
        self.h = heights
        self.net = heights.net
        self.min_turn = math.cos(math.radians(heights.oc["maxTurnDeg"]))

    def heading(self, q: int, way: int) -> np.ndarray:
        p = self.net.pieces[self.net.piece[q]]
        ahead = min(max(q + way * 2, p.first), p.first + p.count - 1)
        return unit(self.net.xy[ahead] - self.net.xy[q])

    def next_street(self, q: int, direction: np.ndarray, used: set[int]) -> tuple[int, int, int] | None:
        best, found = self.min_turn, None
        for n in self.net.at_node.get(q, ()):
            for j in self.net.nodes[n]:
                k = int(self.net.piece[j])
                p = self.net.pieces[k]
                if p.kind == "deck" or k == self.net.piece[q] or k in used:
                    continue
                for tip, way in ((p.first, 1), (p.first + p.count - 1, -1)):
                    if j != tip:
                        continue
                    same = min(self.net.half[j], self.net.half[q]) / max(self.net.half[j], self.net.half[q])
                    dot = float(self.heading(j, way) @ direction)
                    if dot > self.min_turn:
                        dot += 0.1 * float(same)
                    if dot > best:
                        best, found = dot, (k, j, way)
        return found

    def down_from(self, q: int, direction: np.ndarray, used: set[int], lift: np.ndarray) -> list[int]:
        """Muestras levantadas siguiendo de frente desde `q`; la última ya toca el suelo."""
        tol = self.h.oc["lift"]
        out: list[int] = []
        while (step := self.next_street(q, direction, used)) is not None:
            k, j, way = step
            if lift[j] <= tol:
                return out
            used.add(k)
            p = self.net.pieces[k]
            i = j
            while p.first <= i < p.first + p.count:
                out.append(i)
                if lift[i] <= tol:
                    return out
                i += way
            q = i - way
            direction = -self.heading(q, -way)
        return out

    def mains(self, widths: dict[int, float]) -> dict[int, tuple[list[int], list[int]]]:
        used: set[int] = set()
        lift = self.h.lift
        out = {}
        for i in sorted(self.net.deck_piece, key=lambda i: -widths[i]):
            p = self.net.pieces[self.net.deck_piece[i]]
            a, b = p.first, p.first + p.count - 1
            out[i] = (self.down_from(a, -self.heading(a, 1), used, lift), self.down_from(b, -self.heading(b, -1), used, lift))
        return out

    def on_main(self, mains: dict) -> np.ndarray:
        mask = self.net.deck.copy()
        for before, after in mains.values():
            mask[before] = mask[after] = True
        return mask

    def corners(self, owner: np.ndarray, widths: dict[int, float]) -> dict[int, float]:
        """Metros de calle que suben desde una esquina, por punta de tablero."""
        main = self.on_main(self.mains(widths))
        lift = self.h.lift
        a, b, length = self.net.links
        up = (lift[a] > self.h.oc["lift"]) & (lift[b] > self.h.oc["lift"]) & ~(main[a] & main[b])
        out: dict[int, float] = defaultdict(float)
        for k in np.flatnonzero(up):
            out[int(owner[a[k]])] += float(length[k])
        return out


def settle_heights(net: Net, wet: np.ndarray, oc: dict, deck: float, above: float, margin: float, widths: dict[int, float], rank: np.ndarray) -> tuple[Heights, Ramps]:
    h = Heights(net, wet, oc, deck, above)
    decks = [k for k, p in enumerate(net.pieces) if p.kind == "deck"]
    h.find_crossings(decks)
    free = h.y = h.solve()
    # Una rampa alta también puede pasar sobre una calle que no la toca.
    h.find_crossings(sorted({int(net.piece[k]) for k in np.flatnonzero(h.lift > oc["solidMax"])}), h.lift)
    free = h.y = h.solve()
    kinds = np.asarray([int(rank[p.ref]) if p.kind == "street" else LINK for p in net.pieces])[net.piece]
    h.merge(free, kinds)
    h.join_ramps(kinds, free)
    h.join_twins(margin)
    h.y = h.solve()
    h.fill_valleys(oc["level"])
    h.y = h.solve()
    h.clear_along(margin)
    h.y = h.solve()
    h.fill_valleys(oc["level"])
    h.y = h.solve()

    ramps = Ramps(h)
    tips = np.unique([t for i in net.deck_piece for p in [net.pieces[net.deck_piece[i]]] for t in (p.first, p.first + p.count - 1)])
    a, b, length = net.links
    n = len(net.xy)
    graph = csr_matrix((np.maximum(length, EPS), (a, b)), shape=(n, n))
    _, _, owner = dijkstra(graph, directed=False, indices=tips, min_only=True, return_predecessors=True)
    # Cada punta, con la menor pendiente que deja sus esquinas en el suelo; si ninguna alcanza, la tope
    # (sube menos calle).
    choice: dict[int, float] = {}
    up: dict[int, float] = {}
    for grade in np.linspace(oc["grade"], oc["maxGrade"], oc["gradeSteps"]):
        h.y = h.solve(np.full(len(a), grade))
        up = ramps.corners(owner, widths)
        for t in tips.tolist():
            if t not in choice and up.get(t, 0.0) < 1:
                choice[t] = float(grade)
    h.grade = np.asarray([choice.get(int(owner[k]), oc["maxGrade"] if owner[k] in up else oc["grade"]) for k in a])
    h.y = h.solve()
    # La punta que no tiene otra salida que una calle de barrio baja como en el puente de antes.
    steep = {int(t) for t in tips for at in oc["steepTips"] if math.dist(net.xy[t], at) < 25}
    river = wet & net.deck
    for _ in range(6):
        # Lo que sube desde una esquina baja con la pendiente tope: ocupa menos calle.
        main = ramps.on_main(ramps.mains(widths))
        h.grade = np.where(main[a] & main[b], h.grade, oc["maxGrade"])
        h.grade = np.where(np.isin(owner[a], list(steep)), oc["steepGrade"], h.grade)
        h.y = h.solve()
        h.grade = np.where(level_corners(h, margin) & ~np.isin(owner[a], list(steep)), 0.0, h.grade)
        h.y = h.solve()
        # Un puente chico sobre un estero no levanta su esquina: pierde lo que a la calle le sobra.
        over = np.flatnonzero((kinds == LOCAL) & ~net.deck & ~main & (h.lift > oc["cornerLocal"]) & (h.lift < 2 * oc["cornerLocal"]))
        lower: dict[int, float] = {}
        for q in over.tolist():
            t = int(net.piece[owner[q]])
            lower[t] = max(lower.get(t, 0.0), float(h.lift[q]) - oc["cornerLocal"] + 0.05)
        lower = {t: v for t, v in lower.items() if river[net.pieces[t].first : net.pieces[t].first + net.pieces[t].count].any()}
        if not lower:
            break
        for t, v in lower.items():
            k = np.arange(net.pieces[t].first, net.pieces[t].first + net.pieces[t].count)
            h.need[k] = np.maximum(h.need[k] - v, net.ground[k])
            h.level[k] -= v
    # Los valles, otra vez con las pendientes que quedaron: con las de antes sobraría un lomo en la bajada.
    h.level[:] = -np.inf
    h.y = h.solve()
    for _ in range(3):
        h.fill_valleys(oc["level"])
        h.y = h.solve()
    # Una zanja del terreno lejos de todo tablero no es una rampa: la calle la sigue como antes.
    up = net.deck | (h.lift > oc["lift"])
    joined = up[a] & up[b]
    ma, mb, _ = h.merge_cost()
    _, group = connected_components(csr_matrix((np.ones(int(joined.sum()) + len(ma)), (np.concatenate([a[joined], ma]), np.concatenate([b[joined], mb]))), shape=(n, n)), directed=False)
    h.y = np.where(~np.isin(group, group[net.deck]) & (h.lift > oc["lift"]), net.ground, h.y)
    h.soften_toes()
    h.round_grades(kinds == LOCAL, margin)
    return h, ramps


def viaduct_corners(net: Net, h: Heights, ramps: Ramps, streets: Streets, widths: dict[int, float]) -> dict[int, set]:
    """Nodos donde una rampa pasa y alguna vía deja de tocarla, porque lo que tendría que subir no es
    una rampa de verdad: una calle de barrio, la avenida que corre por debajo de su propio viaducto, o una esquina
    que arrastraría a su altura más de `cornerReach` m de ramales. Por nodo, lo que sigue arriba."""
    oc = h.oc
    lift = np.where(net.deck, h.y - net.ground, h.lift)
    mains = ramps.mains(widths)
    main = ramps.on_main(mains)
    a, b, length = net.links
    up = (lift[a] > oc["lift"]) & (lift[b] > oc["lift"]) & ~(main[a] & main[b])
    n = len(net.xy)
    _, group = connected_components(csr_matrix((np.ones(int(up.sum())), (a[up], b[up])), shape=(n, n)), directed=False)
    raised = np.bincount(group[a[up]], weights=length[up], minlength=n)
    out: dict[int, set] = {}
    worst: dict[int, tuple[float, int, set]] = {}

    tops = np.flatnonzero(main)
    over = cKDTree(net.xy[tops])

    def passes(members: list[int]) -> bool:
        """Lo que queda arriba sigue por las dos bandas: una punta suelta no pasa por encima de nada."""
        if len(members) != 1:
            return len(members) > 1
        p = net.pieces[net.piece[members[0]]]
        return p.first < members[0] < p.first + p.count - 1

    def names(members: list[int]) -> set:
        over = [net.pieces[net.piece[k]] for k in members]
        return {-1 - s.ref if s.kind == "deck" else s.ref for s in over}

    def below(arm: int, reach: float) -> bool:
        """La calle sigue por debajo de lo que pasa: a `reach` m del nodo todavía va encimada."""
        p = net.pieces[net.piece[arm]]
        away = np.abs(p.s - p.s[arm - p.first])
        k = p.first + int(np.argmin(np.abs(away - reach)))
        far, m = over.query(net.xy[k])
        return bool(far < 0.6 * (net.half[tops[m]] + net.half[k]))

    def too_high(arm: int, high: float, mine: list[int]) -> bool:
        rank = int(streets.rank[net.pieces[net.piece[arm]].ref])
        # En la punta de un tablero la avenida sale de él: es su rampa.
        if rank == LOCAL:
            return high > oc["cornerLocal"] or below(arm, oc["underAt"] / 2)
        if rank != AVENUE or high <= oc["cornerLocal"] or any(net.deck[m] and not passes([m]) for m in mine):
            return False
        return below(arm, oc["underAt"])

    for at, node in enumerate(net.node_ids):
        if not isinstance(node, int):
            continue
        q = net.nodes[at]
        high = float(lift[q].max())
        if len(q) < 2 or high <= oc["openHeight"]:
            continue
        mine = [k for k in q if main[k] or net.pieces[net.piece[k]].kind != "street"]
        arms = [k for k in q if k not in mine]
        # Las de `groundStreets` se quedan en el suelo aunque parezcan seguir a la rampa.
        flat = [k for k in q if net.pieces[net.piece[k]].kind == "street" and any(net.lines[net.piece[k]].distance(shapely.Point(at)) < 3 for at in oc["groundStreets"])]
        low = flat or [k for k in arms if too_high(k, high, mine)]
        low += [k for k in arms if flat and k not in flat and too_high(k, high, mine)]
        stay = [k for k in q if k not in low]
        if low and passes(stay):
            out[node] = names(stay)
        elif arms and passes(mine) and high >= oc["cornerMax"]:
            g = max((int(group[k]) for k in q), key=lambda g: raised[g])
            if raised[g] > oc["cornerReach"] and high > worst.get(g, (0.0,))[0]:
                worst[g] = (high, node, names(mine))
    # De cada grupo, de a una: la más alta suele bastar.
    return {**{node: over for _, node, over in worst.values()}, **out}


def simplify(rec: dict, spacing: float) -> None:
    """Quita los puntos que no cambian la forma (5 cm en planta, 2 cm en alto), con uno cada `spacing` m."""
    p, part = rec["xyz"], rec["part"]
    # Sin puntos casi repetidos (los de un nodo, uno por calle); las puntas se quedan.
    far = [0]
    for k in range(1, len(p) - 1):
        if math.dist(p[k, :2], p[far[-1], :2]) > 0.3 and (math.dist(p[k, :2], p[-1, :2]) > 0.3):
            far.append(k)
    far.append(len(p) - 1)
    # Ni pasitos hacia atrás (donde el eje del tablero y el de la calle no calzan): ahí el borde se
    # cruzaría en medio de la calzada.
    k = 1
    while k < len(far) - 1:
        a, b = p[far[k], :2] - p[far[k - 1], :2], p[far[k + 1], :2] - p[far[k], :2]
        if min(np.hypot(*a), np.hypot(*b)) < 1 and unit(a) @ unit(b) < 0.5:
            del far[k]
            k = max(k - 1, 1)
        else:
            k += 1
    p, part = p[far], part[far]
    s = arc_of(p)
    keep, k = [0], 0
    while k < len(p) - 1:
        last = k + 1
        for j in range(k + 2, len(p)):
            if s[j] - s[k] > spacing + 0.01 or (part[k : j + 1] != part[k]).any():
                break
            line = p[k] + (p[j] - p[k]) * ((s[k : j + 1] - s[k]) / (s[j] - s[k]))[:, None]
            off = np.abs(line - p[k : j + 1])
            if off[:, :2].max() > 0.05 or off[:, 2].max() > 0.02:
                break
            last = j
        keep.append(last)
        k = last
    rec["xyz"], rec["part"] = p[keep], part[keep]


def chain_runs(net: Net, runs: list[list[int]], min_turn: float) -> list[list[int]]:
    """Une de frente los tramos levantados que se tocan en un nodo: menos cortes en el muro."""

    def leaving(run: list[int], end: int) -> np.ndarray:
        a, b = (run[-2], run[-1]) if end else (run[1], run[0])
        return unit(net.xy[b] - net.xy[a])

    live = dict(enumerate(runs))
    while True:
        at: dict[int, list[tuple[int, int]]] = defaultdict(list)
        for r, run in live.items():
            for end in (0, 1):
                for n in net.at_node.get(run[-end], ()):
                    at[n].append((r, end))
        best = None
        for tips in at.values():
            for x, (r1, e1) in enumerate(tips):
                for r2, e2 in tips[x + 1 :]:
                    if r1 == r2 or abs(net.half[live[r1][0]] - net.half[live[r2][0]]) > 1.2:
                        continue
                    dot = -float(leaving(live[r1], e1) @ leaving(live[r2], e2))
                    if dot > (best[0] if best else min_turn):
                        best = (dot, r1, e1, r2, e2)
        if best is None:
            return list(live.values())
        _, r1, e1, r2, e2 = best
        a = live[r1] if e1 else live[r1][::-1]
        b = live[r2][::-1] if e2 else live[r2]
        live[r1] = a + b
        del live[r2]


def deck_records(bridges: list[dict], streets: Streets, net: Net, h: Heights, ramps: Ramps, widths: dict[int, float], style: dict, spacing: float) -> list[dict]:
    """Los tableros con su rampa por la calle de enfrente, y una rampa por cada calle que sube con ellos."""
    y, lift, oc = h.y, h.lift, h.oc
    mains = ramps.mains(widths)
    on_main = ramps.on_main(mains)
    under = np.zeros(len(net.xy), dtype=bool)
    for over, _ in h.crossings:
        ring = set(over.tolist())
        for _ in range(2):
            ring |= {n for k in ring for n in net.hop[k] if on_main[n] and y[n] - net.ground[n] > oc["solidMax"]}
        under[list(ring)] = True
    done: set[tuple[int, int]] = set()

    def record(head: dict, q: list[int], source: int | None) -> None:
        q = np.asarray(q)
        part = np.where((net.deck[q] & ~h.solid[q]) | under[q], SPAN, RAMP)
        rec = {"head": head, "xyz": np.column_stack([net.xy[q], y[q]]), "part": part, "source": source, "rank": 0 if source is not None else 1, "base": source}
        done.update(zip(q.tolist(), q[1:].tolist(), strict=False))
        done.update(zip(q[1:].tolist(), q.tolist(), strict=False))
        simplify(rec, spacing)
        if len(rec["xyz"]) > 1:
            out.append(rec)

    def head_of(bridge: dict) -> dict:
        return {k: v for k, v in bridge.items() if k not in ("pts", "part", "open")}

    def as_wide(q: list[int], half: float) -> list[int]:
        """La rampa llega hasta donde la calle se ensancha: de ahí sigue otra, con el ancho de la calle."""
        wide = np.flatnonzero(net.half[q] > half + 0.6)
        return q[: int(wide[0])] if len(wide) else q

    out: list[dict] = []
    for i, k in net.deck_piece.items():
        p = net.pieces[k]
        before, after = (as_wide(q, widths[i] / 2) for q in mains[i])
        record(head_of(bridges[i]), [*before[::-1], *range(p.first, p.first + p.count), *after], i)

    runs = []
    for p in net.pieces:
        if p.kind == "deck" or p.count < 2:
            continue
        k = np.arange(p.first, p.first + p.count)
        up = (lift[k[:-1]] > oc["lift"]) | (lift[k[1:]] > oc["lift"])
        if up.any():
            up &= np.asarray([(a, a + 1) not in done for a in k[:-1].tolist()])
            runs.extend(list(range(int(k[a]), int(k[a]) + b - a + 1)) for a, b in runs_of(up))
    for run in chain_runs(net, runs, ramps.min_turn):
        p = net.pieces[net.piece[run[len(run) // 2]]]
        head = {"kind": "road", "name": "", **style, "covered": False, "attached": False, **streets.look[p.ref]} if p.kind == "street" else head_of(bridges[p.ref])
        before = len(out)
        record(head, run, None)
        for rec in out[before:]:
            rec["local"] = p.kind == "street" and streets.rank[p.ref] == LOCAL
    return out


def carry_walkways(bridges: list[dict], records: list[dict], ground: Callable, reach: float) -> list[dict]:
    """Veredas, ciclovías y escaleras colgadas de un tablero que cambió de altura: van con él."""
    road = [(i, points_of(b)) for i, b in enumerate(bridges) if b["kind"] == "road"]
    lines = [shapely.LineString(p[:, :2]) for _, p in road]
    tree = shapely.STRtree(lines)
    now = {r["source"]: (shapely.LineString(r["xyz"][:, :2]), r["xyz"]) for r in records if r["source"] is not None}
    out = []
    for at, b in enumerate(bridges):
        if b["kind"] not in ("foot", "steps"):
            continue
        p = points_of(b)
        shift = np.full(len(p), np.nan)
        for k, (x, z, height) in enumerate(p):
            here = shapely.Point(x, z)
            best = math.inf
            for j in tree.query(here.buffer(16)).tolist():
                i, was = road[j]
                gap = lines[j].distance(here)
                if gap >= min(best, bridges[i]["width"] / 2 + bridges[i]["margin"] + reach):
                    continue
                on_it = gap < bridges[i]["width"] / 2 + bridges[i]["margin"] + b["width"] / 2
                if abs(np.interp(lines[j].project(here), arc_of(was), was[:, 2]) - height) > (2.5 if on_it else 0.12):
                    continue
                line, xyz = now[i]
                if line.distance(here) > gap + 1:
                    continue
                best = gap
                shift[k] = max(float(np.interp(line.project(here), arc_of(xyz), xyz[:, 2])), float(np.ravel(ground(np.array([x]), np.array([z])))[0])) - height
        held = np.isfinite(shift)
        if held.any():
            held[[0, -1]] = True
            shift = np.nan_to_num(shift)
            s = arc_of(p)
            p[:, 2] += np.interp(s, s[held], shift[held])
        out.append({"head": {k: v for k, v in b.items() if k not in ("pts", "part")}, "xyz": p, "part": np.asarray(b["part"]), "source": None, "rank": 2, "walk": True, "base": at})
    return out


class Surfaces:
    """Calzadas de los tableros y de las calles a nivel, para preguntar qué hay en un punto y a qué altura."""

    def __init__(self, records: list[dict], net: Net, h: Heights, near: float) -> None:
        rows = []
        for r, rec in enumerate(records):
            if rec.get("walk"):
                continue
            p, head = rec["xyz"], rec["head"]
            rows.extend((*p[k], *p[k + 1], head["width"] / 2, head["margin"], r) for k in range(len(p) - 1))
        lift = h.lift
        a, b, _ = net.links
        close = cKDTree(np.concatenate([r["xyz"][:, :2] for r in records])).query(net.xy, distance_upper_bound=near)[0] < near
        flat = (net.piece[a] == net.piece[b]) & ~net.deck[a] & (close[a] | close[b]) & (np.maximum(lift[a], lift[b]) <= h.oc["lift"])
        a, b = a[flat], b[flat]
        ground = np.column_stack([net.xy[a], h.y[a], net.xy[b], h.y[b], net.half[a], np.zeros(len(a)), np.full(len(a), -1)])
        self.rows = np.vstack([np.asarray(rows), ground])
        self.lanes = shapely.STRtree(self.quads(self.rows[:, 6]))
        self.decks = shapely.STRtree(self.quads(self.rows[:, 6] + self.rows[:, 7]))

    def quads(self, half: np.ndarray) -> np.ndarray:
        a, b = self.rows[:, 0:2], self.rows[:, 3:5]
        t = b - a
        t = t / np.maximum(np.hypot(*t.T), 1e-9)[:, None]
        side = np.column_stack([-t[:, 1], t[:, 0]]) * half[:, None]
        lap = t * 0.5
        return shapely.polygons(np.stack([a - side - lap, b - side + lap, b + side + lap, a + side - lap], axis=1))

    def at(self, tree: shapely.STRtree, x: np.ndarray, z: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Por cada punto dentro de una superficie: índice del punto, de su tablero (-1 = calle a nivel) y la altura."""
        i, k = tree.query(shapely.points(x, z), predicate="intersects")
        s = self.rows[k]
        d = s[:, 3:5] - s[:, 0:2]
        t = ((x[i] - s[:, 0]) * d[:, 0] + (z[i] - s[:, 1]) * d[:, 1]) / np.maximum((d**2).sum(axis=1), 1e-9)
        return i, s[:, 8].astype(np.int64), s[:, 2] + (s[:, 5] - s[:, 2]) * np.clip(t, 0, 1)


def gates(records: list[dict], st: np.ndarray, oc: dict) -> np.ndarray:
    """Por dónde se entra a pie a una vereda pegada al puente: cerca de su punta, su eje cruza el borde de la calzada,
    y ahí el borde se abre `gate.width` m. Sin eso la vereda quedaba cerrada por las dos puntas."""
    gc = oc["gate"]
    out = np.zeros(len(st), dtype=np.int64)
    roads = np.asarray([rec["head"]["kind"] == "road" and rec["head"].get("name") not in gc["skip"] for rec in records])
    own = st[:, 5].astype(np.int64)
    sides = [(bit, st[:, :2] + st[:, 3:5] * (side * st[:, 6])[:, None]) for side, bit in ((-1, OPEN_LEFT), (1, OPEN_RIGHT))]
    trees = [(bit, edge, cKDTree(edge)) for bit, edge in sides]
    for rec in records:
        if not rec.get("walk") or rec["head"]["kind"] != "foot":
            continue
        p = rec["xyz"]
        s = arc_of(p)
        for from_end in (False, True):
            at = np.arange(0, min(gc["reach"], s[-1] / 2), 0.25)
            at = s[-1] - at if from_end else at
            way = np.column_stack([np.interp(at, s, p[:, i]) for i in range(3)])
            for bit, edge, tree in trees:
                far, k = tree.query(way[:, :2], distance_upper_bound=gc["near"])
                ok = np.isfinite(far)
                ok[ok] = roads[own[k[ok]]] & (np.abs(st[k[ok], 2] - way[ok, 2]) < oc["openFloor"])
                if ok.any():
                    mid = k[np.where(ok, far, np.inf).argmin()]
                    near = np.abs(np.arange(len(st)) - mid) * oc["openStep"] <= gc["width"] / 2
                    out[near & (own == own[mid])] |= bit | GATE
    return out


def open_edges(records: list[dict], surfaces: Surfaces, ground: Callable, oc: dict) -> None:
    """El dato `open` de cada tramo, mirado cada medio metro: el lado cuyo borde cae sobre otra
    calzada a menos de `openHeight` m de altura, y lo que otro tablero cubre entero. `ground`: alto del piso."""
    rank = np.empty(len(records), dtype=np.int64)
    rank[np.lexsort(([*range(len(records))], [-r["head"]["width"] for r in records], [r["rank"] for r in records]))] = np.arange(len(records))
    stations = []
    toes = []
    for r, rec in enumerate(records):
        p = rec["xyz"]
        s = arc_of(p)
        n = max(1, round(s[-1] / oc["openStep"]))
        at = (np.arange(n) + 0.5) * s[-1] / n
        # A cuánto queda de la punta que muere en la calle (el pie de la rampa), por punta.
        lands = p[[0, -1], 2] - ground(p[[0, -1], 0], p[[0, -1], 1]) <= oc["landTip"]
        toes.append(np.where(lands & (rec["head"]["kind"] == "road"), np.column_stack([at, s[-1] - at]), np.inf))
        k = np.clip(np.searchsorted(s, at) - 1, 0, len(p) - 2)
        q = p[k] + (p[k + 1] - p[k]) * ((at - s[k]) / np.maximum(s[k + 1] - s[k], 1e-9))[:, None]
        t = p[k + 1, :2] - p[k, :2]
        t = t / np.maximum(np.hypot(*t.T), 1e-9)[:, None]
        half = rec["head"]["width"] / 2 + rec["head"]["margin"]
        stations.append(np.column_stack([q, -t[:, 1], t[:, 0], np.full(n, r), np.full(n, half)]))
    count = np.cumsum([0, *map(len, stations)])
    st = np.vstack(stations)
    own = st[:, 5].astype(np.int64)
    half = st[:, 6]

    def hits(offset: np.ndarray, tree: shapely.STRtree, drop: float | np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        i, other, y = surfaces.at(tree, st[:, 0] + st[:, 3] * offset, st[:, 1] + st[:, 4] * offset)
        ok = (other != own[i]) & (np.abs(y - st[i, 2]) < (drop[i] if isinstance(drop, np.ndarray) else drop))
        return i[ok], other[ok]

    bits = np.zeros(len(st), dtype=np.int64)
    # La baranda de un paso peatonal o de un muelle nunca se queda en medio de una calzada.
    drop = np.asarray([oc["walkOpenHeight"] if r.get("walk") else oc["openHeight"] for r in records])[own]
    for side, bit in ((-1, OPEN_LEFT), (1, OPEN_RIGHT)):
        for inset in oc["openBand"]:
            i, _ = hits(side * (half + inset), surfaces.lanes, drop)
            bits[i] |= bit
    # La baranda que queda metida debajo de otro tablero un poco más alto asomaba en esa calzada como un murito.
    for side, bit in ((-1, OPEN_LEFT), (1, OPEN_RIGHT)):
        edge = side * (half - 0.2)
        i, other, y = surfaces.at(surfaces.decks, st[:, 0] + st[:, 3] * edge, st[:, 1] + st[:, 4] * edge)
        up = y - st[i, 2]
        bits[i[(other >= 0) & (other != own[i]) & (up >= oc["openHeight"]) & (up < oc["openFloor"])]] |= bit
    # Dónde hay piso justo afuera del borde, a menos de `openFloor` m de altura: más allá del vacío no se abre.
    floor = np.zeros(len(st), dtype=np.int64)
    for side, bit in ((-1, OPEN_LEFT), (1, OPEN_RIGHT)):
        out = side * (half + oc["openBand"][-1])
        near, _ = hits(out, surfaces.decks, oc["openFloor"])
        floor[near] |= bit
        flat = np.abs(ground(st[:, 0] + st[:, 3] * out, st[:, 1] + st[:, 4] * out) - st[:, 2]) < oc["openFloor"]
        floor[flat] |= bit
    # Al pie de una rampa el suelo va ladeado: la calzada de al lado puede estar a más de `openHeight`, y la punta
    # del muro quedaba metida en su carril.
    toe = np.vstack(toes)
    for side, bit in ((-1, OPEN_LEFT), (1, OPEN_RIGHT)):
        out = side * (half + oc["openBand"][-1])
        over = ground(st[:, 0] + st[:, 3] * out, st[:, 1] + st[:, 4] * out) - st[:, 2]
        flat = (toe.min(axis=1) < oc["toe"]["reach"]) & (over > -oc["openFloor"]) & (over < oc["toe"]["height"])
        for inset in oc["openBand"]:
            i, _ = hits(side * (half + inset), surfaces.lanes, oc["toe"]["height"])
            i = i[flat[i]]
            bits[i] |= bit
            floor[i] |= bit
    whole: set | None = None
    touched = np.zeros(len(st), dtype=bool)
    for share in (-1, -0.5, 0, 0.5, 1):
        i, other = hits(half * share * 0.98, surfaces.decks, oc["openHeight"])
        above = other >= 0
        above[above] = rank[other[above]] < rank[own[i[above]]]
        touched[i[above]] = True
        found = set(zip(i[above].tolist(), other[above].tolist(), strict=True))
        whole = found if whole is None else whole & found
    if whole:
        bits[[i for i, _ in whole]] = COVERED | OPEN_LEFT | OPEN_RIGHT

    gate = gates(records, st, oc)
    for r, rec in enumerate(records):
        mine = bits[count[r] : count[r + 1]].copy()
        beside = floor[count[r] : count[r + 1]]
        n = len(mine)
        # La abertura pasa un poco de la otra calzada: la punta del borde también choca.
        for bit in (OPEN_LEFT, OPEN_RIGHT):
            mine |= np.where(widen((mine & bit) > 0, oc["openSpare"]) & ((beside & bit) > 0), bit, 0)
        # Un pedazo de borde muy corto entre dos aberturas no se deja; tampoco entre una abertura y el pie de la rampa.
        near_toe = toe[count[r] : count[r + 1]]
        for bit in (OPEN_LEFT, OPEN_RIGHT):
            for a, b in runs_of((mine & bit) == 0):
                long = (b - a) * oc["openStep"]
                last = (a == 0 and b < n and np.isfinite(near_toe[0, 0])) or (a > 0 and b == n and np.isfinite(near_toe[0, 1]))
                if ((a > 0 and b < n and long < oc["minEdge"]) or (last and long < oc["toe"]["edge"])) and ((beside[a:b] & bit) > 0).all():
                    mine[a:b] |= bit
        # Por una abertura muy corta no pasa nada y se caía al vacío.
        if rec["head"]["kind"] == "road":
            for bit in (OPEN_LEFT, OPEN_RIGHT):
                for a, b in runs_of(((mine & bit) > 0) & ((mine & COVERED) == 0)):
                    if a > 0 and b < n and (b - a) * oc["openStep"] < oc["minEdge"] and not (mine[[a - 1, b]] & bit).any():
                        mine[a:b] &= ~bit
        for bit in (OPEN_LEFT, OPEN_RIGHT):
            mine |= np.where((gate[count[r] : count[r + 1]] & beside & bit) > 0, bit | GATE, 0)
        p, part = rec["xyz"], rec["part"]
        s = arc_of(p)
        # Donde pasa junto a otro tablero de más rango va apenas más bajo: dos caras a ras titilan.
        if touched[count[r] : count[r + 1]].any():
            at = np.clip((s / s[-1] * n).astype(np.int64), 0, n - 1)
            near = touched[count[r] : count[r + 1]][at] | touched[count[r] : count[r + 1]][np.maximum(at - 1, 0)]
            p = p.copy()
            p[near, 2] -= oc["tuck"]
        cuts = np.flatnonzero(np.diff(mine)) + 1
        cuts = np.asarray([c for c in cuts * s[-1] / n if np.abs(s - c).min() > 0.2])
        s2 = np.sort(np.concatenate([s, cuts]))
        seg = np.clip(np.searchsorted(s, (s2[:-1] + s2[1:]) / 2) - 1, 0, len(s) - 2)
        fresh = ~np.isin(s2, s)
        part2 = np.empty(len(s2), dtype=np.int64)
        part2[~fresh] = part[np.searchsorted(s, s2[~fresh])]
        for j in np.flatnonzero(fresh):
            a, b = part[seg[j]], part[seg[j] + 1]
            part2[j] = a if a == b else STAIRS if STAIRS in (a, b) else RAMP
        open_ = np.zeros(len(s2), dtype=np.int64)
        for j in range(len(s2) - 1):
            a, b = (int(np.floor(s2[j] / s[-1] * n + 0.45)), int(np.ceil(s2[j + 1] / s[-1] * n - 0.45)))
            v = mine[max(a, 0) : max(b, a + 1)]
            if len(v):
                open_[j] = (np.bitwise_or.reduce(v) & (OPEN_LEFT | OPEN_RIGHT | GATE)) | (COVERED if (v & COVERED).all() else 0)
        rec["xyz"] = np.column_stack([np.interp(s2, s, p[:, j]) for j in range(3)])
        rec["part"], rec["open"] = part2, open_


def street_moves(net: Net, h: Heights, records: list[dict], streets: Streets, sc: dict, margin: float, split: dict[int, set], turn: int, free: Callable) -> dict[int, np.ndarray]:
    """Calles a nivel que corren pegadas a una rampa y se le meten debajo: cuánto se corre de lado
    cada muestra. `free(x, z)` dice dónde no hay edificios. Devuelve, por tramo, sus muestras corridas."""
    # La última vuelta corre más, pero solo la calle que todavía tiene un carril contra el muro.
    widest = float(sc["max"][turn])
    hug = float(sc["lane"]) if turn and turn == len(sc["max"]) - 1 else 0.0
    lift = h.lift
    rows, owner = [], []
    for r, rec in enumerate(records):
        p = rec["xyz"]
        s = arc_of(p)
        at = np.arange(0, s[-1], 1.0)
        if len(at) < 2:
            continue
        q = np.column_stack([np.interp(at, s, p[:, j]) for j in range(3)])
        k = np.clip(np.searchsorted(s, at, side="right") - 1, 0, len(p) - 2)
        solid = (rec["part"][k] == RAMP) | (rec["part"][k + 1] == RAMP)
        rows.append(np.column_stack([q, tangents(q[:, :2]), solid]))
        owner.append(np.full(len(at), r))
    axis, owner = np.vstack(rows), np.concatenate(owner)
    half = np.asarray([rec["head"]["width"] / 2 for rec in records]) + margin
    tree = cKDTree(axis[:, :2])
    cos_max = math.cos(math.radians(sc["maxAngleDeg"]))
    want: dict[int, np.ndarray] = {}

    def loose(q: int) -> bool:
        """Un nodo solo de calles a nivel: se puede correr."""
        if any(net.node_ids[n] in split for n in net.at_node.get(q, ())):
            return False
        return all(net.pieces[net.piece[k]].kind == "street" and lift[k] <= h.oc["lift"] for n in net.at_node.get(q, ()) for k in net.nodes[n])

    for p in net.pieces:
        if p.kind != "street" or p.count < 2:
            continue
        k = np.arange(p.first, p.first + p.count)
        need = np.zeros(p.count)
        for j, near in enumerate(tree.query_ball_point(net.xy[k], float(half.max()) + net.half[k[0]] + sc["gap"])):
            q = int(k[j])
            if not near or lift[q] > h.oc["lift"]:
                continue
            near = np.asarray(near)
            d = net.xy[q] - axis[near, :2]
            gap = np.hypot(*d.T)
            up = axis[near, 2] - h.y[q]
            limit = half[owner[near]] + net.half[q]
            bad = (gap < limit + sc["gap"]) & (up > 0.3) & ((axis[near, 5] > 0) | (up < sc["under"])) & (np.abs(axis[near, 3:5] @ net.tangent[q]) > cos_max)
            if not bad.any() or not (gap[bad] < limit[bad] - hug).any():
                continue
            # Hacia afuera del tablero más cercano, por la izquierda o la derecha de la calle.
            w = near[bad][np.argmin(gap[bad])]
            d = net.xy[q] - axis[w, :2]
            right = np.array([-net.tangent[q][1], net.tangent[q][0]])
            side = 1.0 if float(d @ right) >= 0 else -1.0
            need[j] = side * (half[owner[w]] + net.half[q] + sc["gap"] - abs(float(d @ right)))
        if np.abs(need).max() < 0.05:
            continue
        side = 1.0 if need[np.argmax(np.abs(need))] > 0 else -1.0
        move = np.maximum(need * side, 0)
        # Lo que no cabe del todo no se corre a medias.
        move[move > widest] = 0
        # Se aparta de a poco; en los extremos (nodos) queda donde estaba.
        rise = np.diff(p.s) / sc["taper"]
        for i in range(1, p.count):
            move[i] = max(move[i], move[i - 1] - rise[i - 1])
        for i in range(p.count - 2, -1, -1):
            move[i] = max(move[i], move[i + 1] - rise[i])
        cap = np.full(p.count, np.inf)
        for tip, away in ((0, p.s), (-1, p.s[-1] - p.s)):
            if move[tip] < 0.05 or not loose(int(k[tip])):
                cap = np.minimum(cap, away / sc["taperEnd"])
        move = np.minimum(np.minimum(move, cap), widest)
        right = np.column_stack([-net.tangent[k][:, 1], net.tangent[k][:, 0]]) * side
        for _ in range(12):
            edge = net.xy[k] + right * (move + net.half[k])[:, None]
            hit = ~free(edge[:, 0], edge[:, 1]) & (move > 0)
            if not hit.any():
                break
            move = np.where(widen(hit, 3), np.maximum(move - 0.4, 0), move)
            # Lo que cede ante un edificio también cede de a poco: el eje no queda en zigzag.
            for i in range(1, p.count):
                move[i] = min(move[i], move[i - 1] + 3 * rise[i - 1])
            for i in range(p.count - 2, -1, -1):
                move[i] = min(move[i], move[i + 1] + 3 * rise[i])
        if move.max() > 0.2:
            want[p.ref] = np.column_stack([net.xy[k], right * move[:, None]])
    # Las otras calles de un nodo que se corrió llegan a donde quedó.
    pull: dict[int, np.ndarray] = {}
    pieces = {p.ref: p for p in net.pieces if p.kind == "street"}
    for ref, rows in want.items():
        p = pieces[ref]
        for tip, q in ((0, p.first), (-1, p.first + p.count - 1)):
            for n in net.at_node.get(q, ()):
                if np.hypot(*rows[tip, 2:]) > np.hypot(*pull.get(n, np.zeros(2))):
                    pull[n] = rows[tip, 2:].copy()
    for n, vector in pull.items():
        for q in net.nodes[n]:
            p = net.pieces[net.piece[q]]
            k = np.arange(p.first, p.first + p.count)
            rows = want.setdefault(p.ref, np.column_stack([net.xy[k], np.zeros((p.count, 2))]))
            tip = q - p.first
            away = np.abs(p.s - p.s[tip])
            fade = np.clip(1 - away / max(float(np.hypot(*vector)) * sc["taper"], 1e-6), 0, 1)
            rows[:, 2:] += (vector - rows[tip, 2:]) * fade[:, None]
    return want


def cut_streets(net: Net, h: Heights, records: list[dict], split: dict[int, set], clear: float) -> dict[int, tuple[float, float]]:
    """Calles que ya no tocan la rampa que les pasa por encima: empiezan donde salen de debajo de lo
    macizo. Por tramo, qué parte de su largo queda (en m, desde y hasta)."""
    solid = []
    for rec in records:
        p, part = rec["xyz"], rec["part"]
        half = rec["head"]["width"] / 2 + rec["head"]["margin"]
        solid.extend(
            (shapely.LineString(p[k : k + 2, :2]).buffer(half, cap_style="flat"), float(max(p[k, 2], p[k + 1, 2])), bool(max(part[k], part[k + 1]) == RAMP))
            for k in range(len(p) - 1)
        )
    tree = shapely.STRtree([s[0] for s in solid])
    out: dict[int, tuple[float, float]] = {}
    for n, name in enumerate(net.node_ids):
        if name not in split:
            continue
        for q in net.nodes[n]:
            p = net.pieces[net.piece[q]]
            order = range(p.first, p.first + p.count) if q == p.first else range(p.first + p.count - 1, p.first - 1, -1)
            blocked = False
            for k in order:
                around = tree.query(shapely.Point(net.xy[k]), predicate="dwithin", distance=float(net.half[k]))
                if any(solid[j][1] - h.y[k] > 0.3 and (solid[j][2] or solid[j][1] - h.y[k] < clear) for j in around):
                    blocked = True
                elif blocked:
                    # Una muestra más: la punta no queda pegada al muro.
                    blocked = False
                else:
                    break
            at = float(p.s[k - p.first])
            a, b = out.get(p.ref, (0.0, float(p.s[-1])))
            out[p.ref] = (max(a, at), b) if q == p.first else (a, min(b, at))
    return out


def close_low(net: Net, h: Heights, records: list[dict], cuts: dict[int, tuple[float, float]], low: float) -> dict[int, tuple[float, float]]:
    """Calles que corren a lo largo de un tablero con menos de `low` m libres y no cupieron al lado:
    se cierran hasta la punta más cercana. Devuelve `cuts` con lo que queda de cada una."""
    quads, rows = [], []
    for rec in records:
        p, part = rec["xyz"], rec["part"]
        half = rec["head"]["width"] / 2 + rec["head"]["margin"]
        t = np.diff(p[:, :2], axis=0)
        t = t / np.maximum(np.hypot(*t.T), 1e-9)[:, None]
        for k in range(len(p) - 1):
            quads.append(shapely.LineString(p[k : k + 2, :2]).buffer(half, cap_style="flat"))
            drop = 0.0 if RAMP in (part[k], part[k + 1]) else rec["head"]["deck"]
            rows.append((*p[k], *p[k + 1], drop, *t[k]))
    tree, rows = shapely.STRtree(quads), np.asarray(rows)
    cos_max = math.cos(math.radians(h.oc["shift"]["maxAngleDeg"]))
    out = dict(cuts)
    for p in net.pieces:
        if p.kind != "street" or p.count < 2:
            continue
        k = np.arange(p.first, p.first + p.count)
        if h.lift[k].max() > h.oc["lift"]:
            continue
        lane = shapely.buffer(shapely.points(net.xy[k]), max(float(net.half[k[0]]) / 2, 0.5))
        i, j = tree.query(lane, predicate="intersects")
        r = rows[j]
        d = r[:, 3:5] - r[:, 0:2]
        at = np.clip(((net.xy[k[i]] - r[:, 0:2]) * d).sum(axis=1) / np.maximum((d**2).sum(axis=1), 1e-9), 0, 1)
        top = r[:, 2] + (r[:, 5] - r[:, 2]) * at - h.y[k[i]]
        bad = (top > h.oc["openHeight"]) & (top - r[:, 6] < low) & (np.abs((net.tangent[k[i]] * r[:, 7:9]).sum(axis=1)) > cos_max)
        if not bad.any():
            continue
        # Lo que sigue tocando el macizo tampoco se deja, aunque la calle ya se abra.
        ramps = np.flatnonzero((rows[:, 6] == 0) & (np.maximum(rows[:, 2], rows[:, 5]) > h.y[k].min() + h.oc["openHeight"]))
        i2, j2 = tree.query(shapely.points(net.xy[k]), predicate="dwithin", distance=float(net.half[k[0]]))
        i2 = i2[np.isin(j2, ramps)]
        solid = set(i2.tolist())
        s = p.s[i[bad]]
        a, b = out.get(p.ref, (0.0, float(p.s[-1])))
        s = s[(s >= a) & (s <= b)]
        # Un roce de un par de metros junto a un nodo no cierra la calle.
        if not len(s) or np.ptp(s) < 3:
            continue
        first, last = int(np.searchsorted(p.s, s.min())), int(np.searchsorted(p.s, s.max()))
        spare = h.oc["shift"]["cutSpare"]
        while last + 1 in solid and p.s[last + 1] - s.max() < spare:
            last += 1
        while first - 1 in solid and s.min() - p.s[first - 1] < spare:
            first -= 1
        low_end, high_end = float(p.s[first]), float(p.s[last])
        out[p.ref] = (min(high_end + 1, b), b) if high_end - a < b - low_end else (a, max(low_end - 1, a))
    return out


@dataclass
class Join:
    """Una calle cortada que en vez de morir en el muro sale a la vía de al lado: se queda hasta `keep` m y
    sigue derecho hasta `at`, un punto de `into`."""

    edge: int
    keep: float
    into: int
    at: np.ndarray


def stranded(streets: Streets, split: dict[int, set], cuts: dict[int, tuple[float, float]], joins: list[Join]) -> np.ndarray:
    """Tramos de los que un carro ya no puede llegar al resto de la ciudad."""
    ends, count = streets.ends(split)
    lanes = streets.lanes.copy()
    for e, (a, b) in cuts.items():
        if b <= a:
            lanes[:, e] = 0
        for tip, cut in enumerate((a > 0, b < arc_of(streets.points[e])[-1] - 1)):
            if cut:
                ends[tip, e] = count
                count += 1
    for j in joins:
        ends[1, j.edge] = ends[1, j.into]
    (a, b), go, back = ends, lanes[0] > 0, lanes[1] > 0
    graph = csr_matrix((np.ones(int(go.sum() + back.sum())), (np.r_[a[go], b[back]], np.r_[b[go], a[back]])), shape=(count, count))
    _, label = connected_components(graph, directed=True, connection="strong")
    city = int(np.flatnonzero(label == np.bincount(label).argmax())[0])
    out = np.zeros(count, dtype=bool)
    out[breadth_first_order(graph.T.tocsr(), city, return_predecessors=False)] = True
    return (go | back) & ~(go & out[b]) & ~(back & out[a])


def save_exits(net: Net, h: Heights, streets: Streets, split: dict[int, set], cuts: dict[int, tuple[float, float]], records: list[dict], free: Callable, log: Callable) -> tuple[dict[int, tuple[float, float]], list[Join]]:
    """Que ningún corte deje a nadie sin salida: la calle cortada sale a la vía vecina (`Join`) o, si es
    solo ella la que muere en el muro, se queda sin tráfico. Avisa de lo que no tiene arreglo."""
    was = stranded(streets, {}, {}, [])
    cuts, joins = dict(cuts), []

    def left(cuts: dict[int, tuple[float, float]]) -> np.ndarray:
        return stranded(streets, split, cuts, joins) & ~was

    walls = shapely.STRtree([shapely.LineString(r["xyz"][:, :2]).buffer(r["head"]["width"] / 2 + r["head"]["margin"], cap_style="flat") for r in records])
    pieces = {p.ref: p for p in net.pieces if p.kind == "street"}
    for e in sorted(cuts):
        now = left(cuts)
        if not now[e]:
            continue
        join = best_join(e, cuts[e], pieces, net, h.lift, streets, cuts, walls, free, h.oc)
        shut = {**cuts, e: (0.0, 0.0)}
        if join is not None:
            joins.append(join)
            cuts[e] = (0.0, join.keep)
            log(f"  La calle {e} sale a la vía de al lado en {np.round(join.at).tolist()}")
        elif not (left(shut) & ~now).any():
            cuts[e] = shut[e]
    lost = np.flatnonzero(left(cuts))
    log(f"  {len(lost)} tramos se quedan sin salida" + (f": {lost[:12].tolist()}" if len(lost) else ""))
    return cuts, joins


def best_join(e: int, kept: tuple[float, float], pieces: dict[int, Piece], net: Net, lift: np.ndarray, streets: Streets, cuts: dict, walls: shapely.STRtree, free: Callable, oc: dict) -> Join | None:
    """La salida más corta de `e` (de un solo sentido, cortada al final) hacia una vía que sigue en el suelo y va para el mismo lado."""
    p = pieces.get(e)
    if p is None or kept[0] > 0 or streets.lanes[1, e] or not streets.lanes[0, e]:
        return None
    jc = oc["join"]
    cos_max = math.cos(math.radians(jc["maxAngleDeg"]))
    best: Join | None = None
    short = float(jc["reach"])
    here = [k for k in range(p.first, p.first + p.count) if kept[1] - jc["back"] <= p.s[k - p.first] <= kept[1] and p.s[k - p.first] > 5]
    for f, q in pieces.items():
        if f == e or f in cuts or not streets.lanes[0, f] or streets.lanes[1, f]:
            continue
        k = np.arange(q.first + 1, q.first + q.count - 1)
        k = k[lift[k] <= oc["lift"]]
        if not len(k) or shapely.distance(net.lines[net.piece[p.first]], net.lines[net.piece[q.first]]) > short:
            continue
        for i in here:
            v = net.xy[k] - net.xy[i]
            far = np.hypot(*v.T)
            v = v / np.maximum(far, 1e-9)[:, None]
            ok = (far > jc["min"]) & (far < short) & (v @ net.tangent[i] > cos_max) & ((v * net.tangent[k]).sum(axis=1) > cos_max)
            for j in k[ok][np.argsort(far[ok])][:3]:
                line = shapely.LineString([net.xy[i], net.xy[j]])
                edge = shapely.get_coordinates(shapely.segmentize(line.buffer(float(net.half[i])), 1.0))
                if len(walls.query(shapely.LineString(shapely.get_coordinates(line)).buffer(float(net.half[i]) / 2), predicate="intersects")) or not free(*edge.T).all():
                    continue
                best = Join(e, float(p.s[i - p.first]), f, net.xy[j].copy())
                short = float(math.dist(net.xy[i], net.xy[j]))
                break
    return best


def widen(mask: np.ndarray, times: int) -> np.ndarray:
    for _ in range(times):
        mask = mask | np.concatenate([mask[1:], [False]]) | np.concatenate([[False], mask[:-1]])
    return mask


def apply_moves(line: np.ndarray, moves: list[Move], index: shapely.STRtree, step: float, extra: np.ndarray | None = None) -> tuple[np.ndarray, np.ndarray | None] | None:
    """Corre una polilínea que va por el mismo eje que alguno de `moves` (con puntos nuevos donde se
    curva). `extra`: un valor por punto (el arco) que se interpola. None si no la toca ninguno."""
    near = [moves[k] for k in index.query(shapely.LineString(line).buffer(1.5), predicate="intersects").tolist()]
    if not near:
        return None
    s = arc_of(line)
    if s[-1] < 0.05:
        return None
    at = np.unique(np.round(np.concatenate([s, np.linspace(0, s[-1], max(1, math.ceil(s[-1] / step)) + 1)]), 3))
    q = np.column_stack([np.interp(at, s, line[:, 0]), np.interp(at, s, line[:, 1])])
    moved = np.zeros(len(q), dtype=bool)
    for turn in sorted({m.turn for m in near}):
        heading = tangents(q)
        here = shapely.points(q)
        gap = np.full(len(q), 0.8)
        shift = np.zeros_like(q)
        for m in near:
            if m.turn != turn:
                continue
            axis = shapely.LineString(m.axis)
            ma = arc_of(m.axis)
            pr = shapely.line_locate_point(axis, here)
            t = tangents(m.axis)
            aligned = np.abs(sum(np.interp(pr, ma, t[:, j]) * heading[:, j] for j in (0, 1))) > 0.9
            off = np.where(aligned | (pr < 0.5) | (pr > ma[-1] - 0.5), shapely.distance(axis, here), np.inf)
            closer = off < gap - 1e-6
            gap[closer] = off[closer]
            shift[closer] = np.column_stack([np.interp(pr[closer], ma, m.shift[:, j]) for j in (0, 1)])
        moved |= np.hypot(*shift.T) > 0.01
        q = q + shift
    if not moved.any():
        return None
    keep = moved | np.isin(at, np.round(s, 3))
    keep[[0, -1]] = True
    return q[keep], (None if extra is None else np.interp(at[keep], s, extra))


def climb_stairs(records: list[dict], sc: dict) -> int:
    """El paso peatonal que en su primera cuadra sube de golpe desde donde llega una escalera (en OSM, `steps`, que
    quedaba echada en el suelo): la escalera sube hasta el paso y él va parejo hasta su punta."""
    stairs = [r for r in records if r.get("walk") and r["head"]["kind"] == "steps"]
    count = 0
    for rec in records:
        if not rec.get("walk") or rec["head"]["kind"] != "foot" or len(rec["xyz"]) < 3:
            continue
        for tip, way in ((0, 1), (-1, -1)):
            p = rec["xyz"][::way]
            s = arc_of(p)
            rise = np.diff(p[:, 2]) / np.maximum(np.diff(s), 1e-9)
            if rise[0] <= sc["grade"]:
                continue
            k = int(np.argmax(np.append(rise, 0) <= sc["grade"]))
            top = float(p[k, 2])
            for stair in stairs:
                q = stair["xyz"]
                end = min((0, -1), key=lambda e: math.dist(q[e, :2], p[0, :2]))
                long = arc_of(q)[-1]
                if math.dist(q[end, :2], p[0, :2]) > 1 or abs(q[end, 2] - p[0, 2]) > 1 or (top - q[-1 - end, 2]) > sc["grade"] * long:
                    continue
                at = arc_of(q) if end else long - arc_of(q)
                foot = float(q[-1 - end, 2])
                q[:, 2] = foot + (top - foot) * at / long
                stair["part"] = np.full(len(q), STAIRS)
                p[: k + 1, 2] = top
                rec.setdefault("landed", set()).add(tip)
                count += 1
                break
    return count


def follow_stairs(records: list[dict], stairs: list[np.ndarray], streets: Streets, sc: dict) -> int:
    """El paso peatonal al que en OSM le llega una escalera (`stairs`, ejes en planta) baja por ella: se le quita la
    bajada recta que le puso el paso `bridges`, que caía en la calle, y queda anotado el camino de la suya. La pone
    `lay_stairs`, cuando el paso ya está a su altura. No se sigue la que terminaría a más de `inside` m dentro de una
    calzada y no alcanza a bajar antes de entrar en ella, si la recta pisa menos."""
    ground = [e for e in range(len(streets.points)) if not streets.bridge[e]]
    lines = shapely.linestrings(np.concatenate([streets.points[e] for e in ground]), indices=np.repeat(np.arange(len(ground)), [len(streets.points[e]) for e in ground]))
    roads, half = shapely.STRtree(lines), streets.half[ground]

    def inside(xz: np.ndarray) -> float:
        foot = shapely.Point(xz)
        return max((half[k] - lines[k].distance(foot) for k in roads.query(foot, predicate="dwithin", distance=float(half.max()))), default=-math.inf)

    def stops(path: np.ndarray, before: np.ndarray, reach: float, rise: float) -> bool:
        """¿Alcanza a bajar antes de la calzada donde termina? Es lo que `lay_stairs` le va a recortar."""
        s = arc_of(path)
        at = np.arange(0, s[-1], 0.5)
        free = [a for a, *xz in zip(at, np.interp(at, s, path[:, 0]), np.interp(at, s, path[:, 1]), strict=True) if inside(np.array(xz)) <= -reach]
        run = float(sloped(np.array(free[-1:] or [0.0]), landings(path, before, reach, sc))[0])
        return run > 1 and rise / run < sc["steepest"]

    tips = np.array([(*line[end], k, end) for k, line in enumerate(stairs) for end in (0, -1)]).reshape(-1, 4)
    tree = cKDTree(tips[:, :2]) if len(tips) else None
    count = 0
    for rec in records:
        if tree is None or not rec.get("walk") or rec["head"]["kind"] != "foot":
            continue
        for tip, way in ((0, 1), (-1, -1)):
            level = np.flatnonzero(rec["part"][::way] != STAIRS)
            if not 0 < (cut := int(level[0]) if len(level) else 0) < len(rec["part"]) - 1:
                continue
            here, path, used = rec["xyz"][::way][cut, :2], [], set()
            for _ in range(8):
                near = [tips[t] for t in tree.query_ball_point(here, sc["near"]) if int(tips[t, 2]) not in used]
                # Más allá de la primera solo sigue si no hay de dónde escoger.
                if not near or (path and len(near) > 1):
                    break
                _, _, k, end = max(near, key=lambda t: arc_of(stairs[int(t[2])])[-1])
                used |= {int(t[2]) for t in near}
                path.append(stairs[int(k)][:: 1 if end == 0 else -1])
                here = path[-1][-1]
            if not path:
                continue
            p = rec["xyz"][::way]
            way_down = np.vstack([p[cut, :2], np.vstack(path)[1:]])
            reach = rec["head"]["width"] / 2 + rec["head"]["margin"]
            if (now := inside(here)) > sc["inside"] and now > inside(p[0, :2]) and not stops(way_down, p[cut, :2] - p[cut + 1, :2], reach, float(p[cut, 2] - p[0, 2])):
                continue
            keep = slice(cut, None) if tip == 0 else slice(None, len(rec["part"]) - cut)
            rec["xyz"], rec["part"] = rec["xyz"][keep], rec["part"][keep]
            rec.setdefault("stairs", {})[tip] = way_down
            rec.setdefault("landed", set()).add(tip)
            count += 1
    return count


def landings(path: np.ndarray, before: np.ndarray, half: float, sc: dict) -> np.ndarray:
    """Los descansos de una bajada: donde dobla (`before`: por dónde se llega a ella) va a nivel hasta salir de lo ancho
    del tramo de antes; si no, de un tramo al otro habría que saltar. Devuelve desde y hasta dónde, a lo largo."""
    line = shapely.LineString(path).simplify(sc["landing"]["line"])
    q = np.asarray(line.coords)
    ways = np.vstack([before, np.diff(q, axis=0)])
    ways /= np.maximum(np.hypot(*ways.T), 1e-9)[:, None]
    turn = np.arccos(np.clip((ways[1:] * ways[:-1]).sum(axis=1), -1, 1))
    out = []
    for at, angle in zip(arc_of(q)[:-1], turn, strict=True):
        if angle > np.radians(sc["landing"]["turnDeg"]):
            long = min(half / max(np.sin(max(angle, np.pi / 2)), 1e-9), sc["landing"]["max"])
            out.append((max(at - long, 0) if at else 0, at + long))
    return np.array(out).reshape(-1, 2)


def sloped(at: np.ndarray, flats: np.ndarray) -> np.ndarray:
    """Lo que de `at` (distancia desde arriba) va en bajada, sin contar los descansos `flats`."""
    out = at.astype(float)
    end = 0.0
    for a, b in flats:
        a = max(a, end)
        if b > a:
            out -= np.clip(at - a, 0, b - a)
            end = b
    return out


def lay_stairs(records: list[dict], net: Net, h: Heights, ground: Callable, sc: dict, wc: dict) -> None:
    """Las escaleras de `follow_stairs`: del alto del paso al suelo, parejo por todo su camino. Donde el camino es corto
    para bajar con la pendiente de una escalera sigue derecho; donde es largo es una rampa, sin peldaños. Si corre
    encima de una calzada (las de OSM van a veces unos metros corridas), el paso se alarga y ella baja al lado, entera;
    si solo pisa la calzada con el pie, termina antes."""
    flat = np.flatnonzero(~net.deck)
    tree = cKDTree(net.xy[flat])
    for rec in records:
        half = rec["head"]["width"] / 2 + rec["head"]["margin"]
        for tip, path in rec.get("stairs", {}).items():
            end = rec["xyz"][tip]
            top = float(end[2])
            foot = float(ground(path[-1:, 0], path[-1:, 1])[0])
            flats = landings(path, path[0] - rec["xyz"][1 if tip == 0 else -2, :2], half, sc)
            # Con descansos los tramos van más parados: el pie no se aleja de donde está.
            grade = sc["steepest"] if len(flats) else sc["grade"]
            if (short := (top - foot) / grade - float(sloped(arc_of(path)[-1:], flats)[0])) > 0:
                path = np.vstack([path, path[-1] + unit(path[-1] - path[-2]) * short])
                foot = float(ground(path[-1:, 0], path[-1:, 1])[0])

            def walk(path: np.ndarray, every: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
                s = arc_of(path)
                at = np.unique(np.concatenate([s, np.arange(0, s[-1], every), flats[flats < s[-1]]]))
                xy = np.column_stack([np.interp(at, s, path[:, j]) for j in (0, 1)])
                down = sloped(at, flats)
                return at, xy, np.maximum(top + (foot - top) * down / max(down[-1], 1e-9), ground(xy[:, 0], xy[:, 1]))

            at, xy, y = walk(path, 1.0)
            along = tangents(xy)
            push, best = np.zeros(2), 0.0
            busy = np.zeros(len(at), dtype=bool)
            for i, near in enumerate(tree.query_ball_point(xy, half + 12)):
                q = flat[near]
                gap = np.hypot(*(net.xy[q] - xy[i]).T)
                here = (y[i] - h.y[q] < wc["clearance"]) & (y[i] - h.y[q] > -1)
                busy[i] = (here & (gap < net.half[q] + half)).any()
                need = np.where(here & (np.abs(net.tangent[q] @ along[i]) > 0.8), net.half[q] + half + wc["gap"] - gap, 0)
                if len(q) and need.max() > best:
                    k = int(need.argmax())
                    side = xy[i] - net.xy[q[k]]
                    best, push = float(need[k]), unit(side - net.tangent[q[k]] * (side @ net.tangent[q[k]])) * need[k]
            if 0.05 < best <= wc["max"]:
                path = path + push
                out = np.array([[*path[0], top]])
                rec["xyz"] = np.vstack([out, rec["xyz"]] if tip == 0 else [rec["xyz"], out])
                rec["part"] = np.concatenate([[SPAN], rec["part"]] if tip == 0 else [rec["part"], [SPAN]])
            elif busy[-1] and not busy.all():
                clear = float(at[np.flatnonzero(~busy)[-1]])
                run = float(sloped(np.array([clear]), flats)[0])
                if run > 1 and (top - foot) / run < sc["steepest"]:
                    s = arc_of(path)
                    path = np.vstack([path[s < clear - 0.1], [np.interp(clear, s, path[:, j]) for j in (0, 1)]])
                    foot = float(ground(path[-1:, 0], path[-1:, 1])[0])
            at, xy, y = walk(path, 2.0)
            down = sloped(at, flats)
            falls = np.diff(down) > 0.01
            stepped = (top - foot) / max(down[-1], 1e-9) > sc["ramp"]
            part = np.where(falls & np.append(falls[1:], True) & stepped, STAIRS, SPAN)
            steps = np.column_stack([xy, y])[1:]
            rec["xyz"] = np.vstack([steps[::-1], rec["xyz"]] if tip == 0 else [rec["xyz"], steps])
            rec["part"] = np.concatenate([part, rec["part"]] if tip == 0 else [rec["part"], part])


def land_tails(records: list[dict], net: Net, h: Heights, ground: Callable, wet: Callable, sc: dict) -> int:
    """La punta que ya pasó la última calle y todavía sigue (las rampas en U de un paso peatonal) baja por ahí hasta el
    suelo, en vez de seguir a nivel y terminar en la bajada recta que le puso el paso `bridges`."""
    flat = np.flatnonzero(~net.deck)
    tree = cKDTree(net.xy[flat])
    walks = [r for r in records if r.get("walk") and r["head"]["kind"] == "foot"]
    ends = [(r, other["xyz"][tip, :2]) for r, other in enumerate(walks) for tip in (0, -1)]
    count = 0
    for r, rec in enumerate(walks):
        half = rec["head"]["width"] / 2 + rec["head"]["margin"]
        for tip, way in ((0, 1), (-1, -1)):
            p, part = rec["xyz"][::way], rec["part"][::way]
            level = np.flatnonzero(part != STAIRS)
            if tip in rec.get("landed", ()) or not 0 < (cut := int(level[0]) if len(level) else 0) < len(p) - 2:
                continue
            s = arc_of(p)
            at = np.arange(s[cut], s[-1], 1.0)
            line = np.column_stack([np.interp(at, s, p[:, j]) for j in range(3)])
            busy = np.zeros(len(at), dtype=bool)
            for i, near in enumerate(tree.query_ball_point(line[:, :2], half + 12)):
                q = flat[near]
                busy[i] = ((np.hypot(*(net.xy[q] - line[i, :2]).T) < net.half[q] + half) & (h.y[q] < line[i, 2] - 0.5)).any()
            for o, end in ends:
                if o != r:
                    busy |= np.hypot(*(line[:, :2] - end).T) < half + 1
            if not busy.any():
                continue
            long = float(at[np.argmax(busy)] - s[cut] - sc["spare"])
            foot = float(ground(p[cut : cut + 1, 0], p[cut : cut + 1, 1])[0])
            top = float(np.interp(s[cut] + long, s, p[:, 2]))
            if long <= 0 or (top - foot) / sc["grade"] > long or wet(line[at < s[cut] + long, :2]).any():
                continue
            keep = np.unique(np.concatenate([s[cut:], [s[cut] + long]]))
            q = np.column_stack([np.interp(keep, s, p[:, j]) for j in range(3)])
            down = keep < s[cut] + long
            q[down, 2] = np.maximum(foot + (top - foot) * (keep[down] - s[cut]) / long, ground(q[down, 0], q[down, 1]))
            kind = np.where(down, STAIRS if (top - foot) / long > sc["ramp"] else SPAN, part[np.clip(np.searchsorted(s, keep), 0, len(part) - 1)])
            rec["xyz"], rec["part"] = q[::way], kind[::way]
            rec.setdefault("landed", set()).add(tip)
            count += 1
    return count


def rest_stairs(records: list[dict], sc: dict) -> int:
    """La escalera (`steps`) que sale del costado de un paso peatonal empieza con un descanso: va a nivel hasta dejar
    atrás lo ancho del paso; si no, al salir de él habría que saltar. Lo mismo en las vueltas de las rampas que
    quedaron por su propio camino."""
    walks = [r for r in records if r.get("walk")]
    lines = [shapely.LineString(r["xyz"][:, :2]) for r in walks]
    count = 0
    for r, rec in enumerate(walks):
        half = rec["head"]["width"] / 2 + rec["head"]["margin"]
        if rec["head"]["kind"] == "steps":
            way = 1 if rec["xyz"][0, 2] >= rec["xyz"][-1, 2] else -1
            p, part = rec["xyz"][::way], rec["part"][::way]
            s = arc_of(p)
            over = [o for o, line in enumerate(lines) if o != r and walks[o]["head"]["kind"] == "foot" and line.distance(shapely.Point(p[0, :2])) < 0.5]
            if not over or s[-1] < 1:
                continue
            wide = max(walks[o]["head"]["width"] / 2 + walks[o]["head"]["margin"] for o in over)
            at = np.arange(0, min(s[-1], sc["landing"]["max"]), 0.1)
            xy = shapely.points(np.column_stack([np.interp(at, s, p[:, j]) for j in (0, 1)]))
            inside = np.logical_or.reduce([shapely.distance(lines[o], xy) < wide for o in over])
            flats = np.array([[0.0, float(at[inside][-1]) + 0.1]]) if inside.any() else np.empty((0, 2))
            runs = [(0.0, float(s[-1]))]
        elif rec.get("landed"):
            p, part, way = rec["xyz"], rec["part"], 1
            s = arc_of(p)
            flats = landings(p[:, :2], p[1, :2] - p[0, :2], half, sc)
            slope = np.abs(np.diff(p[:, 2])) / np.maximum(np.diff(s), 1e-9) > 0.03
            runs = [(float(s[a]), float(s[b])) for a, b in runs_of(slope)]
        else:
            continue
        for a, b in runs:
            mine = np.clip(flats, a, b)
            mine = mine[mine[:, 1] - mine[:, 0] > 0.3]
            y0, y1 = np.interp([a, b], s, p[:, 2])
            run = float(sloped(np.array([b - a]), mine - a)[0]) if len(mine) else 0.0
            if not len(mine) or run <= 0 or abs(y1 - y0) / run > sc["steepest"] or not (np.diff(p[(s >= a) & (s <= b), 2]) * np.sign(y1 - y0) >= 0).all():
                continue
            keep = np.unique(np.concatenate([s, mine.ravel()]))
            q = np.column_stack([np.interp(keep, s, p[:, j]) for j in range(3)])
            kind = part[np.clip(np.searchsorted(s, keep - 1e-9), 0, len(part) - 1)]
            here = (keep >= a) & (keep <= b)
            q[here, 2] = y0 + (y1 - y0) * sloped(keep[here] - a, mine - a) / run
            p, part, s = q, kind, keep
            count += 1
        rec["xyz"], rec["part"] = p[::way], part[::way]
    return count


def raise_walkways(records: list[dict], net: Net, h: Heights, ground: Callable, bc: dict, wc: dict) -> int:
    """Pasos peatonales que cruzan una calle sin gálibo (en OSM empiezan en la vereda de enfrente):
    suben a librarla con la pendiente de su tipo y la punta que queda en el aire baja por escalera.
    Los que se tocan suben juntos. Entre dos calzadas seguidas (`hold` metros) el piso va recto: no baja a la plaza."""
    flat = np.flatnonzero(~net.deck)
    tree = cKDTree(net.xy[flat])
    walks = [r for r in records if r.get("walk") and r["head"]["kind"] == "foot"]
    needs: list[dict] = []
    for rec in walks:
        s = arc_of(rec["xyz"])
        at = np.unique(np.concatenate([s, np.arange(0, s[-1], 2.0)]))
        k = np.clip(np.searchsorted(s, at, side="right") - 1, 0, len(s) - 2)
        rec["part"] = np.where(np.isin(at, s), rec["part"][np.minimum(np.searchsorted(s, at), len(s) - 1)], np.maximum(rec["part"][k], rec["part"][k + 1]))
        rec["xyz"] = np.column_stack([np.interp(at, s, rec["xyz"][:, j]) for j in range(3)])
        p, half = rec["xyz"], rec["head"]["width"] / 2 + rec["head"]["margin"]
        t = tangents(p[:, :2])
        need = np.full(len(p), -np.inf)
        over = np.zeros(len(p), dtype=bool)
        for i, near in enumerate(tree.query_ball_point(p[:, :2], half + 12)):
            q = flat[near]
            up = p[i, 2] - h.y[q]
            low = (np.hypot(*(net.xy[q] - p[i, :2]).T) < net.half[q] + 0.5) & (up > 0.5)
            low &= np.abs(net.tangent[q] @ t[i]) < 0.8
            over[i] = low.any()
            low &= up < wc["clearance"] + rec["head"]["deck"]
            if low.any():
                need[i] = h.y[q[low]].max() + wc["clearance"] + 0.1 + rec["head"]["deck"]
        needs.append({"need": need, "arc": at, "over": np.flatnonzero(over)})
    grade = float(bc["grade"]["foot"])
    raised: set[int] = set()
    for _ in range(4):
        spread = False
        for r, rec in enumerate(walks):
            need, at = needs[r]["need"], needs[r]["arc"]
            if not np.isfinite(need).any():
                continue
            wish = np.max(need[None, :] - grade * np.abs(at[:, None] - at[None, :]), axis=1)
            floor = np.maximum(wish, rec["xyz"][:, 2])
            for a, b in itertools.pairwise(needs[r]["over"]):
                if at[b] - at[a] <= wc["hold"]:
                    wish[a:b] = np.maximum(wish[a:b], np.interp(at[a:b], at[[a, b]], floor[[a, b]]))
            wish = np.where(rec["part"] == STAIRS, -np.inf, wish)
            if (wish <= rec["xyz"][:, 2] + 0.05).all():
                continue
            before = rec["xyz"][:, 2].copy()
            rec["xyz"][:, 2] = np.maximum(before, wish)
            raised.add(r)
            line = shapely.LineString(rec["xyz"][:, :2])
            for o, other in enumerate(walks):
                if o == r:
                    continue
                for tip in (0, -1):
                    here = shapely.Point(other["xyz"][tip, :2])
                    if line.distance(here) > 1.0:
                        continue
                    where = line.project(here)
                    if abs(np.interp(where, at, before) - other["xyz"][tip, 2]) < 0.6:
                        needs[o]["need"][tip] = max(needs[o]["need"][tip], float(np.interp(where, at, rec["xyz"][:, 2])))
                        spread = True
        if not spread:
            break
    st = bc["stairs"]
    for r in raised:
        rec = walks[r]
        for tip in (0, -1):
            p = rec["xyz"]
            end = p[tip]
            floor = float(ground(end[:1], end[1:2])[0])
            alone = all(o == r or shapely.LineString(other["xyz"][:, :2]).distance(shapely.Point(end[:2])) > 1 for o, other in enumerate(walks))
            if tip in rec.get("landed", ()) or rec["part"][tip] == STAIRS or end[2] - floor < st["minRise"] or not alone:
                continue
            out = unit(end[:2] - p[1 if tip == 0 else -2, :2])
            run = (end[2] - floor) / st["grade"]
            count = max(2, math.ceil(run / 2))
            d = np.linspace(run / count, run, count)
            best = None
            for turn in (0, 90, -90):
                c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))
                way = np.array([out[0] * c - out[1] * s, out[0] * s + out[1] * c])
                xy = end[:2] + way * d[:, None]
                room = float((tree.query(xy)[0] - net.half[flat[tree.query(xy)[1]]]).min())
                if best is None or room > best[0] + 0.5:
                    best = (room, xy)
            xy = best[1]
            low = ground(xy[:, 0], xy[:, 1])
            steps = np.column_stack([xy, np.maximum(end[2] - (end[2] - low) * d / run, low)])
            part = np.full(count, STAIRS)
            rec["xyz"] = np.vstack([steps[::-1], p]) if tip == 0 else np.vstack([p, steps])
            rec["part"] = np.concatenate([part, rec["part"]] if tip == 0 else [rec["part"], part])
    for rec in walks:
        simplify(rec, float(bc["sample"]))
    return len(raised)


def trim_walkways(records: list[dict], net: Net, h: Heights, wc: dict) -> int:
    """La punta de un paso peatonal que queda enterrada en medio de una calle que ahora sube: el paso
    empieza donde sale de la calzada. Dice cuántas se recortaron."""
    flat = np.flatnonzero(~net.deck)
    flat = flat[h.lift[flat] > h.oc["lift"]]
    if not len(flat):
        return 0
    tree = cKDTree(net.xy[flat])
    count = 0
    for rec in records:
        if not rec.get("walk"):
            continue
        for end in (1, -1):
            p = rec["xyz"][::end]
            s = arc_of(p)
            cut = 0
            while cut < len(p) and s[cut] <= wc["trim"]:
                gap, near = tree.query(p[cut, :2])
                q = flat[near]
                if gap >= net.half[q] or not -wc["clearance"] < p[cut, 2] - h.y[q] < h.oc["openFloor"]:
                    break
                cut += 1
            if cut and s[-1] - s[min(cut, len(p) - 1)] > wc["trim"]:
                keep = slice(cut, None) if end == 1 else slice(None, len(p) - cut)
                rec["xyz"], rec["part"] = rec["xyz"][keep], rec["part"][keep]
                count += 1
    return count


def move_walkways(records: list[dict], net: Net, h: Heights, wc: dict) -> list[Move]:
    """Escaleras y rampas de pasos peatonales que caen en un carril: se corren de lado hasta dejarlo libre."""
    lift = h.lift
    flat = np.flatnonzero(~net.deck)
    ramp = lift[flat] > h.oc["lift"]
    tree = cKDTree(net.xy[flat])
    moves = []
    for rec in records:
        if not rec.get("walk"):
            continue
        p = rec["xyz"]
        s = arc_of(p)
        half = rec["head"]["width"] / 2 + rec["head"]["margin"]
        t = tangents(p[:, :2])
        right = np.column_stack([-t[:, 1], t[:, 0]])
        need = np.zeros(len(p))
        for k in range(len(p)):
            near = np.asarray(tree.query_ball_point(p[k, :2], half + 12), dtype=np.int64)
            if not len(near):
                continue
            q = flat[near]
            up = p[k, 2] - h.y[q]
            gap = np.hypot(*(net.xy[q] - p[k, :2]).T)
            limit = half + net.half[q] + wc["gap"]
            # Junto a una rampa basta con que deje libre el carril, también si sube por dentro de ella.
            limit = np.where(ramp[near], limit - wc["gap"], limit)
            least = np.where(ramp[near], -wc["buried"], h.oc["openHeight"] - 0.1)
            bad = (gap < limit) & (up > least) & (up < wc["clearance"]) & (np.abs(net.tangent[q] @ t[k]) > 0.8)
            if not bad.any():
                continue
            w = np.flatnonzero(bad)[np.argmin(gap[bad])]
            off = float((p[k, :2] - net.xy[q[w]]) @ right[k])
            need[k] = (1.0 if off >= 0 else -1.0) * (limit[w] - abs(off))
        if np.abs(need).max() < 0.05:
            continue
        side = 1.0 if need[np.argmax(np.abs(need))] > 0 else -1.0
        move = np.maximum(need * side, 0)
        if move.max() > wc["max"]:
            continue
        gap = np.diff(s) / wc["taper"]
        for i in range(1, len(move)):
            move[i] = max(move[i], move[i - 1] - gap[i - 1])
        for i in range(len(move) - 2, -1, -1):
            move[i] = max(move[i], move[i + 1] - gap[i])
        shift = right * (move * side)[:, None]
        moves.append(Move(p[:, :2].copy(), shift, 9, deck=rec["base"]))
        p[:, :2] += shift
    return moves


def space_walkways(records: list[dict], wc: dict, kept: list) -> list[Move]:
    """Veredas y ciclovías que van a lo largo de un tablero, a su misma altura, dibujadas en OSM medio metidas en él:
    el muro del tablero les pasaba por la mitad y a pie no se avanzaba. Se corren hacia afuera, pegadas al muro.
    `kept`: tableros (un punto de cada uno) con bordes puestos a mano, que se quedan como están."""
    roads = [r for r in records if r["head"]["kind"] == "road" and not any(shapely.LineString(r["xyz"][:, :2]).distance(shapely.Point(at)) < 1 for at in kept)]
    lines = [shapely.LineString(r["xyz"][:, :2]) for r in roads]
    arcs = [arc_of(r["xyz"]) for r in roads]
    tree = shapely.STRtree(lines)
    moves = []
    for rec in records:
        if not rec.get("walk") or rec["head"]["kind"] != "foot":
            continue
        p = rec["xyz"]
        s = arc_of(p)
        half = rec["head"]["width"] / 2 + rec["head"]["margin"]
        t = tangents(p[:, :2])
        right = np.column_stack([-t[:, 1], t[:, 0]])
        need = np.zeros(len(p))
        for k in range(len(p)):
            here = shapely.Point(p[k, :2])
            for j in tree.query(here.buffer(half + 12)).tolist():
                head, at = roads[j]["head"], lines[j].project(here)
                wide = head["width"] / 2 + head["margin"]
                gap = lines[j].distance(here)
                # Lo que va bien adentro de la calzada no es una vereda corrida.
                if not 0 < at < lines[j].length or not head["width"] / 2 - wc["inside"] < gap < wide + half:
                    continue
                i = int(np.clip(np.searchsorted(arcs[j], at) - 1, 0, len(arcs[j]) - 2))
                q = roads[j]["xyz"][i : i + 2]
                level = float(np.interp(at, arcs[j], roads[j]["xyz"][:, 2]))
                if abs(level - p[k, 2]) > wc["level"] or abs(unit(q[1, :2] - q[0, :2]) @ t[k]) < 0.8:
                    continue
                off = float((p[k, :2] - np.asarray(lines[j].interpolate(at).coords[0])) @ right[k])
                push = (1.0 if off >= 0 else -1.0) * (wide + half - gap)
                if abs(push) > abs(need[k]):
                    need[k] = push
        # Donde apenas pasa junto a un tablero no se toca.
        beside = float((np.abs(need) > 0.05).mean()) * s[-1]
        if beside < wc["beside"]:
            continue
        side = 1.0 if need.sum() > 0 else -1.0
        move = np.maximum(need * side, 0)
        gap = np.diff(s) / wc["taper"]
        for i in range(1, len(move)):
            move[i] = max(move[i], move[i - 1] - gap[i - 1])
        for i in range(len(move) - 2, -1, -1):
            move[i] = max(move[i], move[i + 1] - gap[i])
        shift = right * (move * side)[:, None]
        moves.append(Move(p[:, :2].copy(), shift, 9, deck=rec["base"]))
        p[:, :2] += shift
    return moves


def move_lamps(lamps: list[list], bridges: list[dict], records: list[dict], ground_flag: int) -> list[list]:
    """Los postes de los tableros, a su altura nueva; sobra el que quedaría en un borde abierto. Los de un
    tablero que no está en `records` (apagado) se quedan como estaban."""
    road = [(i, points_of(b)) for i, b in enumerate(bridges) if b["kind"] == "road"]
    lines = [shapely.LineString(p[:, :2]) for _, p in road]
    tree = shapely.STRtree(lines)
    now = {r["source"]: r for r in records if r["source"] is not None}
    # Un poste de más abajo (el de un malecón) que asoma en la calzada de un tablero sobra.
    above = [r for r in records if r["head"]["kind"] == "road"]
    roof = shapely.STRtree([shapely.LineString(r["xyz"][:, :2]).buffer(r["head"]["width"] / 2) for r in above])

    def pierces(lamp: list) -> bool:
        here = shapely.Point(lamp[0], lamp[1])
        for j in roof.query(here, predicate="within").tolist():
            p = above[j]["xyz"]
            y = float(np.interp(shapely.LineString(p[:, :2]).project(here), arc_of(p), p[:, 2]))
            if lamp[2] + 0.5 < y < lamp[2] + lamp[3]:
                return True
        return False

    out = []
    for lamp in (v for v in lamps if not pierces(v)):
        if lamp[5] & ground_flag:
            out.append(lamp)
            continue
        here = shapely.Point(lamp[0], lamp[1])
        best, host = 0.6, None
        for j in tree.query(here.buffer(16)).tolist():
            i, was = road[j]
            off = abs(lines[j].distance(here) - bridges[i]["width"] / 2 - bridges[i]["margin"] / 2)
            if off < best and abs(np.interp(lines[j].project(here), arc_of(was), was[:, 2]) - lamp[2]) < 0.3:
                best, host = off, i
        if host is None:
            out.append(lamp)
            continue
        rec = now.get(host)
        if rec is None:
            out.append(lamp)
            continue
        p = rec["xyz"]
        s = arc_of(p)
        at = shapely.LineString(p[:, :2]).project(here)
        k = min(max(int(np.searchsorted(s, at)) - 1, 0), len(p) - 2)
        d = p[k + 1, :2] - p[k, :2]
        right = (lamp[1] - p[k, 1]) * d[0] - (lamp[0] - p[k, 0]) * d[1] > 0
        if rec["open"][k] & (OPEN_RIGHT if right else OPEN_LEFT):
            continue
        out.append([lamp[0], lamp[1], round(float(np.interp(at, s, p[:, 2])), 2), *lamp[3:]])
    return out


def carriageways_below(records: list[dict], net: Net, h: Heights, cuts: dict[int, tuple[float, float]]) -> None:
    """El dato `under` de cada tablero: las calzadas que le pasan por debajo (medio ancho y eje: calles y
    otros tableros), para que ninguna pila caiga en ellas."""
    low = float(h.oc["pierHeadroom"])
    lines, tops, halves = [], [], []
    for p in net.pieces:
        if p.count < 2:
            continue
        k = np.arange(p.first, p.first + p.count - 1)
        if p.kind == "street":
            a, b = cuts.get(p.ref, (0.0, float(p.s[-1])))
            k = k[(p.s[:-1] >= a - 0.1) & (p.s[1:] <= b + 0.1)]
        lines.append(np.stack([net.xy[k], net.xy[k + 1]], axis=1))
        tops.append(np.maximum(h.y[k], h.y[k + 1]))
        halves.append(net.half[k])
    ends, top, half = np.concatenate(lines), np.concatenate(tops), np.concatenate(halves)
    tree = shapely.STRtree(shapely.linestrings(ends))
    for rec in records:
        p, part = rec["xyz"], rec["part"]
        wide = rec["head"]["width"] / 2 + rec["head"]["margin"]
        found: set[int] = set()
        for k in range(len(p) - 1):
            if part[k] != SPAN or part[k + 1] != SPAN:
                continue
            j = tree.query(shapely.LineString(p[k : k + 2, :2]).buffer(wide + 6), predicate="intersects")
            found.update(j[top[j] < min(p[k, 2], p[k + 1, 2]) - low].tolist())
        rec["under"] = [[round(float(half[j]), 1), *np.round(ends[j].ravel(), 1).tolist()] for j in sorted(found)]


def clear_posts(xz: np.ndarray, tall: np.ndarray, records: list[dict], changed: list[dict], net: Net, free: Callable, reach: float, around: float) -> np.ndarray:
    """Los postes de la calle que quedarían en una calzada o atravesados en un tablero se pasan al
    sitio libre más cercano (hasta `reach` m; si no hay, se quedan donde están). Solo los que están junto a
    lo que cambió (`changed`)."""
    a, b = net.links[0], net.links[1]
    ok = (net.piece[a] == net.piece[b]) & ~net.deck[a]
    a, b = a[ok], b[ok]
    ends = [np.stack([net.xy[a], net.xy[b]], axis=1)]
    half, top = [net.half[a]], [np.full(len(a), np.nan)]
    for rec in records:
        p = rec["xyz"]
        ends.append(np.stack([p[:-1, :2], p[1:, :2]], axis=1))
        half.append(np.full(len(p) - 1, rec["head"]["width"] / 2 + rec["head"]["margin"]))
        top.append(np.minimum(p[:-1, 2], p[1:, 2]))
    ends, half, top = np.concatenate(ends), np.concatenate(half), np.concatenate(top)
    lines = shapely.linestrings(ends)
    tree = shapely.STRtree(lines)
    out = xz.copy()
    if not changed:
        return out

    def taken(at: np.ndarray, j: np.ndarray, gap: float) -> np.ndarray:
        return (shapely.distance(shapely.points(at)[:, None], lines[j][None, :]) < half[j] + gap).any(axis=1)

    # Solo alrededor de los tableros: el resto de la ciudad no es asunto de este paso.
    decks = shapely.STRtree([shapely.LineString(rec["xyz"][:, :2]) for rec in changed])
    near, _ = decks.query(shapely.points(xz), predicate="dwithin", distance=around)
    turn = np.linspace(0, 2 * np.pi, 24, endpoint=False)
    ring = np.concatenate([r * np.column_stack([np.cos(turn), np.sin(turn)]) for r in np.arange(0.5, reach, 0.5)])
    for i in np.unique(near).tolist():
        j = tree.query(shapely.Point(xz[i]), predicate="dwithin", distance=reach + float(half.max()))
        # Un tablero estorba si pasa por debajo de la luminaria.
        j = j[~(top[j] > tall[i] + 0.5)]
        if not len(j) or not taken(xz[i : i + 1], j, -0.15)[0]:
            continue
        ring_at = xz[i] + ring
        ring_at = ring_at[free(ring_at[:, 0], ring_at[:, 1])]
        # Lejos del carril si se puede; si el separador es angosto, más cerca.
        for gap in (1.2, 0.8, 0.4):
            spots = ring_at[~taken(ring_at, j, gap)] if len(ring_at) else ring_at
            if len(spots):
                out[i] = spots[0]
                break
    return out


def parkable(xz: np.ndarray, ground: np.ndarray, changed: list[dict], flat: float, tall: float, beside: float) -> np.ndarray:
    """Qué autos estacionados caben donde están: sobran los metidos en una rampa o en un tablero bajo de `changed`. `flat`: hasta
    ese alto el tablero va a ras de la calle. `tall`: lo que mide un auto. `beside`: lo que ocupa a cada lado de su centro."""
    out = np.ones(len(xz), dtype=bool)
    tree = shapely.STRtree(shapely.points(xz))
    for rec in changed:
        p, head = rec["xyz"], rec["head"]
        line = shapely.LineString(p[:, :2])
        i = tree.query(line.buffer(head["width"] / 2 + head["margin"] + beside, cap_style="flat"), predicate="contains")
        if len(i):
            y = np.interp(shapely.line_locate_point(line, shapely.points(xz[i])), arc_of(p), p[:, 2])
            out[i[(y > ground[i] + flat) & (y - head["deck"] < ground[i] + tall)]] = False
    return out


def land_tips(records: list[dict], ground: Callable, near: float, reach: float) -> None:
    """La punta de una rampa que termina en la calle baja hasta el suelo: con unos centímetros de escalón
    el carro que llega rápido salta. `near`: a menos de eso otro tablero sigue desde ahí. `reach`: el escalón más alto."""
    road = [rec for rec in records if rec["head"]["kind"] == "road" and len(rec["xyz"]) > 1]
    lines = [shapely.LineString(rec["xyz"][:, :2]) for rec in road]
    tree = shapely.STRtree(lines)
    arcs = [arc_of(rec["xyz"]) for rec in road]
    drop = []
    for r, rec in enumerate(road):
        for k in (0, -1):
            tip = rec["xyz"][k]
            low = float(ground(tip[:1], tip[1:2])[0])
            here = shapely.Point(tip[:2])
            # Lo que pasa o sigue por ahí en alto la sostiene; otra rampa que también muere ahí, no.
            held = False
            for j in tree.query(here, predicate="dwithin", distance=near).tolist():
                at = lines[j].project(here)
                y = float(np.interp(at, arcs[j], road[j]["xyz"][:, 2]))
                held |= j != r and near < at < arcs[j][-1] - near and abs(y - tip[2]) < 0.5
            if not held and 0 < tip[2] - low <= reach:
                drop.append((rec, k, low))
    for rec, k, low in drop:
        rec["xyz"][k, 2] = low


def lap_joints(records: list[dict], near: float, lap: float) -> None:
    """Donde un tablero sigue a otro punta con punta, cada uno se alarga `lap` m: con los ejes un poco
    girados quedaba una rendija entre los dos bordes."""
    ends = []
    for r, rec in enumerate(records):
        p = rec["xyz"]
        if rec["head"]["kind"] == "road" and len(p) > 1:
            ends += [(r, 0, p[0], unit(p[0, :2] - p[1, :2])), (r, -1, p[-1], unit(p[-1, :2] - p[-2, :2]))]
    tree = cKDTree(np.asarray([e[2][:2] for e in ends]))
    grow: dict[int, float] = {}
    for i, j in tree.query_pairs(near):
        (r1, _, a, t1), (r2, _, b, t2) = ends[i], ends[j]
        if r1 == r2 or float(t1 @ t2) > -0.9 or abs(a[2] - b[2]) > 0.3:
            continue
        # Lo que se abre la junta en el borde de afuera, a medias entre los dos.
        w1, w2 = (records[r]["head"]["width"] / 2 + records[r]["head"]["margin"] for r in (r1, r2))
        n1, n2 = np.array([-t1[1], t1[0]]) * w1, np.array([-t2[1], t2[0]]) * w2
        slit = max(float((b[:2] - side * n2 - a[:2] - side * n1) @ t1) for side in (-1, 1))
        for k in (i, j):
            grow[k] = max(grow.get(k, lap), min(slit / 2 + 0.05, 1.0))
    for i, more in grow.items():
        r, k, p, t = ends[i]
        records[r]["xyz"][k, :2] = p[:2] + t * more


@dataclass
class Fit:
    """Lo que cambia en toda la ciudad, antes de mirar el interruptor (overpass_switch.py)."""

    bridges: list[dict]
    # El puesto en `bridges-base.json` de cada uno de `bridges`.
    order: list[int]
    records: list[dict]
    moves: list[Move]
    # Nodos de la red donde una rampa pasa por encima, con los tramos que van arriba.
    split: dict[int, set]
    # Lo que queda (de, a, en m) de las calles que empiezan debajo de una rampa.
    cuts: dict[int, tuple[float, float]]
    # Las cortadas que salen a la vía de al lado.
    joins: list[Join]
    net: Net
    # Los viaductos de `raised` que ya no encuentran su tablero.
    lost: list[dict]


def fit_overpasses(data: dict, streets: Streets, stairs: list[np.ndarray], ground: Callable, wet: Callable, free: Callable, bc: dict, log: Callable) -> Fit:
    """Junta todos los tableros con sus calles (`stairs`: las escaleras de la red peatonal, en planta). Lo que de esto entra al mundo lo dice
    el interruptor (overpass_switch.py)."""
    oc = {**bc["overpass"], "maxTurnDeg": bc["ramp"]["maxTurnDeg"]}
    # `keep`: tableros (un punto de cada uno) que se quedan como los dejó `bridges`, con sus rampas: donde la
    # única bajada levantaría más una calle de barrio, y junto a la boca de un túnel.
    kept = [b for b in data["bridges"] if b["kind"] == "road" and any(np.hypot(*(points_of(b)[:, :2] - at).T).min() < 0.5 for at in oc["keep"])]
    order = [i for i, b in enumerate(data["bridges"]) if not any(b is k for k in kept)]
    bridges = [data["bridges"][i] for i in order]
    decks = shapely.STRtree([shapely.LineString(points_of(b)[:, :2]) for b in kept])
    middle = [shapely.line_interpolate_point(shapely.LineString(p), 0.5, normalized=True) for p in streets.points]
    oc["still"] = {int(e) for e in decks.query(middle, predicate="dwithin", distance=1.0)[0]} if kept else set()
    margin, deck = float(bc["margin"]["road"]), float(bc["deck"]["road"])
    widths = {i: float(b["width"]) for i, b in enumerate(bridges) if b["kind"] == "road"}
    style = {"margin": margin, "deck": deck}
    streets = copy.copy(streets)
    streets.origin = streets.points
    streets.points = list(streets.points)
    moves: list[Move] = []
    split: dict[int, set] = {}
    for turn in range(len(oc["shift"]["max"]) + 1):
        for _ in range(4):
            net = build_net(bridges, streets, ground, oc, split)
            h, ramps = settle_heights(net, wet(net.xy), oc, deck, float(bc["minAbove"]), margin, widths, streets.rank)
            fresh = {k: v for k, v in viaduct_corners(net, h, ramps, streets, widths).items() if k not in split}
            if not fresh:
                break
            split.update(fresh)
            log(f"  {len(fresh)} esquinas dejan de tocar la rampa que les pasa")
        records = deck_records(bridges, streets, net, h, ramps, widths, style, float(bc["sample"]))
        if turn == len(oc["shift"]["max"]):
            break
        shifted = street_moves(net, h, records, streets, oc["shift"], margin, split, turn, free)
        for e, rows in shifted.items():
            moves.append(Move(rows[:, :2], rows[:, 2:], turn, e))
            streets.points[e] = rows[:, :2] + rows[:, 2:]
        log(f"  {len(shifted)} calles de servicio se corren a un lado")
    cuts = cut_streets(net, h, records, split, oc["shift"]["wall"] + deck)
    closed = close_low(net, h, records, cuts, oc["shift"]["closeUnder"])
    # De lo que quedaría un pedazo corto y sin salida no queda nada: sale entero del tráfico.
    closed = {e: (a, b) if b - a > oc["shift"]["stub"] else (0.0, 0.0) for e, (a, b) in closed.items()}
    log(f"  {sum(closed[e] != cuts.get(e) for e in closed)} calles se cierran donde no hay altura")
    cuts, joins = save_exits(net, h, streets, split, closed, records, free, log)
    sides = [r for r in records if r["source"] is None]
    records += carry_walkways(bridges, records, ground, float(bc["attach"]["slack"]) + float(bc["sample"]) / 2)
    log(f"  {climb_stairs(records, bc['stairs'])} escaleras suben hasta su paso peatonal")
    log(f"  {follow_stairs(records, stairs, streets, bc['stairs'])} puntas de paso peatonal bajan por su escalera")
    up = raise_walkways(records, net, h, ground, bc, oc["walkways"])
    log(f"  {up} pasos peatonales suben a librar su calle")
    lay_stairs(records, net, h, ground, bc["stairs"], oc["walkways"])
    log(f"  {land_tails(records, net, h, ground, wet, bc['stairs'])} puntas bajan por su propia rampa")
    log(f"  {rest_stairs(records, bc['stairs'])} descansos de escalera")
    short = trim_walkways(records, net, h, oc["walkways"])
    log(f"  {short} pasos peatonales empiezan al borde de la calle que sube")
    moves += move_walkways(records, net, h, oc["walkways"])
    beside = space_walkways(records, oc["walkways"], [at for item in oc["switch"]["edges"] for at in item["at"]])
    log(f"  {len(beside)} veredas de puente se corren afuera del muro")
    moves += beside
    records += [{"head": {k: v for k, v in b.items() if k not in ("pts", "part")}, "xyz": points_of(b), "part": np.asarray(b["part"]), "source": None, "rank": 3, "walk": True, "base": i} for i, b in enumerate(bridges) if b["kind"] == "quay"]
    land_tips(records, ground, oc["lapNear"], oc["landTip"])
    open_edges(records, Surfaces(records, net, h, oc["openNear"]), ground, oc)
    carriageways_below(records, net, h, cuts)
    # Una calle de barrio que apenas sube no lleva muro: en la esquina no dejaba doblar.
    for rec in records:
        if rec.get("local"):
            p = rec["xyz"]
            low = p[:, 2] - ground(p[:, 0], p[:, 1]) < oc["bareUnder"]
            rec["open"][:-1] |= np.where(low[:-1] & low[1:], OPEN_LEFT | OPEN_RIGHT, 0)
    lap_joints(records, oc["lapNear"], oc["lap"])
    opened = sum(float((np.diff(arc_of(r["xyz"])) * (r["open"][:-1] > 0)).sum()) for r in records)
    lift = h.lift
    log(
        f"Pasos a desnivel: {len(widths)} tableros, {len(h.crossings)} cruces · {len(sides)} rampas de calles que entran"
        f" ({sum(arc_of(r['xyz'])[-1] for r in sides):.0f} m) · calle levantada hasta {lift.max():.1f} m · {opened:.0f} m con borde abierto"
    )
    return Fit(bridges, order, records, moves, split, cuts, joins, net, h.lost)
