# Fachadas con foto: una zona entera desde Mapillary

Los edificios corrientes de una cuadra (no los íconos, que se modelan a mano) pueden llevar en los
pisos altos la **foto real** de su fachada, y tomar de ella el alto, el color y el relieve. Lo arman siete
scripts a partir de panorámicas de Mapillary (CC BY-SA 4.0) y el resultado se mira fachada por
fachada antes de aprobarlo. El ejemplo es la calle Aguirre con la Av. Quito
(`config/facades/aguirre/`).

La regla: **la que no pasa se queda como estaba**. No se inventa nada; un puñado de fachadas buenas
vale más que una cuadra entera dudosa.

## Contenido

1. Qué es una zona de fachadas
2. Los scripts, en orden
3. Hacer una zona nueva
4. Cómo se consigue que las fotos calcen
5. Las medidas de calidad
6. Mirar y aprobar
7. El relieve
8. En el juego
9. Licencia y crédito
10. Límites conocidos

## 1. Qué es una zona de fachadas

| Archivo | Qué trae | Quién lo escribe |
|---|---|---|
| `config/facades/<zona>/spec.json` | El marco (una calle de `config/streets/`), los corredores donde se buscan panorámicas y, en `settings`, lo que cambie de `scripts/facades/defaults.json` | A mano |
| `config/facades/<zona>/inventory.json` | Correcciones a lo medido, por fachada: `span` (límites reales sobre la huella, m), `top` (alto), `base` (borde de abajo de la losa del portal en la foto; null = no se ve), `bottom` (desde qué altura armar la textura, si la losa real está más abajo que el portal del juego) y `cover` (rectángulos tapados por un estorbo, como un camión, que se rellenan con el color liso del muro de al lado) | A mano |
| `config/facades/<zona>/review.json` | El veredicto de quien la miró: `{"ok": true, "note": "…"}` | A mano |
| `config/facades/<zona>/relief.json` | La altura real de la losa del portal y qué rectángulos salen o se hunden (sección 7) | A mano |
| `config/facades/<zona>.json` | Lo que lee el juego: alto, color y losa (`portal`) de cada edificio, y dónde va cada fachada con su `relief` | `pack.py` |
| `public/facades/<zona>/` | El atlas (`atlas-full.webp`, y `atlas-half.webp` para celulares), `manifest.json` con cada foto y su autor, y `LICENSE.md` | `pack.py` |
| `pipeline/.cache/facades/<zona>/` | Panorámicas, reconstrucción y hojas para mirar (fuera de git) | Los scripts |

Una fachada se llama `<edificio>-<lado>`: el número del edificio entre los que rodean la calle del
marco y el lado de su huella. Si cambian las huellas del mundo (`npm run data`) o `buildingMargin`,
los números cambian y hay que rehacer `inventory.json` y `review.json`; lo ya empaquetado no se
rompe, porque se ubica por lat/lon.

## 2. Los scripts, en orden

Todos en `scripts/facades/`, con `uv run`, desde la raíz del repo:

| Script | Qué hace | Tarda (113 fotos) |
|---|---|---|
| `fetch_panos.py <zona> [--dry-run]` | Busca y baja las panorámicas a resolución original, con tope (`fetch.maxTotal`) y sin repetir las que ya están. Necesita `MAPILLARY_TOKEN` | 1–2 min |
| `solve_cameras.py <zona>` | Ubica todas las cámaras a la vez (SfM) y las registra con las huellas del juego | 11 min con GPU |
| `find_facades.py <zona>` | Mide el plano, los límites y el alto de cada fachada | 2 min |
| `build_textures.py <zona> [<id> …]` | Arma la foto de frente de cada una y sus medidas de calidad | 2 min |
| `review.py <zona> [--list archivo.md]` | La hoja para mirarlas y la lista de veredictos | 1 min |
| `relief.py <zona> [<id> …]` | Dibuja las piezas de `relief.json` sobre cada foto, con cuadrícula en metros, y las valida | segundos |
| `pack.py <zona>` | Lleva al juego las aprobadas | segundos |

`--dry-run` dice cuántas bajaría. El tope es del total en el caché, no de cada corrida.

## 3. Hacer una zona nueva

1. Escribir `spec.json` con el marco de una calle cercana (sirve cualquiera de `config/streets/`: solo
   da los ejes) y corredores angostos, uno por calle. Tres o cuatro cuadras son 100–200 panorámicas.
