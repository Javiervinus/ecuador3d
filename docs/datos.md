# Datos

## Fuentes de datos

| Capa | Fuente | Uso |
|---|---|---|
| Suelo | Esri World Imagery: z18 (~0,6 m/px) y z17 cerca; una vista general de 7 m/px lejos | Se dibuja casi sin iluminar, porque la foto ya trae el sol y las sombras reales; solo una parte recibe luz para mostrar las sombras propias. De cerca, el color de la foto decide el detalle: pasto donde es verde, tierra con piedras donde es cálida. |
| Relieve | Copernicus DEM GLO-30 | Es un modelo de superficie (incluye edificios). Una apertura morfológica quita los bultos de los edificios sin borrar los cerros. En las zonas planas y densas (`config/region.json` → `terrain.flatZones`, hoy el centro) se usa una ventana mayor, que solo baja el suelo. Donde se conoce la altura real (centro, malecón y Puerto Santa Ana), manda `terrain.levels`: ver «Niveles del suelo». |
| Edificios | Overture Maps (OSM, Google Open Buildings, Microsoft) y Google Open Buildings 2.5D | Huellas de Overture, alturas de Open Buildings 2.5D (satélite + IA), y los edificios que solo Open Buildings detecta. |
| Calles | OpenStreetMap | Se dibujan nítidas encima de la foto satelital, que de cerca es borrosa: calzada por material, veredas, carriles y pasos cebra. |
| Árboles | Meta y WRI, High Resolution Canopy Height Maps v2 | Cada copa con su altura real y su radio; el color sale de la foto. |
| Muros de la avenida Samborondón (km 0 a 3) | OpenStreetMap (`barrier=wall`) | `pipeline/build_avenue_walls.py` corre hacia adentro lo que pisa una calle y deja abierto cada paso → `config/avenues/samborondon.json`, sin nombres. Alto, color y la fila de árboles de adentro, sin confirmar: `config/game.json` → `avenueWalls` (`enabled: false` los quita, con los árboles del parterre). Ancho del parterre y del separador junto a los carriles de retorno: `config/streets-fit.json` → `avenues` (lo aplica `npm run streets`); asfalto y nariz de los retornos: `config/pavement.json` → `streets.fresh`; sin cables de barrio mientras `avenueWalls.wires` sea `false`. |
| Postes y línea de 69 kV de la avenida Samborondón | OpenStreetMap (los postes de la línea), sombras en la imagen de Esri (cada poste de luz) y fotos de Mapillary (aspecto) | `pipeline/plans/build_avenue_poles.py` corre lo que cae en una calle, un muro o una casa → `config/avenues/samborondon-poles.json`. Los que faltan en el mapa van repartidos y marcados como inferidos; las medidas son estimadas |
| Agua | Overture Maps | Opaca, con el color de la foto del río y del sedimento. Al ras se ve cielo y no el color del agua; las olas que no caben en un píxel inclinan el reflejo (`water.waves.graze`, `water.reflection.sky`). |

Límites de las fuentes:
- Donde la foto de Esri tiene menor resolución (partes del Suburbio), el suelo y los techos se
  ven pixelados.
- Se evaluó GEDTM30 (el modelo de terreno global de OpenGeoHub, sin edificios) como alternativa
  al DEM de Copernicus. En el centro trae bultos mayores, así que no se usa.

## Pipeline de datos

`npm run data` corre `pipeline/build_world.py`, que genera ~190 MB en `public/world/` y guarda
~400 MB de descargas reutilizables en `pipeline/.cache/`. Los pasos se pueden rehacer sueltos:
`uv run pipeline/build_world.py --steps imagery,trees`.

`build_world.py` es solo la entrada: la lista de pasos, su orden y el manifest. Cada paso vive en
`pipeline/world/` (`roads.py`, `bridges.py`…), y lo que comparten (el marco, el contexto, leer y
escribir) en `pipeline/world/base.py`. Un paso nuevo es un archivo ahí y una línea en `RUNNERS`.
CI revisa el Python sin correrlo (en la máquina, `uvx ruff@0.17.8 check pipeline`), menos la regla de las canchas, que
se prueba con colores puestos a mano: `uv run pipeline/checks/check_pitches.py`. También corre la que dice si una planta
corregida ya está puesta, con plantas y calles inventadas: `uv run pipeline/checks/check_plans.py`.

**Correcciones que ya no encuentran su lugar.** Más de mil entradas de `config/` están atadas a un punto: un edificio,
una calle, un puente, un lago. OSM y Overture cambian a diario, y alguna siempre se queda sin lo que corregía. Eso no para
el armado: se salta, y al final sale la lista (archivo, regla, punto, qué encontró y por qué estaba) con código de salida
1. Un error de quien escribe la config sí lo para.

