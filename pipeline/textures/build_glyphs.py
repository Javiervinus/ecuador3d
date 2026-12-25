# /// script
# dependencies = ["fonttools", "shapely"]
# ///
"""Siluetas de las letras con volumen (config/glyphs.json, las lee src/world/pavilion.ts).

    uv run pipeline/textures/build_glyphs.py

`block` son las letras GUAYAQUIL del Malecón, dibujadas acá; `bold`, `sans` y `serif` salen de Liberation Sans y Serif (OFL)
y solo traen las letras que usa config/sites. El alto de la mayúscula es 1.
"""
import glob, json, re
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.ttLib import TTFont
from shapely.geometry import Polygon

BLOCK = {
    "G": (0.66, [[(0, .12), (.12, 0), (.54, 0), (.66, .12), (.66, .54), (.35, .54), (.35, .37), (.42, .37), (.42, .24), (.39, .21), (.27, .21), (.24, .24), (.24, .76), (.27, .79), (.39, .79), (.42, .76), (.42, .67), (.66, .67), (.66, .88), (.54, 1), (.12, 1), (0, .88)]]),
    "U": (0.66, [[(0, .12), (.12, 0), (.54, 0), (.66, .12), (.66, 1), (.42, 1), (.42, .24), (.39, .21), (.27, .21), (.24, .24), (.24, 1), (0, 1)]]),
    "A": (0.76, [[(0, 0), (.24, 0), (.275, .19), (.485, .19), (.52, 0), (.76, 0), (.53, 1), (.23, 1)], [(.315, .39), (.445, .39), (.38, .75)]]),
    "Y": (0.74, [[(.25, 0), (.49, 0), (.49, .4), (.74, 1), (.49, 1), (.37, .66), (.25, 1), (0, 1), (.25, .4)]]),
    "Q": (0.68, [[(0, .12), (.12, 0), (.47, 0), (.56, -.07), (.7, .06), (.66, .13), (.66, .88), (.54, 1), (.12, 1), (0, .88)], [(.24, .24), (.42, .24), (.42, .76), (.24, .76)]]),
    "I": (0.25, [[(0, 0), (.25, 0), (.25, 1), (0, 1)]]),
    "L": (0.56, [[(0, 0), (.56, 0), (.56, .22), (.24, .22), (.24, 1), (0, 1)]]),
}


def flat(font, char, step=3):
    glyphs, name = font.getGlyphSet(), font.getBestCmap()[ord(char)]
    pen = DecomposingRecordingPen(glyphs)
    glyphs[name].draw(pen)
    cap = font["OS/2"].sCapHeight or glyphs.font["glyf"]["H"].yMax
    loops, cur = [], []
    for op, args in pen.value:
        if op == "moveTo":
            cur = [args[0]]
        elif op == "lineTo":
            cur.append(args[0])
        elif op == "qCurveTo":
            pts = list(args)
            offs, end = pts[:-1], pts[-1]
            on = [((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) for a, b in zip(offs, offs[1:])] + [end]
            for c, e in zip(offs, on):
                s = cur[-1]
                for k in range(1, step + 1):
                    t = k / step
                    cur.append(tuple((1 - t) ** 2 * s[i] + 2 * t * (1 - t) * c[i] + t * t * e[i] for i in (0, 1)))
        elif op == "closePath":
            loops.append(cur)
    polys = [Polygon(l).simplify(cap * 0.004) for l in loops]
    left = min(p.bounds[0] for p in polys)
    right = max(p.bounds[2] for p in polys)
    norm = lambda p: [[round((x - left) / cap, 3), round(y / cap, 3)] for x, y in list(p.exterior.coords)[:-1]]
    outer = [p for p in polys if not any(q is not p and q.contains(p) for q in polys)]
    return {"w": round((right - left) / cap, 3), "shapes": [{"o": norm(o), **({"h": h} if (h := [norm(q) for q in polys if q is not o and o.contains(q)]) else {})} for o in outer]}


def used(font):
    texts = set()
    for path in glob.glob("config/sites/*.json"):
        raw = open(path).read()
        for m in re.finditer(r'\{[^{}]*"is": ?"letters"[^{}]*\}', raw):
            p = json.loads(m.group(0))
            if p["font"] == font:
                texts |= set(p["text"])
    return sorted(texts - {" "})


out = {"block": {c: {"w": w, "shapes": [{"o": l[0], **({"h": l[1:]} if l[1:] else {})}]} for c, (w, l) in BLOCK.items()}}
for name, file in {"bold": "LiberationSans-Bold", "sans": "LiberationSans-Regular", "serif": "LiberationSerif-Bold"}.items():
    font = TTFont(f"/usr/share/fonts/truetype/liberation/{file}.ttf")
    out[name] = {c: flat(font, c) for c in used(name)}
with open("config/glyphs.json", "w") as f:
    f.write("{\n" + ",\n".join(f'  "{k}": {{\n' + ",\n".join(f"    {json.dumps(c, ensure_ascii=False)}: {json.dumps(g, separators=(',', ':'))}" for c, g in v.items()) + "\n  }" for k, v in out.items()) + "\n}\n")