2. `fetch_panos.py --dry-run`, revisar el número, y bajar.
3. `solve_cameras.py`. Mirar lo que imprime: un solo modelo con todas las cámaras, error menor a
   1 px, escala cerca de 1 y el alto de la cámara con poca dispersión.
4. `find_facades.py` y mirar `sheets/`: en rojo la huella, en magenta el alto del juego y en verde lo
   medido. Corregir en `inventory.json` lo que esté mal y volver a correrlo.
5. `build_textures.py`, `review.py`, mirar **todas**, anotar `review.json`.
6. `relief.py`, marcar `relief.json` y revisarlo (sección 7).
7. `pack.py`, y comparar en el juego con `__mp.shotPhoto` desde la cámara de una panorámica.

## 4. Cómo se consigue que las fotos calcen

El primer prototipo pegaba cada panorámica según la posición que da Mapillary y promediaba: salía
borroso y corrido, porque esas posiciones difieren entre sí 3–5 m y el plano de la pared venía de
la huella, que también está corrida. Ahora:

- **Todas las cámaras se resuelven juntas** (COLMAP, con cada panorámica como un grupo rígido de
  vistas y la geometría verificada en la esfera entera): así una fila de ventanas iguales no engaña.
- **La escala** sale de Mapillary y de las huellas; el **alto de la cámara**, de los puntos de la
  calzada (en Aguirre, 2,12 ± 0,10 m).
- **El plano de cada fachada** es el que más puntos 3D junta (puede estar girado respecto de la
  huella) y se afina con las fotos **solo a su alrededor** (`find.refine.maxOffset`, `maxTurn`).
- **Una cámara por pedazo**: no se promedia. Un corte de grafo elige quién pone cada parte (de
  frente, cerca, sin nada delante) y lleva los empalmes por donde las dos fotos coinciden.
- **Lo que tapa** (postes, cables, ramas, autos) se reconoce por su distancia y por votación, y se
  toma de otra cámara que lo vea despejado. Si ninguna lo ve, cuenta en contra.

## 5. Las medidas de calidad

Los umbrales están en `defaults.json` → `quality`:

| Medida | Qué dice |
|---|---|
| `support` | Puntos 3D que apoyan el plano |
| `stretch` | Ancho de la huella entre el ancho real: lo que se estira la foto en el juego |
| `cut` | Qué tan claro es el corte con los vecinos |
| `minTop` | Alto mínimo: sin pisos altos no hay dónde poner la foto |
| `drift` | Cuánto se corre una vista contra otra en los empalmes (m) |
| `match` | Cuánto se parecen las vistas entre sí sobre el plano |
| `visible` | Parte de la fachada que alguna cámara ve despejada |
| `seam` | Diferencia de color en los empalmes |
| `step` | `drift` × `seam`: un empalme corrido solo se nota si además cambia el color |
| `covered` | Parte rellenada a mano con color liso (`cover` del inventario) |
| `pixels` | Resolución de las fotos en lo peor de la fachada (px/m) |
| `green` | Follaje |
| `roofSpread` | Cuánto varía la línea del techo (m) |

## 6. Mirar y aprobar

Las medidas descartan lo malo, no garantizan lo bueno. En `review/<id>.jpg` sale la foto real junto a
la textura. No aprobar si: es el edificio vecino o la mitad de dos, un balcón o una ventana sale
partido o doble, un poste quedó a medias en un sitio visible, o la fachada es curva o tiene varios
planos. El motivo va en `note`: es lo que lee quien venga después.

Mirar también los dos bordes de cerca: unos centímetros del vecino o del cielo se notan mucho en una
esquina. Se recortan con `span` en el inventario. Si se rehace la textura, se vuelve a mirar.

## 7. El relieve

`relief.json` dice, por fachada, qué sale y qué se hunde respecto del muro liso:

```
"3657-1": {"portal": 5.82, "pieces": [{"kind": "window", "rect": [0.13, 7.17, 3.2, 8.85], "depth": -0.2}]}
```

- `rect` = x0, y0, x1, y1 en metros **del juego**: `x` desde el extremo `from` sobre el largo final de la
  fachada, `y` sobre la vereda ya ajustado al alto del edificio. Son los que marca la cuadrícula de `relief.py`.