| Paso | Qué hace |
|---|---|
| `water` | Ríos y esteros de Overture → polígonos locales |
| `terrain` | Copernicus DEM → relieve sin los bultos de los edificios, con el agua hundida. Se guarda en 16 bits (menos de 4 mm de error), como diferencias por fila y con gzip: 4,7 MB en vez de 29 MB |
| `buildings` | Overture + Google Open Buildings 2.5D → huellas con altura, incluidos los edificios que faltan |
| `imagery` | Esri World Imagery → vista general y tiles |
| `roads` | OSM → ejes de calles, parques, canchas, cruces y postes de alumbrado; parques simplificados para el mapa (`map.json`) |
| `bridges` | OSM → puentes en 3D (tablero, pilas, rampas, postes) y los muelles de los malecones con sus palmeras |
| `aerial` | Teleféricos de OSM (la Aerovía) → torres con su altura, estaciones y cable |
| `traffic` | OSM → red de tramos entre cruces para el tráfico (sentido, carriles, velocidad, puentes) |
| `walks` | OSM + `roads` + muelles → red peatonal (veredas a cada lado, senderos, paseos junto al agua) |
| `overpasses` | Lo ya hecho por `bridges`, `roads`, `traffic` y `walks` → cómo se juntan los pasos a desnivel con sus calles; va una vez, sin descargar nada |
| `moves` | `config/region.json` → `roads.moves` → calles que en la foto pasan por otro lado, o con otro ancho; va después de `overpasses` |
| `corners` | OSM + `roads` → la nota de cada cruce con semáforo, para que tenga su paso cebra |
| `avenues` | `config/region.json` → `buildings.avenues` → plantas que pisaban una calle, corregidas una por una con la foto. Antes salen las de `config/absent-buildings.json`: bloques que en la foto aérea no son un edificio, uno por punto (latitud, longitud y m²; solo sale la planta que contiene el punto si no mide más de `slack` veces ese tamaño). Así se miró todo edificio que tape 1 m² o más de una cancha (contar solo las tapadas en un 30 % dejaba pasar los bloques chicos); los que tienen techo y los dudosos conservan el suyo |
| `alleys` | Edificios + `roads` + foto → abre las calles chicas que una planta tapa de lado a lado (`pipeline/alleys.py`) |
| `roofs` | Foto + forma → techos de teja o losa |
| `shops` | Negocios de Overture Places + calles → locales con su nombre en las plantas bajas y calles comerciales |
| `skyline` | Los edificios altos de toda la ciudad, en grupos → el horizonte lejano |
| `trees` | Meta/WRI → árboles con su altura real |
| `park_trees` | Foto satelital → los árboles de parques y plazas que faltan en ese mapa (lo corre `trees`) |
| `ao` | Edificios + copas + relieve + tableros de puentes → cielo visible desde el suelo (oclusión ambiental) |
| `landmarks` | Nominatim → lugares emblemáticos (la lista de LUGARES y el mapa) |
| `places` | `config/places.json` + límites de OSM → ubicación de cada ficha, fotos de Wikimedia Commons y barrios |
| `search` | Calles, esquinas y barrios de OSM + negocios de Overture Places validados con OSM → índice del buscador (`search.json`) |
| `assets` | El personaje Humano, con su peinado (los demás y los peatones los arma `npm run people`) |

Los pasos corren en ese orden. Al rehacer uno, conviene rehacer también los que dependen de él:
`roofs`, `shops` y `skyline` después de `buildings`, y `skyline` después de `shops`.

### Niveles del suelo

El satélite confunde los edificios altos con terreno: en el centro el suelo salía hasta 8 m más
alto de lo real. `config/region.json` → `terrain.levels` fija la altura por zonas, en metros sobre
el río (0) y con puntos `[lat, lon]`:

- `zones`: se aplican en orden, y la última manda donde se pisan. Cada una lleva un polígono y un
  `level` único, o `lines` con puntos `[lat, lon, altura]`: entre ellas el suelo pasa suave de una
  altura a otra. `blend` son los metros que tarda en unirse con el relieve de afuera (0 = corte
  seco) y `quays`, la altura de los tableros de los muelles que tocan la zona.
- `keep`: lo que no se toca (los cerros). Con `foot`, el pie sube como una falda: `width` metros
  desde el borde, y más adentro mientras haga falta para no pasar de `slope` (metros por metro). En
  `cliffs`, y donde no hay `foot`, el borde queda como una pared.
- `river`: orillas que sobresalen del río y bajan hasta el lecho.

Al cambiar un nivel no hace falta rehacer el mundo:

```
uv run pipeline/build_world.py --steps settle
uv run pipeline/check_ground.py <public/world de antes> public/world
```

`settle` calcula el suelo nuevo desde `heightmap-base.bin` (el relieve antes de los niveles) y
vuelve a apoyar lo que guarda alturas absolutas: edificios, horizonte, árboles, puentes, muelles y
teleféricos. Solo reescribe los archivos que cambian, y repetirlo no cambia nada. Lo demás (calles,
veredas, postes, gente, carros) toma la altura del suelo al dibujarse. `heightmap-solid.bin` es el
suelo sin hundir las orillas de `river`: ahí se apoyan los muelles y las casas que asoman sobre el
agua. El juego solo usa `heightmap.bin`. `ao` no se rehace, porque el suelo y los edificios se mueven
juntos. `check_ground.py` cuenta lo que flota o quedó enterrado.

La sombra de los puentes sobre el suelo tampoco pide rehacer `ao`. Después de `settle`:

```bash
uv run pipeline/build_world.py --steps deck_shade
```

`deck_shade` oscurece la oclusión que ya hay bajo los tableros y a su lado (`ao.decks`), y no toca la de
las copas. Rehacer `ao` completo lee las copas del satélite y devuelve al suelo la sombra de árboles que
el juego ya quitó. Se aplica una sola vez por mapa; queda anotado en el `manifest.json`.

La base de un edificio va `baseSink` m bajo lo más bajo del suelo **que se dibuja** (dos triángulos por
celda). `--steps seat` pasa esa regla por toda la ciudad y corrige los que se apartan más de
`seatTolerance` m, sin mover los techos.

Los celulares usan la vista general achicada y comprimida (4,6 MB): la arma `npm run overview`
(`pipeline/textures/build_overview.ts`, necesita `ktx`) después de `npm run data`, y antes de publicar. Sin ese
archivo se achica al cargar, y ocupa cuatro veces más memoria.

En desarrollo, el servidor de Vite (`npm run dev` o `npm run preview`) además expande los links
cortos de Google Maps y hace de proxy con caché de la imagen satelital. En producción esas
funciones las cubre el Worker ([publicar.md](publicar.md)).