- `portal` = borde de abajo de los pisos altos: la foto empieza ahí y no queda franja de relleno. Es uno por
  edificio. Cada fachada lleva su `base` medida a ese valor, así los pisos coinciden en la esquina. Si la losa
  está por debajo del portal del juego, la textura tiene que llegar hasta ella (`bottom` en el inventario).
- `depth` en metros: positivo sale, negativo se hunde. Clases y rangos (`defaults.json` → `relief.depth`):
  `window` y `loggia` se hunden; `balcony`, `ledge`, `fin` y `ac` salen. Lo hundido no se encima con lo hundido,
  ni lo que sale con lo que sale (salvo un `ac`). `pack.py` se detiene si algo no cumple.

Cómo marcarlo:

1. `relief.py <zona> <id> --bare --ppm 150 --grid 0.5 --crop x0 y0 x1 y1` da un pedazo con la cuadrícula, para leer
   las medidas a unos 3 cm. Después, sin `--bare`, sale lo marcado encima: mirarlo fachada por fachada.
2. El rectángulo sigue lo que **se ve** en la foto: de lo que sale, su cara del frente (lo oscuro de abajo es su
   parte inferior y queda en el muro); de lo hundido, el hueco entero. Una baranda queda en el plano del muro y
   el hueco empieza sobre ella. Un arco son dos rectángulos, el de arriba más angosto.
3. La profundidad sale de la misma foto, que mira desde abajo. Con la cámara a `D` m del muro (`h` = alto
   sobre la cámara, 2,1 m): si el techo del hueco se ve bajar `s`, está hundido `s·D / (h − s)`; si se ve la
   cara de abajo de algo que sale, entre `h1` (el muro) y `h2` (su borde), sale `D·(1 − h1/h2)`. Confirmarlo en
   una vista de costado. Buscar profundidad solo con el parecido entre vistas engaña en los vidrios y en los
   bordes horizontales.
4. Si no se distingue si algo tiene fondo, no se marca: queda liso. Un letrero o panel que parece volado de
   frente puede estar a ras: por eso la vista de costado.

## 8. En el juego

- `src/world/photoFacades.ts` dibuja todas las fachadas de una zona en **una malla y una textura**,
  5 cm delante del muro, del portal hacia arriba; el portal sigue siendo el 3D del juego. Se baja al
  acercarse a la zona y se suelta al alejarse (`config/game.json` → `facades`).
- `buildingWorker.ts` les pone a esos edificios el alto y el color medidos (`BuildingStyle.measured`):
  de lejos y por los otros lados se ve el edificio del juego, coherente con la foto.
- El material es un `MeshStandardMaterial` común con `map`, sin `onBeforeCompile`. Por eso de noche no
  recibe la luz de los postes: la suple un brillo mínimo (`nightGlow`).
- La foto empieza en la losa real (`portal`, entre 3,9 y 6,6 m en Aguirre). Una fachada sin `relief.json` empieza en el
  portal del juego (4,4 m) y la franja que falta lleva el color del borde de la losa, sin detalle inventado.
- WebP y no KTX2: es una sola textura por zona y el juego no carga hoy ningún transcodificador.

## 9. Licencia y crédito

Las texturas son obras derivadas de fotos CC BY-SA 4.0: llevan **esa** licencia, no la AGPL, y viven
aparte en `public/facades/`. El crédito, con el logo de Mapillary y un enlace, sale en Pausa →
CRÉDITOS (los términos de Mapillary lo piden) y lleva a la lista de fotos con autor. El logo se usa
tal cual (`public/facades/mapillary.png`, de su kit de prensa). Los rostros y placas difuminados se
quedan así. Nada de Google ni como textura ni como medida.

## 10. Límites conocidos

- El alto tiene un error de unos ±0,5 m: escala (±2 %) y antepechos vistos desde abajo.
- Las huellas del centro están corridas y a veces parten o juntan edificios: esos no pasan.
- El relieve son cajas rectas: las curvas y chaflanes se aproximan. En la foto queda pintada la cara de abajo de lo
  que sale, y lo que está dentro de un balcón hondo va pegado a su fondo.
- La luz de la foto es la del día en que se tomó; los reflejos en los vidrios no se mueven.
- Árboles grandes delante: no hay foto que valga.
