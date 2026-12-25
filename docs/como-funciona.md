# Cómo funciona

No existe una malla 3D fotorrealista de Ecuador: Apple y Google no tienen cobertura
fotogramétrica en el país. Ecuador 3D reconstruye la ciudad a partir de capas abiertas, y usa la
foto satelital donde más aporta.

## Contenido

1. [Fuentes de datos](#fuentes-de-datos)
2. [Pipeline de datos](#pipeline-de-datos)
3. [Calles](#calles)
4. [Parques y canchas](#parques-y-canchas)
5. [Edificios](#edificios)
6. [Techos](#techos)
7. [Fachadas](#fachadas)
8. [Estadios](#estadios)
9. [Árboles](#árboles)
10. [Puentes y malecones](#puentes-y-malecones)
11. [Horizonte lejano](#horizonte-lejano)
12. [Noche](#noche)
13. [Tráfico](#tráfico)
14. [Peatones](#peatones)
15. [Carga por partes](#carga-por-partes)
16. [Rendimiento](#rendimiento)

Los lugares modelados a mano (íconos, centros comerciales, urbanizaciones y calles) están en
[lugares.md](lugares.md).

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
CI revisa el Python sin correrlo; en la máquina es `uvx ruff@0.17.8 check pipeline`.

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
| `avenues` | `config/region.json` → `buildings.avenues` → plantas que pisaban una calle, corregidas una por una con la foto. Antes salen las de `config/absent-buildings.json`: bloques que en la foto aérea no son un edificio, uno por punto (latitud, longitud y m²; solo sale la planta que contiene el punto si no mide más de `slack` veces ese tamaño) |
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

## Calles

El paso `roads` descarga de OSM (Overpass, con servidores alternos y caché) las ~45 mil vías de
la zona, los estacionamientos, las plazas peatonales y los cruces peatonales. Por cada parte del
mundo guarda los ejes con:

- **Ancho** según el tipo de vía (`config/region.json` → `roads.classes`), o `width`/`lanes` de
  OSM cuando existen; **carriles y sentido** para las líneas pintadas.
- **Material** (asfalto, hormigón, adoquín, tierra). Sale de la etiqueta `surface` de OSM cuando
  existe (~53 % de las vías). Si no, lo decide un clasificador de vecinos más cercanos, que
  combina el color de la foto a lo largo del eje con el material de las calles etiquetadas
  alrededor; acierta ~81 % en validación cruzada. Cuando duda, usa el material típico del tipo de
  vía. Cada calle guarda además su **tono**, más claro o más gastado según la foto.
- **Veredas** por lado, según las etiquetas `sidewalk*` de OSM o el ancho típico del tipo de vía.
- **Estacionamiento y veredas medidos contra las fachadas.** OSM casi nunca trae el ancho de la
  calzada ni si se estaciona, así que cada 6 m del eje se traza una recta de 25 m a cada lado
  hasta el edificio más cercano (~1 millón de rectas, ~7 s).
  - Donde cabe un carril de estacionamiento (2,2 m) más una vereda mínima, se agrega ese carril,
    según la probabilidad de la clase de vía.
  - En las cuadras de fachada continua, la vereda llega hasta la fachada.
  - En las avenidas de doble calzada, el lado del parterre queda sin estacionamiento ni vereda.
  - Las etiquetas `parking:*` y `sidewalk*` de OSM tienen prioridad.

  Todo en `config/region.json` → `roads.parking`.
- **Autos estacionados** en esos carriles (~263 mil, `parking.bin`):
  - uno cada 6,2 m, según la ocupación de su cuadra;
  - sin tapar cruces, pasos peatonales, entradas de garaje ni las puntas de la vía;
  - mirando hacia donde se circula por su lado;
  - cada puesto se prueba contra la calzada de todas las vías, con 30 cm de tolerancia, para que
    ningún auto quede sobre una calzada (`roads.parking.spots`).

  En la app (`src/world/parkedCars.ts`) se dibujan los que están a menos de 320 m, con los
  modelos y las pinturas del tráfico, y son obstáculos.
- **Intersecciones** entre vías pintadas, donde se cortan las líneas, y **cruces peatonales**
  (nodos `crossing` de OSM → pasos cebra).

En el cliente, un worker (`src/world/roadWorker.ts`) convierte cada parte en texturas de
**distancia con signo** de 1,25 m por texel: distancia al borde por material, distancia al eje,
posición a lo largo del eje, carriles, intersecciones y cruces. El shader del terreno reconstruye
bordes y líneas finas a cualquier zoom a partir de esas distancias, y a partir de ~400 m de la
cámara las funde con la foto. Colores, patrones (losas, adoquines, huellas en la tierra), líneas y
cebras se configuran en `config/game.json` → `roads`.

Límites: la geometría de OSM puede estar corrida 1-3 m respecto de la foto, y los anchos son
estimados. Los puentes no se pintan en el suelo; se construyen en 3D.

Lo que se ve de cerca sale de `config/pavement.json`: materiales con relieve (asfalto, losas de
hormigón, piedra en Las Peñas, cemento o baldosa en las veredas) y desgaste (remiendos, grietas,
aceite, tapas, tierra contra el bordillo, humedad). Cuánto se gasta cada calle depende del barrio, de
la jerarquía de la vía y de un azar fijo (`src/world/streetWear.ts`); todo se dibuja en el shader del
suelo, sin mallas nuevas. Los pasos cebra que OSM no trae se agregan en las esquinas claras, según el
barrio. Cerca, la foto satelital solo da el tono. En las laderas de `ground.hill.places`, lo que la foto
trae de los techos (blanco o azulado) se cambia por el tono del cerro.

**Callejones tapados** (paso `alleys`, `config/region.json` → `buildings.alleys`). Los contornos de edificios juntan a
veces las casas de los dos lados de un callejón en una sola planta. Donde no queda hueco para que se crucen dos autos,
la foto aérea dice si ahí hay calle: a lo largo de una calle la luz cambia poco y cada lado tiene un escalón seguido,
el alero; en una fila de techos cambia de casa en casa. Si la hay, la planta se recorta hasta el bordillo, y la que
juntaba dos filas queda en dos. Ningún edificio se borra, y se deja como está el que quedaría con una pared de menos
de 2 m de fondo o perdería más de la mitad. Los letreros se corren al muro nuevo. Repetirlo no cambia nada; después va
`npm run streets`.

Las sendas y escaleras no entran en esa regla: miden 2 o 3 m y la foto casi no las distingue. Las que importan se miden
a mano en la foto aérea y van en `buildings.alleys.open` (`line`, el eje; `wide`, de pared a pared): ahí se abre siempre,
y a la planta que las pisa le queda lo que quede. Su eje se corre al mismo sitio en `roads.moves`. Hoy, la escalinata
Diego Noboa y los callejones del cerro Santa Ana, para que se pueda subir a pie hasta el Faro.

**Dónde termina cada calzada** (`npm run streets` → `public/streets/fit.bin`; reglas en
`config/streets-fit.json`). Los anchos por clase a veces llegan hasta la pared: el script mide cada 5 m a
cuánto están las fachadas y angosta lo dibujado hasta que quepa una vereda (1,8 m; mínimo 1 m), sin bajar del
ancho mínimo de carril de su clase, corriendo la calzada hacia el lado libre y, si no alcanza, quitando el
estacionamiento. En las calles chicas, si las casas tapan el eje, la calzada va por el hueco libre de al lado
(`passage`), a la misma distancia de las dos paredes si no sobra lugar. La esquina que asoma entre dos medidas también
cuenta: ahí se mira el hueco cada medio metro (`every`), y la calzada se corre lo justo para que el medio de cada carril quede
a 1,1 m de la pared (`body`); entre dos medidas nunca se corre más de `swerve`. Si no hay hueco y la calle cruza una casa, el tráfico no pasa por ahí (`closed`). Los edificios no se mueven. De ese archivo leen todos (`src/world/streets/fit.ts`): el suelo,
el bordillo, las líneas, los carriles del tráfico, los peatones y los autos estacionados. Un tramo largo del
tráfico o de las veredas puede ir por varias calles: el archivo dice por cuál va en cada trecho (`legs`) y se pasa
de un ancho al otro en unos metros (`join`). **Hay que correrlo de nuevo si cambia `public/world`**; si no
coincide, el juego avisa en la consola y usa los anchos de los datos.

- **Calles que no siguen la regla** (`config/streets-fit.json`): `wallToWall`, un pasaje de cemento de pared a pared, sin
  vereda ni bordillo; `noTraffic`, las calles por donde no va el tráfico pero se pasa (los puestos de un mercado, un pasaje sin salida).
- **Una sola regla para plantar algo** (`StreetFit.spot`): dentro de la vereda, a 40 cm del bordillo, fuera de
  los pasos cebra, las esquinas y cualquier calzada; si no cabe, no va. La usan postes (y sus cables),
  semáforos, árboles, paradas y vendedores. El poste que queda lejos de toda calle, porque la suya se corrió o se
  angostó, va a la vereda nueva (`lostLamp`, hasta 9 m). El poste o el árbol que un carro tocaría sin
  salirse de su carril va más adentro de la vereda (`standing`, hasta 75 cm) o no va. Donde no hay una casa a 60 m
  (`lonely`), no hay autos estacionados: en pleno campo nadie deja el carro en la vía.
- **Un poste de dos brazos en el parterre** (`config/avenues/twin-lamps.json`): los datos le ponen a cada calzada
  su propio poste de un brazo, también en el parterre que comparten. En 25 avenidas donde una foto de Mapillary
  muestra uno solo con dos brazos, `world/streetLamps.ts` lo pone en el medio, a más de 30 cm de las dos calzadas, y
  quita el que sobra; su otra luz es una más de la lista, y por el parterre no van cables. La lista nombra cada poste
  por su lugar en `lamps.bin`: si al rehacer el mapa alguno cambia, ese vuelve a ser de un brazo.
- **Autos estacionados en su calle medida** (`pipeline/streets/fit_streets_parked.ts`): el carril de estacionamiento se
  cierra solo frente a la pared que estorba, no en toda la cuadra. El auto que ya no cabe en su puesto se corre
  hasta 6 m por la misma cuadra; si estorba al tráfico (con el ancho de un bus donde pasan buses), queda encima
  de otro, tapa una parada (`src/world/streets/stops.ts`) o pisa un paso cebra, no va.
- **Senderos.** OSM trae dibujadas muchas veredas y cruces como caminos aparte: donde van por la vereda de una calle
  o cruzan su calzada no se pintan, porque la calle ya los tiene.
- **Un material por pieza**: la ciudad se separa en manzanas y parterres, y cada uno es entero de baldosa,
  cemento, tierra o pasto, por lo que más se ve en la foto y por el barrio. Solo en los terrenos muy grandes
  decide la foto punto por punto.
- **Después de la lluvia** (Ajustes, apagado al empezar; `src/render/shading/rain.ts`): el piso mojado es más oscuro y
  más liso, y se hacen charcos donde ya está hundido o gastado, con la orilla empapada. No se dibuja nada otra vez:
  el charco refleja el cielo del mapa de entorno y la silueta de las fachadas que hay detrás, y de noche cada farol
  a la vista deja su franja larga hacia quien mira, con la fórmula del reflejo en el río. Qué faroles se ven y qué
  fachada tapa el cielo en cada rumbo lo dice `src/world/wetStreets.ts`, que en seco no hace nada. En computadora con
  WebGPU los charcos reflejan además lo que se ve en pantalla. Lo que está bajo un puente queda seco. Todo se ajusta
  en `config/pavement.json` → `rain`.

**Vereda levantada** (`src/world/curb.ts`): cerca de la cámara la vereda es una malla 14 cm más alta,
con la cara del bordillo y rebajes en los pasos cebra. En las esquinas el borde es la curva que
pinta el shader (`raise.corner`: radio por clase de vía, en `config/pavement.json`). Lo que se apoya en el suelo pregunta su altura
con `heightmap.ground(x, z)`; `heightmap.sample` es el terreno sin veredas. No sube en los lugares
modelados (tienen su propia vereda) ni al pie de los puentes.

- **Lo que hay en la vereda.** Los datos no traen basura, tachos, macetas ni arbolitos: el worker de calles
  propone los sitios según el barrio (`clutter` en su `style.json`) y `world/streetClutter.ts` descarta lo que cae en
  un edificio, un poste, un lugar modelado o al lado de un árbol real. Son cinco mallas instanciadas alrededor
  de la cámara; los árboles se dibujan con los demás. Los sumideros los pinta el shader, junto a las tapas.
- **Los cables.** `world/utilityPosts.ts` toma los faroles de los datos y agrega postes por regla donde faltan. En
  un parterre con postes de dos brazos no pone ninguno: la línea va por la otra vereda.
  `world/overheadWires.ts` tiende entre ellos los mazos, los cruces de esquina y las acometidas, con la densidad
  de cada barrio (`wires` en su `style.json`; donde falta, `config/overhead-wires.json`). Es una estimación hecha con fotos. Ningún tramo cruza un
  tablero a menos de `overDeck` (m por debajo y por encima de su calzada): ahí la línea se corta.
- **Paradas, puestos y letreros.** Los datos cargados no los traen: `world/streetCharacter.ts` los pone por regla
  desde la red de calles (`config/character.json`), pegados al bordillo y dejando paso. Son supuestos, con textos
  inventados; `character.places()` dice dónde va la gente.

## Parques y canchas

El paso `roads` descarga también ~1.800 parques y áreas verdes y ~1.270 canchas
(`config/region.json` → `grounds`). El worker de calles los rasteriza en dos texturas más por
parte:

- **Parques**: baldosas grandes con el tono de la foto donde no es verde, y pasto donde lo es.
- **Canchas**: cada una guarda su rectángulo orientado, y el shader pinta las líneas
  reglamentarias escaladas a su tamaño: fútbol, básquet, vóley y ecuavóley, tenis, o solo el
  contorno y la media cancha. El césped lleva franjas de corte. La superficie sale de la foto
  (`grounds.pitchPhoto`): césped, césped sintético, o piso pintado azul o turquesa; si la foto no lo dice, de
  `surface` de OSM. El paso `pitch_surfaces` la vuelve a decidir sin rehacer las calles.
- **Pisos de un parque**: `floors` en `pipeline/plans/planting/<parque>.json` (explanadas, paseos y ancho de los
  senderos) y el paso `park_floors`, después de `roads`, los pone en los chunks como un solo piso de adoquín.
  `floors.lawn` es el césped del resto del parque (clave `g` del chunk), seco donde la foto muestra tierra.

Configuración en `config/game.json` → `roads.parks`, `roads.pitches` y `terrain.ground`.

## Edificios

**Alturas.** El percentil 75 del raster de Open Buildings dentro de cada huella es lo que mejor
calza con los pisos de OSM en Guayaquil (error típico ~2,8 m, sin sesgo). Las torres de más de
~60 m quedan más bajas que en la realidad cuando OSM no trae su altura. Los colores de fachada se
generan: ninguna fuente abierta los tiene.

**Edificios faltantes.** Las huellas de Overture omiten sobre todo galpones grandes (de hasta
5 ha) y casas nuevas. El paso `buildings` compara el mapa de presencia de Open Buildings 2.5D con
las huellas y vectoriza cada mancha sin huella: ~25 mil edificios, ~10 km². Cada una se recorta
contra las huellas vecinas y se regulariza a rectángulo cuando corresponde
(`config/region.json` → `buildings.fill`).

**Galpones.** Las huellas grandes y bajas (≥ 2000 m², ≤ 20 m) se dibujan como galpón: lámina con
nervios, zócalo, franja alta de ventanas y portones enrollables.

**Contornos que no son un edificio.** Algunas huellas de Overture son el contorno de una
manzana, de un patio o de un barrio entero. Si dentro Open Buildings detecta varios techos
separados y ninguno ocupa más de la mitad, la huella se descarta y esos techos entran como
edificios propios: 190 huellas, 2,27 km² (`buildings.outline`).

**Casas escalonadas en las laderas.** En los cerros, una huella suele cubrir varias casas que
suben por la pendiente. Donde el suelo bajo una huella sube más de 3,5 m, se le ajusta un plano a
la ladera y se corta en terrazas a lo largo de la pendiente y en casas de ~7 m de frente a lo
largo de las curvas de nivel, desfasadas fila a fila. Cada pieza toma su propia altura de Open
Buildings: 5 831 huellas partidas en 36 517 casas (`buildings.terrace`).

**Huellas superpuestas.** Cuando dos huellas comparten un tramo de pared, las dos paredes quedan
en el mismo plano y se pelean la profundidad. A cada huella se le resta lo que ocupan las de techo
más alto que la pisan (a igual techo gana la de más área), sobre la misma grilla de 10 cm con que
se guardan los contornos. Así:
- la silueta de la ciudad no cambia;
- el edificio bajo contenido en otro desaparece;
- el podio de una torre queda como un anillo alrededor.

Se recortan 48 530 huellas y se quitan 83; no queda ningún par con pared compartida
(`buildings.overlaps`).

## Techos

El paso `roofs` analiza cada edificio con forma de casa: rectangular, de hasta ~3 pisos, entre 25
y 450 m². Toma el color de la foto en el centro del techo. Si es teja (tono rojo-naranja con
saturación suficiente), le asigna techo inclinado; si no, losa plana. Resultan ~44 mil techos de
teja de ~515 mil edificios, con variaciones fieles a la foto: ~50 % de teja en las ciudadelas de
Durán, ~7 % en el Suburbio y ~1 % en el Guasmo.

- **Teja**: a dos o cuatro aguas, con la cumbrera a lo largo del lado largo, pendiente de 18° a
  30° y alero con canto. La altura medida queda a media agua. Se puede caminar y aterrizar sobre
  las aguas.
- **Losa**: con tanque de agua (negro, azul o blanco) en ~la mitad de las casas bajas.
- **Color**: el de la foto satelital. De las fotos de chapa y de teja se usa solo el claro y oscuro, con
  un tope para las vetas más limpias (`buildings.relief.sheet.brightest`): divididas por su color medio, que
  casi no tiene azul, salían celestes y amarillas.

Reconocimiento en `config/region.json` → `buildings.roofs`; alero y tanques en
`config/buildings.json`. Si se rehace `buildings`, hay que rehacer `roofs`.

## Fachadas

Todas las fachadas salen de un solo shader, sin texturas. Cada edificio elige su estilo con una
semilla propia.

- **Ventanas** con marco, repisa y un **cuarto detrás** (paredes, piso y cortinas, con
  profundidad simulada que se mueve con la cámara), rejas en los pisos bajos, aires
  acondicionados y manchas de humedad bajo las repisas y desde el pretil.
- **Locales donde hay negocios** (paso `shops`). Son los ~10 mil negocios de calle de Overture
  Places: farmacias, tiendas, comida, bancos, ferreterías, talleres; sin oficinas, colegios ni
  iglesias.
  - Cada negocio va al edificio que lo contiene o al que tiene a menos de 8 m, con el letrero en
    el muro que da a la calle.
  - El letrero lleva su nombre real, de hasta 20 letras. Se prefiere la marca y se quitan la
    sucursal y el centro comercial: "Pizza Hut Vergeles" → PIZZA HUT.
  - Por dentro, cada tipo tiene lo suyo: mostrador y cruz verde en la farmacia, mesas y menú en la
    comida, maniquíes y percheros en la ropa, llantas y un carro en el taller. Es un cuarto con hasta
    cuatro planos de siluetas adelante, que se corren al caminar, sin dibujos adicionales. Cada local
    cambia colores, orden y profundidad; alguno tiene la cortina abajo o a medio subir. Se arma en
    `buildings.facade.shops.interiors`: siluetas, paletas y la distribución de cada tipo.
  - El letrero puede ser un tablero, una caja de luz, una lona, estar pintado en la pared o ir en la
    cenefa de un toldo (`shops.signs`, con el peso de cada uno). Las letras salen de dos tipografías
    libres guardadas como distancias al borde: `uv run pipeline/textures/build_letters.py` las vuelve a armar.
  - Una cadena lleva el mismo color en todas sus sucursales.
- **Calles comerciales**: donde hay muchos negocios juntos (≥ 5 edificios con negocios y ≥ 15 %
  de los edificios en 110 m, o ≥ 3 en 90 m de la misma calle), toda la planta baja son locales.
  Los que Overture no tiene llevan una palabra genérica de los tipos más comunes alrededor
  (FARMACIA, CEVICHERIA, BAZAR, VIVERES…). Fuera de esas zonas, el local ocupa solo su tramo de
  muro. De lejos, las letras se funden en su tono promedio.
- **Horarios**: de noche, cada local abre o cierra según el horario típico de su tipo (bancos
  hasta las 17 h, tiendas hasta las 20 h, bares hasta la madrugada, algunas farmacias 24 h).
- **Datos por parte**: cada parte del mundo trae en su JSON las listas `s` (edificios y negocios)
  y `sn` (nombres). El worker arma una tabla RGBA16UI de 256 de ancho por parte (~11 KB en el
  centro), y el número de registro viaja en `aFacade.w`, sin draws ni atributos adicionales.
- **Portales** en el centro, dentro de `portales.polygon`: casi todos los edificios de más de un
  piso tienen la planta baja como galería techada. Tienen columnas, el corredor con su piso de
  baldosa, el cielo raso con una lámpara por vano y los locales al fondo, todo con profundidad
  simulada. De noche cada lámpara alumbra el piso, los locales y el cielo raso.
- **Torres de vidrio**: muro cortina con parteluces, antepecho en cada losa y oficinas detrás.

Configuración en `config/buildings.json` → `facade` (portales en
`buildings.facade.portales`; tipos de local en `buildings.facade.shops.kinds`) y en
`config/region.json` → `shops`.

**Fachadas con foto.** En una zona de prueba (la calle Aguirre y la Av. Quito) algunos edificios
llevan en los pisos altos la foto real de su fachada, armada con panorámicas de Mapillary, y de ella
salen también su alto y el color de sus muros. La planta baja sigue siendo el portal en 3D. Todas las
de una zona son un solo dibujo con una sola textura (`src/world/photoFacades.ts`), que se baja al
acercarse. Solo entran las que pasan las medidas de calidad y alguien aprobó mirándolas; las demás
quedan con la fachada generada. Cómo se hacen: `references/facades.md` de la skill `model-place`.
Las texturas y sus fuentes están en `public/facades/` (CC BY-SA 4.0); configuración en
`config/game.json` → `facades`.

**Edificios con volumen.** En la misma zona de prueba (`buildings.relief.areas`) los edificios dejan
de ser cajas pintadas: el portal es un corredor por el que se camina, con sus columnas; hay balcones
que salen y balcones hundidos, ventanas metidas en el muro con alféizar y marco, bandas, aleros,
aires, rejas, pretil, casa de la escalera y tanque.

- **Con reglas.** Un edificio sin foto elige un estilo de `styles` (balcones, cintas, marcos,
  retícula, sencilla) y de ahí sus medidas, siempre con su semilla. Cada muro se clasifica según lo
  que tiene delante: a la calle, a un patio (pocas ventanas) o pegado al vecino (sin ventanas, con
  bloque o ladrillo a la vista). Para saberlo, el tramo también lee las huellas de sus vecinos.
- **Con foto.** Lo que sale o se hunde se marcó sobre la foto (`facades[].relief` en
  `config/facades/<zona>.json`), y la foto se reparte sobre esas piezas. Las profundidades son
  estimadas; lo dudoso queda plano.
- **Una sola fuente.** `world/relief/compose.ts` decide cada vano una vez y lo deja escrito en una
  tabla por tramo. La geometría sale de esa decisión y el shader lee la tabla: una ventana está en el
  mismo lugar para los dos.
- **De cerca y de lejos.** Lo que da silueta está siempre, en una malla por tramo. El detalle fino
  se arma por celdas de 60 m a menos de 130 m, nace pegado al muro y crece entre 105 y 55 m: no
  aparece de golpe.
- **Colisiones.** El portal está abierto hasta su cielo raso; atajan las columnas y el muro del fondo.
- **Luz bajo el portal.** De día le llega poco cielo, pero mucha calle: lo que devuelven el suelo y las
  fachadas de enfrente al sol se suma aparte, según cuánto de ellos ve cada parte (`relief.bounce.street`).
  De noche no cambia nada.

**Estilos por barrio.** `config/districts/<barrio>/style.json` dice cómo se construye en cada barrio: alto de piso,
colores, desgaste, acabados, remates, balcones, ventanas, rejas y frente del lote. `config/districts.json` tiene lo
que vale para todos. Los junta `src/world/districtFiles.ts` y los usa `src/world/relief/districts.ts`.

- **De dónde salen.** De 484 edificios contados a mano en fotos de Mapillary de siete barrios: Centro,
  Urdesa, Alborada, Suburbio, Guasmo, Las Peñas y Sauces. Los rangos van del 10 % más bajo al 10 % más
  alto. Un dato visto en menos de 15 edificios pesa n/15 y el resto sale del barrio medido más
  parecido (`notes` dice cuáles). Las Peñas conserva la paleta que ya tenía.
- **Remates y portales.** El zinc y la teja conservan su parte contada; el antepecho y el alero se
  reparten el resto. La parte de portales y vuelos se cuenta sobre los edificios de 2 pisos o más.
- **Sin medir.** El color del zócalo sale de los segundos colores oscuros del barrio, y `blocks`
  (el peso de cada estilo de varios pisos) es una estimación. `gated` es un estilo general de
  urbanización, también supuesto.
- **Dónde va cada uno.** Cada entrada de `areas` une zonas de `zones.json` con un estilo y dice si se
  midió ahí (`measured`) o se supuso por parecido (`assumed`, con su `why`). Donde OSM no tiene
  límite hay un polígono a mano, en el mismo marco local, con su fuente. Gana la zona más chica que
  contiene al edificio.
- **Límites sin raya.** Cada edificio busca su barrio desde un punto corrido al azar hasta `blend`
  metros, así que cerca de un límite se mezclan casas de los dos lados. Una zona `background` (la
  que también cubre ríos y campo) no toma edificios de las demás.
- **Color.** Cada edificio saca el suyo según los pesos y lo varía un poco en claridad y calidez; el
  desgaste lo acerca al polvo (`wall`).

**Casas que se reconocen.** `config/districts/<barrio>/fronts.json` cambia una casa por su planta (`ring`): encima del estilo de su
barrio, lo que se vio en una foto (`source` dice cuál y de qué fecha; lo que no se ve se dice que es supuesto).

- **Muros medidos** (`faces`): cada muro por hacia dónde mira (`turn`), con sus vanos planta por planta en metros
  (`rows`). La tabla lleva un vano por crujía y todas miden igual; si no se dice cuántas son (`bays`), se buscan las que
  menos corren los vanos. Los demás muros de esa casa quedan como los de un patio.
- **Lo pegado al muro** (`pieces`): cajas y paños pintados, que van con el volumen, y rejas, remiendos y humedad, que
  solo existen de cerca.

`npm run check:districts` revisa la config, cuenta los edificios por barrio y compara los colores
obtenidos con los medidos.

## Estadios

Las huellas de un estadio son sus tribunas. El paso `buildings` toma cada `leisure=stadium` de
OSM con su cancha y rehace las tribunas **fila por fila**: franjas de 0,85 m de fondo que siguen
el contorno de la cancha, la primera a 2,2 m sobre el césped, hasta la altura medida de la
tribuna. Se dibujan en hormigón con la nariz de cada grada marcada y los **asientos con el color
real** sacado de la foto. Así se construyen el Monumental, el Capwell, el Modelo Alberto Spencer,
el Christian Benítez, el Pablo Sandiford y la Plaza de Toros: 46 huellas, 613 filas
(`config/region.json` → `buildings.stadiums`; `config/buildings.json` → `stands`).

## Árboles

El paso `trees` descarga el mapa de altura de copas de Meta/WRI v2 (1,2 m por píxel, imágenes de
2011-2019). Busca las copas como máximos locales, con una ventana que crece con la altura, y
reparte el área de copa entre ellas para dar el radio. Se descartan las copas que caen en el
agua, en un edificio o sobre una superficie que hoy la foto muestra despejada. Los troncos sobre
la calzada se corren al borde de la calle. Resultan ~600 mil árboles con alturas reales (mediana
~11 m, máximo 35 m).

**Parques y plazas.** Ese mapa es viejo y los parques nuevos o replantados salían casi vacíos. El paso
`park_trees` (corre al final de `trees`, o solo) los completa en todos los parques, plazas y jardines
de OSM con los que se ven en la foto satelital de hoy: manchas verdes más oscuras que lo claro de su
alrededor. La mancha da el lugar y la copa; el alto sale de la copa, con la relación que tienen los
árboles medidos de la ciudad. No toca las zonas que se plantan aparte ni los de `photo.skip`. Van al
final del archivo de cada chunk, después de los del mapa de copas, porque `config/streets-fit.json`
nombra a esos por su número. Son ~58 mil más; ajustes en `config/region.json` → `trees.photo`. A más de
`farSmall.distance` m no se dibujan los de menos de `farSmall.height` m.

```bash
uv run pipeline/build_world.py --steps park_trees
```

Cada copa es una masa de hojas con bultos: perfil más lleno que una elipse, base más plana y
pliegues oscuros. Las hojas salen de un ruido 3D en metros del mundo (una textura de 32³) que
varía el color y la luz. La base es más oscura, y la luz del sol atraviesa las hojas. De lejos,
el detalle se funde para que no centellee.

A menos de 110 m de la cámara, las copas tienen más caras y el tronco se abre en ramas, en una
sola malla que se rearma cada 5 m de movimiento. Más lejos se usan las mallas de cada parte, que
también proyectan las sombras. En la vista más cargada, el shader de hojas cuesta ~0,4 ms por
capa de copas a resolución 2×, y las sombras de todos los árboles ~0,35 ms. Configuración en
`config/trees.json`.

### Plantas del malecón

El Malecón 2000 y Puerto Santa Ana tienen sus propias plantas (`src/world/grounds/plants/`), con
unas 30 especies reconocibles: samán, caucho, almendro, neem, guayacán, palmas (real, Washington,
azul, de coco, de Manila), croto, ixora, ginger, papiro, setos… Cada especie de
`config/plants.json` es una lista de partes (copa con su madera, palma, mata, hojas largas, tallos,
maceta). Un worker pinta todas las hojas en una sola textura, arma cada especie de cerca y de lejos
y junta las de lejos en una malla por cuadro de 160 m, que se acorta con la distancia. De cerca se
repite una malla por especie, y cada tarjeta de hojas cambia de una versión a la otra según su
propia distancia, sin saltos. La hierba de los pies solo existe a unos 11 m de la cámara y donde
el piso es césped. Los troncos y los maceteros no dejan pasar; las matas sí.

Dónde va cada planta está en `config/grounds/plants/<zona>.json`, que se genera:

```bash
uv run pipeline/plans/plant_grounds.py malecon
uv run pipeline/plans/plant_grounds.py puerto-santa-ana
uv run pipeline/plans/plant_grounds.py samanes
uv run pipeline/plans/plan_seminario.py && uv run pipeline/plans/plant_grounds.py seminario
```

En el Parque Samanes el suelo propio son las tres lagunas y los paseos de la entrada sur; lo arma
`pipeline/build_samanes.py` con el agua de OSM y las medidas de `pipeline/plans/planting/samanes.json`.
Ahí las plantas son solo las que se ven en la foto (`data`), con su copa y su alto. También están ahí la
plaza redonda del estadio (`plazas`) y las huellas de los datos que se quitan (`clear`, `clearHouses`, `clearPitches`).
La pista de atletismo (`tracks`), el auditorio de la concha (`bowls`), el canal (`canals`) y las zonas sin cables de la calle (`wireless`)
también salen de ese archivo.
El matorral del norte del parque sale de `trees.photo.thickets` (`config/region.json`), en el paso `park_trees`.
En los archivos de árboles, un radio negativo es una mata: copa desde el suelo, sin tronco.

El script lee los niveles de la zona y las reglas de `pipeline/plans/planting/` (qué lleva cada jardín:
mezcla de árboles, macizos, setos, hileras, macetas). Los árboles que vio el satélite conservan su
lugar, su alto y su copa; la especie es una estimación. Nada cae en escaleras, agua, calles,
edificios ni bajo los puentes, y las ramas quedan altas sobre las pasarelas. Si cambian los niveles, hay que volver a correrlo.

El **Parque Seminario** es otro suelo propio con las mismas piezas y especies. Su plano (jardines, caminos,
pileta, reja, faroles y bancas) lo dibuja `pipeline/plans/plan_seminario.py` en el marco de las calles.
Las iguanas, las tortugas de la pileta, las raíces de los ceibos, los arquitos de los jardines y el herraje de la reja los reparte después `pipeline/plans/place_seminario.py`
(tipo `scatter`, `world/scatter.ts`: formas repetidas con instancias), con las ramas bajas que encuentra
`pipeline/plans/build_perches.ts`. Bajo sus copas pasan claros de sol y rebota más luz que en el resto: `config/plants.json` →
`look.grove`.

## Puentes y malecones

El paso `bridges` construye en 3D las ~600 vías de OSM marcadas como puente: ~380 vehiculares
(el Puente de la Unidad Nacional, los pasos elevados), ~190 peatonales y ~30 escalinatas. Cada
una tiene:
- su tablero, con un perfil de altura que sube por rampas desde el suelo y respeta el gálibo
  sobre el agua;
- el asfalto del tablero, con el mismo desgaste que la calle de donde viene (manchas, aceite, huella de llantas, pintura gastada y tierra al
  pie del borde), la raya amarilla a la izquierda en los de un solo sentido y sus juntas de dilatación, en línea con las de la barrera (`deckSurface`, en `src/render/shading/deck.ts`; cuánto,
  qué tan oscuro y cada cuánto, en `deck` de `config/pavement.json`);
- pilas, con los chorreados del agua; un puente concreto puede llevar las suyas (`bridges.piers.own`: cada cuánto, a qué distancia del eje,
  la viga que las une y el color);
- en los vehiculares, la losa que vuela y las vigas de abajo con sus diafragmas, sin más triángulos que la caja del tablero: el shader sigue
  la mirada hacia adentro hasta la pieza que toca (`underside`, en `src/render/shading/deck.ts`; medidas en `bridges.girders`);
- barandas o muretes según el tipo; un puente concreto puede llevar la suya, como en su foto, en el borde o encima de la barrera, y de un
  solo lado si hace falta (`railings`, en `config/bridges.json`; con `edges`, el borde de cada lado,
  de punta a punta, también donde las dos calzadas de un puente se tocan; con `place`, se abre donde sigue el piso de un lugar, `opens`;
  con `post.bent`, el poste es una lámina que se quiebra, y `out` corre cada tubo hacia afuera);
- en los pasos peatonales que tienen foto, lo que llevan encima (`bridges.canopies`, un modelo por paso, en `world/canopies.ts`): marcos o arcos
  cada tanto, diagonales, techo de policarbonato que deja pasar la luz, panel del costado y mástiles de luz; solo en lo que va a nivel
  (con `ramps`, también en lo que sube). El color de su baranda va en `bridges.railings.own`, `metal`, y la columna que queda junto a los
  carros lleva el pie a franjas (`bridges.piers.feet`);
- letreros verdes de tránsito (`config/boards.json`, armados en `world/overheadBoards.ts`), colgados del costado del tablero (`hung`) o en un
  pórtico de celosía sobre la calle (`gantries`). El costado y el alto los da el tablero más cercano a `at`, así que siguen al mapa. Cada
  texto, flecha y color está leído en una foto de kaart_2 en Mapillary (abril de 2023, CC BY-SA 4.0);
- postes de luz de acero, con la punta curva; donde la foto los tiene, cuadrados y con el tubo quebrado (`bridges.bentLamps`; formas en
  `world/lampPoles.ts`). Un poste o una palma de la calle de abajo que atravesaría el tablero no se pone (`pierced`, en `world/bridges.ts`).

Se caminan, se manejan y el tráfico pasa por encima.

El paso `overpasses` (`pipeline/overpasses.py`) mira todos los tableros juntos con la red de calles:
- la rampa baja al 7 % (9 % como tope) y termina antes de la primera esquina si le alcanza;
- con ella suben solo los ramales y las avenidas que de verdad desembocan en el puente. Una calle de
  barrio sube 1 m como máximo por este paso (las que ya subían más con el puente de antes no suben más
  que entonces); si necesita más, termina antes de la rampa y deja de tocarla. Mientras
  va a menos de `bareUnder` m no lleva muros, para que se pueda doblar en la esquina;
- los quiebres de pendiente se redondean (`round`) sin perder el gálibo ni pasar la pendiente tope;
- `keep` son los tableros que ni entran a la cuenta: con un punto suyo en la lista, el tablero se queda como
  lo dejó el paso `bridges`, con sus rampas (donde la única bajada levantaría más una calle de barrio, y
  junto a la boca de un túnel);
- la calle que corre pegada a la rampa se aparta; si no cabe y le quedan menos de `shift.closeUnder` m
  libres, ese pedazo se cierra: se sigue viendo, pero el tráfico no entra (0 carriles);
- `slides` corre un cruce entero (tableros, calles, tráfico, veredas y postes) que OSM dibuja a un lado de donde está en la
  foto aérea;
- `raised` son los viaductos que no cruzan ninguna calle del mapa y por eso quedarían a ras: la foto da el alto de su piso en
  unos puntos del eje (`line`: x, z, y) y entre ellos va recto; con `solid`, el primer y el último
  tramo van sobre un muro. Son alturas del juego: si cambia el suelo de abajo, hay que corregirlas;
- `groundStreets` y `steepTips` son puntos del mapa: la calle que se queda en el suelo aunque parezca
  seguir a la rampa, y la punta que baja más empinada porque del otro lado hay una calle de barrio;
- cada tablero, también el que está apagado en `switch`, lleva en `under` las calzadas que le pasan por debajo, y `src/world/bridges.ts` corre sus
  pilas para que ninguna caiga en un carril. Los postes de la calle que estorban también se corren;
- la punta de cada rampa baja hasta el piso (`landTip`): un escalón de pocos centímetros ahí hace saltar al carro;
- cada calle cortada tiene que conservar su salida: si queda sin salida, se une a la calle vecina que va en el
  mismo sentido (`join`: hasta `reach` m, con un giro de `maxAngleDeg` como mucho) o, si no hay ninguna, ese pedazo se cierra;
- un borde se abre solo donde del otro lado hay piso a menos de `openFloor` m: nunca al vacío;
- la baranda que queda metida bajo otro tablero hasta `openFloor` m más alto también se abre: si no, asoma como un murito
  en medio del carril donde dos tableros se juntan;
- donde una rampa se une a otro tablero, el valle entre los dos se rellena para que el carro no baje y vuelva a subir;
- el paso peatonal que termina en medio de una calle que ahora sube se recorta (`walkways.trim`: hasta esos metros) o se
  corre a la vereda (`walkways.max`);
- entre dos calzadas seguidas (`walkways.hold`: hasta esos metros) el piso del paso peatonal va recto: no baja a la plaza
  del medio para volver a subir;
- la vereda que corre junto a un tablero queda por fuera de su muro (`walkways.inside`, `level`, `beside`), no encima;
- donde empieza esa vereda, el borde de la calzada se abre para entrar a pie (`gate`: ancho del paso, a cuánto del borde pasa el eje y
  hasta dónde se busca desde la punta); sin eso quedaba cerrada por las dos puntas. `gate.skip` son los puentes con baranda propia;
- `ground` son los puentes de OSM que en la foto son una calle de barrio a nivel: el tablero se quita y la calle se dibuja
  como la que pasa por `like` (o queda la del suelo, si OSM también la trae);
- los carros estacionados que quedarían dentro de una rampa o bajo un tablero donde no caben se quitan (`parked`);
- la punta de los muros de una rampa lleva franjas amarillas y negras gastadas: son pintura del juego, no del mapa
  (`config/bridges.json` → `paint`; `paintedTips` en `src/world/bridges.ts` y `edgePaint` en `src/render/shading/deck.ts`);
- cada tramo del tablero lleva su dato `open` (1 = borde izquierdo abierto, 2 = derecho, 4 = cubierto
  por otro tablero, 8 = entrada a pie), el mismo para el dibujo y para el choque.

**Interruptor por puente** (`bridges.overpass.switch` en `config/region.json`). El paso calcula la ciudad entera y
parte lo que cambió en zonas que no se tocan (más de `gap` m entre una y otra): tableros, rampas, calles que se
corren, cortes, esquinas separadas, postes, carros estacionados y pasos peatonales de un mismo lugar. Solo entran las
zonas que tienen un punto en `on`; las de `off` (con su motivo en `why`) y las que no están en ninguna lista salen
igual que antes del paso, byte por byte. Lo que entra lleva `fitted` en `bridges.json`, y las reglas nuevas del choque valen
solo para eso. La cuenta queda guardada en la caché, así que prender o apagar uno tarda segundos; hay que partir de
`roads`, `traffic`, `walks`, `lamps` y `parking` sin tocar. `overpass-zones.json`, en la caché, dice qué trae cada zona.
`edges` pone el borde de cada lado de un tablero prendido (`barrier`, `railing` o `none`, [izquierda, derecha] según el
sentido del eje) donde la foto no tiene el muro de siempre: cada punto va sobre el eje de su tablero.

Las medidas están en `config/region.json` → `bridges.overpass`. Al terminar hay que correr `npm run streets`:
las calles y los carros estacionados que se movieron cambian el ajuste de las calzadas.

Los **malecones** (Malecón 2000, Puerto Santa Ana, Malecón del Salado, Jardines del Malecón,
Malecón Eloy Alfaro y Malecón del Guasmo) salen del borde real del agua junto a los paseos de
OSM. Cada uno es un muelle a la altura de la orilla, con baranda del lado del río, postes LED y
una hilera de palmeras que se mecen con la brisa. Configuración en `config/region.json` →
`bridges` (incluido `quays`), `config/bridges.json` y `config/game.json` → `palms`.

**Lo que se levanta sobre los suelos propios** (`world/grounds/structures/`): barandas, pasarelas, techos
abiertos, faroles y mobiliario del Malecón 2000 y Puerto Santa Ana. Las formas y los colores están en
`config/grounds/structures/kit.json`; dónde va cada pieza, en el archivo de su zona
(`malecon.json`, `puerto-santa-ana.json`, `samanes.json`): `bridges` (forma, ancho y baranda de cada puente), `rails` y
`openings` (barandas que el plano no trae y sus aberturas), `retype` (cambia el tipo de una del plano), `roofs`,
`runs` (filas de faroles o bancas a lo largo de una línea) y `spots` (piezas sueltas). Las barandas y los ejes de
los puentes salen de `config/grounds/zones/`. Lo fino son barras repetidas que nunca bajan de un píxel de ancho:
de lejos se apagan en vez de titilar. Se camina por encima y por debajo de los puentes, las barandas cierran el
paso y los faroles entran al alumbrado público. En la zona, `quiet` es a cuántos metros de sus suelos los
edificios de la ciudad van sin tiendas ni letreros de barrio.

**Estadios** (`world/grounds/structures/stands.ts`): cada tribuna es una entrada de `stands` en el archivo de su
zona, con sus medidas en metros: la primera fila de punta a punta (`front`), los bloques de gradería, los
volúmenes laterales (`solids`), las bocas (`doors`), los paños de la fachada (`panels`) y el techo con sus
marcos y mástiles (`roof`). Los colores y las secciones comunes están en `config/grounds/stands.json`, y las
torres de luz van en `floodlights` (con `light`, encendidas de noche); lo que tiran a su cancha,
en `beams`. La tribuna de los datos se quita con un contorno en `clear` de la zona.
Hoy lo usa el estadio Christian Benítez.

**Postes del Parque Samanes**: cada camino es una fila de `runs` con su vía de OSM (`way`, `line`), la separación
(`every`), el lado (`side`; `alternate`, uno de cada tantos al otro lado) y el alto (`pathPole`, 6 m; `tallPole`, 10 m). La separación, el
lado y el alto salen de la tesis de Beltrán y Burgos (ESPOL, 2025); el lugar exacto de cada poste es una regla, no un dato.
`dodge` corre los que tropiezan con un tronco, una cancha, un cruce u otro farol. Al este, `highPole` (12 m) en lugares
supuestos.

**Estadios enteros** (`world/grounds/structures/stadium.ts`): el Monumental, el George Capwell, el Modelo y el
Pablo Sandiford, y también la plaza de toros de Durán, salen del mismo armador, cada uno con sus medidas en `config/grounds/structures/estadio-*.json` → `stadiums`. Todo se da en el marco
de la cancha (`at`, `turn`, metros y alturas sobre ella): graderías entre dos líneas (`tiers`), pisos de palcos o de
fachada (`levels`), techos, muros, volúmenes, celosías y pistas pintadas. Una línea es de vértices o un tramo de óvalo
(`ring`, `arc`). De lejos se ve un volumen simple que sale de las mismas medidas; el detalle se arma a `reach` m y se
muestra a `near` m (`config/grounds/stands.json`). En `config/grounds/zones/estadio-*.json`, `clear` quita la tribuna de
los datos y `even` empareja el relieve bajo la cancha. Se sube a pie por las escaleras (`aisles`, `stairs`).
Los parqueaderos de una zona van en `bays` (filas de puestos pintados) y `cars` (los autos de esos puestos).
Los portales y muros rectos van en `blocks`: volúmenes (`boxes`) y letras de bulto (`signs`), con los trazos de
cada letra en `config/grounds/letters.json`. Con `clad`, un volumen va enchapado con losas de varios tonos; `tiles` son
cuadros de color pegados a su cara.
Otras formas del mismo archivo: `fences` (cercas de malla), `shells` (concha acústica), `domes` (edificio de techo
abovedado), `sheds` (naves y casas de techo a dos o cuatro aguas, con linterna, vanos y portal), `podiums` (edificio
bajo con portal, techo de terraza, escaleras y pilotes hacia el agua), `sails` (velas de tela tensada con sus mástiles y cables; los muebles de una terraza van en `pieces` de su podio: las mesas chocan desde el inicio, pero se arman a `draw.tables.reach` m; `glows` son luces cálidas de noche), `fans` (bancas en abanico), `tracks` (pista pintada sobre el suelo), `mats` (pisos de juegos) y `rafts` (plantas flotantes).

**Las piletas de la entrada a La Puntilla** (las dos rotondas bajo el paso elevado) las escribe `pipeline/plans/plan_puntilla.py` en
`config/grounds/zones/entrada-puntilla.json`. Los datos traen toda agua al nivel del río: el paso `terrain` baja el relieve
ahí a −4 m, y una pileta tierra adentro queda como un hoyo. `even` lo empareja y la pileta lleva su propia agua; qué agua va
sobre cada fondo lo dice `config/grounds/ponds.json` (`floors`). A las otras lagunas del mapa todavía les pasa.

La **Catedral Metropolitana** es del tipo `cathedral` (`world/cathedral.ts`): pórtico, torres, rosetón, nave y
cimborrio con sus medidas y colores en `config/sites/catedral-metropolitana.json`, armados con las piezas góticas de
`world/gothic.ts`. Frente a sus puertas no se estaciona (`config/game.json` → `parking.none`) ni cruzan cables
(`overheadWires.bare`).

La **Plaza Rocafuerte** (piso, bolardos y taza de la pileta) es de la iglesia de San Francisco, en `config/monuments.json`; sus
maceteros, bancas, faroles y el monumento los dibuja `pipeline/plans/plan_rocafuerte.py` en `config/sites/plaza-rocafuerte.json`.

**Los edificios del Malecón 2000** son del tipo `pavilion` (`world/pavilion.ts`): torres mirador, clubes, galerías,
museo, cine, quioscos, las letras GUAYAQUIL y el monumento a Olmedo. Cada grupo es un archivo de `config/sites/`
(`malecon-*.json`, `palacio-cristal.json`, `torre-morisca.json`) con sus materiales y, por edificio, una lista de
piezas en metros: muros con vanos, losas, barandas, escaleras, techos, chapas caladas, hierro forjado, lonas y letras
(`world/pavilionFormat.ts` dice qué lleva cada una). Con `replaces`, el puente peatonal de los datos que pasa por ese
punto no se arma; con `posts`, el poste de luz de un puente lo dibuja el lugar a su modo y su luz sigue siendo la de los
datos; con `opens`, un puente peatonal queda sin borde en ese contorno, para salir de él a un piso del lugar. Así se
hicieron el del arco del Malecón del Salado y los balcones del Velero (el `build.py` de cada carpeta de `config/sites/`
escribe su archivo). Lo que no se pudo confirmar con una foto dice por qué en
`candidate`. Las letras salen de `pipeline/textures/build_glyphs.py` (`config/glyphs.json`) y los bronces de Olmedo, de
`pipeline/sculpture/build_olmedo.ts` (`config/sites/figures/`).

**Las paradas de la Metrovía del parterre** (`config/sites/paradas-metrovia.json`, tipo `stops` en `monuments.list`)
son un solo modelo repetido: el archivo trae las medidas del modelo y, por parada, el sitio, el giro, el largo y el
ancho del techo, y los bloques de los datos que reemplaza. `world/busStops.ts` arma con eso el pabellón de cada una:
los marcos, las puertas y las linternas se reparten según el largo. Donde la calle tiene pendiente, `ramp` da el
largo de la rampa y el alto del suelo en su punta, para que ni quede en el aire ni se entierre. La rampa sale por
la punta de atrás del giro; con `ramps: 2`, por las dos. `awning` (−1 atrás, 1 adelante) pone sobre ella el toldo azul.

## Horizonte lejano

El paso `skyline` agrupa los edificios de más de 9 m de toda la ciudad (~30 mil) en 44 grupos, que
se ven desde lejos: en un vuelo o desde la otra orilla. Usan el mismo material que los edificios
cercanos, para que no haya saltos al acercarse, y se ocultan en cada parte donde ya cargó el
detalle.

## Noche

- **Alumbrado público**: ~112 mil postes a lo largo de las calles reales, con sodio naranja y LED
  blanco en las avenidas nuevas, más los de puentes y malecones. Un worker pinta la luz que cae
  al suelo en un mapa fino alrededor de la cámara y en otro grueso de toda la ciudad. Muros,
  árboles, carros y personajes reciben esa luz, y de lejos cada luminaria es un punto de luz.
- **Ventanas encendidas**, vitrinas y letreros, el resplandor de la ciudad en el cielo y las
  nubes, la luna y las estrellas.
- **Reflejos en el río**: cada luminaria cerca del agua deja una columna de luz sobre las olas,
  estirada hacia quien mira. Usa un modelo físico del destello, con Fresnel, y se rompe en las
  mismas olas que se ven en el agua. Configuración en `config/water.json` → `glints`.
- Faros y luces de freno de los vehículos.

## Agua

El río es opaco: no hay transparencia, y casi todo sale de texturas que el juego arma al cargar
(`src/world/waterMaps.ts`), con mipmaps para que nada centellee de lejos. La configuración está en
`config/water.json`.

- **Olas**: cuatro capas de la misma mancha de ondas cortas (`waves.layers`), más fuertes donde
  sopla el viento (`waves.patches`). La inclinación que no cabe en un píxel pasa a rugosidad.
- **Color**: la foto satelital, el color del sedimento y vetas a lo largo de la corriente (`silt`),
  con líneas de espuma rota (`foam`). Cerca de la orilla (`shore`) el agua se aclara y se calma, y
  termina en lodo. La hondura sale del relieve.
- **Reflejo de la orilla**: el agua busca en un mapa de alturas (`src/world/shoreHeights.ts`:
  relieve y edificios ya cargados) si la dirección reflejada choca con algo antes de llegar al
  cielo. No dibuja nada otra vez, así que no cuesta procesador, pero refleja siluetas y no colores.
- **Lechuguines** (`hyacinth`): balsas a la deriva solo en agua dulce. El agua las pinta a
  cualquier distancia y, a menos de `plants.distance` m, las mismas matas tienen hojas. Se deshacen
  al acercarse a pilas, torres y orillas.
- **Marca de la marea** (`waterline`): lodo y franja mojada en las orillas, y mancha oscura en
  muros y pilas de puentes y muelles.

## Tráfico

Carros, taxis amarillos, SUVs, camionetas, furgonetas, camiones, buses, motos y tricimotos circulan por la derecha, en su carril, por las
calles reales alrededor de la cámara: ~400 m, más en las avenidas y menos en los barrios.

El paso `traffic` arma la red desde OSM: ~78 mil tramos entre cruces, con su sentido, sus
carriles, su velocidad (`maxspeed` o la del tipo de vía) y si van por un puente. Los carriles de
OSM se recortan a los que caben en el ancho con que se dibuja la calle
(`config/region.json` → `traffic.laneFitTolerance`).

- **Conducción**: modelo del conductor inteligente (IDM). Los vehículos aceleran hasta su
  velocidad, guardan distancia, frenan antes de doblar según la curva y se detienen ante una
  persona o un carro en la calle.
- **Cruces**: turnos de acceso, como un semáforo adaptativo. Donde se cortan dos calles principales
  hay además rojo y verde fijos (`traffic.junction.lights`), con filas de espera: los tiempos y los
  lugares son un supuesto. Cada poste va a la derecha del que llega, antes de la calle que cruza; si ahí no
  hay sitio y el cruce se queda sin ninguno, se busca más atrás (`traffic.signals.further`).
- **Manejo**: cada quien deja su propia distancia (`care`), frena de a poco (`jerk`) y va un poco
  corrido dentro de su carril (`drift`).
- **Flujo por calle**: no hay aforos abiertos de toda la ciudad, así que se estima como en los
  modelos de transporte. El paso `traffic` simula ~24 mil viajes por el camino más rápido, entre
  orígenes y destinos ponderados por lo construido alrededor (Open Buildings), y cuenta cuántos
  pasan por cada tramo y sentido. Las avenidas principales se llenan y las calles de barrio
  quedan tranquilas (`config/region.json` → `traffic.flow`; `config/traffic.json` →
  `flow`).
- **Hora del día**: una curva horaria con picos de mañana (7-8 h) y de tarde (17-19 h), y muy poco
  tráfico de madrugada (`traffic.hourly`).
- **Rutas**: en cada cruce eligen salida al azar, con preferencia por seguir derecho y por las
  calles más transitadas; los buses solo van por avenidas y paran cada tanto a la derecha
  (`traffic.busStops`). Al doblar siguen un arco entre los dos carriles, con direccional.
- **Qué circula en cada barrio**: más tricimotos y camionetas en el sur, más taxis y buses en el
  centro (`config/vehicles.json` → `zones`). Es un supuesto, no una medida.
- **Luces**: luz de freno siempre; de noche, faros y luces traseras con halos direccionales.
- **Modelos** (`src/vehicles/`, `config/vehicles.json`): sin marcas y hechos por la app al cargar.
  - La carrocería es un volumen descrito por sus perfiles (trompa, capó, costado, cabina); de ahí
    salen la malla y sus reflejos (`shell.ts`). Ventanas, faros, parrilla y juntas se dibujan una vez
    sobre sus cuatro vistas (`skin.ts`), y las tres distancias usan el mismo dibujo.
  - Tres niveles: ~12 mil triángulos a menos de 34 m, ~2.600 hasta 115 m y ~300 más lejos
    (`traffic.detail`). Un dibujo por tipo y nivel; el tráfico y los estacionados comparten mallas y
    material (`fleet.ts`). Las ruedas giran y doblan en el shader.
  - Los estacionados que se tocarían pasan a un tipo más corto o no se dibujan (`parking.apart`).
  - El carro del jugador usa por fuera la misma carrocería (`vehicles.car.exterior`); su interior es
    el de `carModel.ts` y solo se ve en primera persona.

Configuración en `config/traffic.json`.

## Peatones

Gente camina por las veredas y senderos reales alrededor de la cámara (~170 m). Hay más en el
Malecón y en las avenidas del centro, menos en los barrios, y la cantidad cambia según la hora.

El paso `walks` arma la red peatonal: las veredas de cada calle a cada lado, los senderos, los
puentes peatonales y los paseos junto al agua. En cada extremo de un tramo, la red sabe dónde
parar para no pisar la calzada de las otras calles del cruce.

- **Comportamiento**:
  - caminan por su derecha a su ritmo;
  - en las esquinas doblan o cruzan la calle, esperando a que no vengan carros; los carros frenan
    ante quien cruza;
  - algunos se detienen o conversan de a dos;
  - ante la persona que explora se detienen y, si no se mueve, se dan la vuelta;
  - otros están parados: esperando, con el teléfono o vendiendo junto a su carrito;
  - algunos ocupan un lugar fijo: detrás de los puestos de venta, esperando el bus o un cruce, o sentados
    en las bancas y paraderos;
  - rodean columnas, postes, árboles, basura y carros estacionados, y solo pisan la calzada para cruzar.
- **Aspecto**: 23 personas de *Microsoft Rocketbox* (MIT) elegidas para Guayaquil, con estatura, contextura,
  tono y colores de ropa propios de cada una. Algunas llevan mochila o bolsa. Dos iguales casi nunca quedan
  cerca.
- **Cómo se dibujan**: vértices, triángulos y huesos de todas van en texturas, y una sola malla instanciada
  por nivel de detalle (cuatro, de ~8 mil triángulos a ~200) saca de ahí a la persona que le toca. Son los
  mismos dibujos con una persona que con doscientas. Los cambios de nivel se funden con un tramado, y la
  sombra de los cercanos usa el nivel simple. La velocidad de la zancada sale del clip: los pies no patinan.
- **Datos**: `npm run people` (`pipeline/people/build_people.ts`, necesita `ktx`) baja el paquete, comprueba su
  suma y arma `public/people/`: 6,7 MB, que se descargan después de empezar y suben de a poco. También
  arma los personajes Vecino y Vecina (4,8 MB, uno solo al empezar) con dos de esas personas.

Configuración: el comportamiento en `config/pedestrians.json`; las personas, en `config/people.json`.

## Carga por partes

El mundo está dividido en partes (*chunks*) de 500 m. Al inicio se cargan solo el relieve, la vista
general, el agua y el personaje; lo demás se pide según la posición. Los workers que arman calles y
edificios se abren con la página, y lo de alrededor del punto de partida se les pide apenas están el
relieve y los barrios, mientras el hilo principal arma el resto:

- **Edificios**: un radio que crece con la altura, con un tope de edificios en memoria. La
  geometría se arma en web workers (`src/world/buildingWorker.ts`), sube por turnos y se pone cuando
  ya está entera en la tarjeta. Al llegar el volumen de una celda, de las casas lisas de su tramo se
  vuelven a subir solo las que tapa.
- **Terreno**: mallas detalladas cerca y una malla general lejos, recortada en el shader donde ya
  hay detalle.
- **Imagen satelital**: solo se descargan los tiles de lo que se visita, dentro de la zona. En
  desarrollo pasan por el proxy del servidor (`server/tileProxy.ts`), que los guarda en la caché
  del pipeline; en producción se piden directo a la fuente (`imagery.urlTemplate`). Un worker
  (`src/world/imageryWorker.ts`) los decodifica, los recorta a cada parte y los comprime en bloques que
  la tarjeta lee tal cual (ASTC o BC7, `photoBlocks.ts`): la cuarta parte de memoria. El zoom de cada
  parte sale de lo que mide en pantalla un píxel de su foto a esa distancia, también desde lo alto, y
  todas juntas no pasan de `imagery.maxMegabytes`: si no entran, todas bajan un poco su resolución.
- **Árboles**: por parte, solo cerca de la cámara. El corte entre cerca y lejos se hace en el
  shader.
- **Calles**: por parte, hasta ~700 m; se rasterizan en workers (10-40 ms por parte).
- **Lugares modelados y suelos propios**: su archivo, su física y lo que se ve llegan al acercarse, lo
  más cercano primero (`src/core/nearFirst.ts`). Lo que queda atrás, a `streaming.placesHysteresis` m más
  allá de donde aparece, se suelta cuando ya hay `streaming.placesKept` armados, primero lo más lejano
  respecto a su alcance; la física se queda, y al volver se arma otra vez lo que se ve.
- **Horizonte lejano y tráfico**: se cargan después, con sus shaders compilados antes de
  mostrarse. Las calles del mapa salen de la red del tráfico, que se pide aparte (`Traffic.streets`) para que
  el radar no espere a los carros.

Qué se pide, en qué orden y qué se suelta sale de una sola cuenta (`src/core/course.ts`): los metros que
faltan, pero un metro del camino que lleva el jugador vale la mitad y lo que quedó atrás cuenta como más
lejos. Quieto es la distancia de siempre; corriendo, en carro o planeando, el mismo radio alcanza más por
delante y menos por detrás, sin ocupar más memoria. Cada sistema revisa lo suyo en un cuadro distinto
(`src/core/rounds.ts`). A gran velocidad la foto del suelo que viene se pide de una vez con el detalle que
tendrá al pasar, y los detalles de cerca de las casas (rejas, barandas) se piden más cerca o no se piden:
al frenar crecen desde el muro. Las fotos y las calles recién llegadas entran con un fundido corto
(`terrain.fade`).

Lo que llega sube a la GPU de a poco, con un tope de tiempo por cuadro (`streaming.uploadBudgetMs`), y
se muestra cuando está completo; mientras tanto se ve la capa lejana. Al viajar lejos, el suelo y los
edificios del destino se preparan antes de mover al jugador. Los lugares modelados suben en los ratos
libres (`streaming.uploadAhead`, apagado en celulares para no gastar memoria).

Un enlace o una búsqueda que cae dentro de una casa, o pegado a ella y fuera de la calle, llega a la calle
más cercana y mirando hacia el punto (`src/world/arrival.ts`); de los rumbos parecidos se toma uno con
espacio atrás para la cámara. Si ya cae en una calle, o alrededor hay lugar (un parque, una plaza), se llega al
punto exacto, mirando a lo largo de la calle.
Distancias en `config/game.json` → `arrival`.

Radios, topes y niveles de zoom en `config/game.json` → `streaming` (`ahead`: cuánto se mira por delante)
e `imagery`.

## Rendimiento

La meta es 60 fps estables en equipos modestos, sin reducir la calidad visible:

- **Tope de 60 fps** en cualquier pantalla (`render.frameCap`). El limitador mide el refresco
  real del monitor: a ~60 Hz no descarta cuadros, a 120 Hz dibuja uno de cada dos y a 144 Hz
  alterna para promediar 60.
- **Resolución adaptativa** (`quality`): si la GPU no llega a 60 fps, baja la resolución interna
  por escalones y, al final, el mapa de sombras. Cuando sobra margen, la sube. Usa el tiempo real
  de GPU (marcas de tiempo de WebGPU o WebGL2) para distinguir si el límite es la GPU o el
  procesador, y predice si el escalón siguiente cabe antes de subir. En Safari no se piden
  (`gpuTimer.avoidIn`): leerlas deja al procesador esperando a la tarjeta en cada cuadro.
- **Sin efectos de imagen** (celulares y modo liviano) la resolución es la del lienzo, y Safari pierde
  memoria cada vez que cambia de tamaño lo que dibuja una página con WebGPU. Ahí manda `quality.steady`:
  arranca en la resolución más alta, mide los primeros segundos y, si la GPU no da abasto, salta una
  sola vez al escalón que cabe (`changes`). Lo que falte después lo ceden de a poco las sombras
  lejanas, los árboles con hojas, los carros y la gente (`yield`). Girar el teléfono cambia el lienzo
  una sola vez.
- **Si se pierde la tarjeta gráfica**, el juego se detiene con un aviso y se puede volver a entrar en
  el mismo lugar. Safari no la distingue de soltarla a propósito, y three.js la calla:
  `render/three/deviceLost.ts` la avisa igual.
- **Se entra con lo cercano completo** (`prewarm.gate`): la primera imagen es solo la mitad de la pantalla de
  carga. Desde ahí, sin dibujar y sin tope por cuadro, se hacen de a uno los programas de alrededor, el tráfico,
  los estacionados, las luces y la gente; por su lado, las texturas grandes. Y se esperan el detalle de las casas, las
  fachadas con foto y las fotos aéreas de cerca. Si la red no alcanza, se entra a los `maxMs` y lo que falta llega de
  a poco: las texturas grandes, a la mitad de tamaño primero, y al final la gente, que es lo que más pesa.
- **La red y el procesador trabajan a la vez**: todo lo de la entrada baja en una sola fila, en el orden en que se usa y
  de a `prewarm.gate.downloads` (`core/ahead.ts`), en un worker (`core/downloads.ts`), que lleva la fila entera: con
  el hilo principal ocupado, Chrome deja de recibir lo que él pidió y nadie pide lo que sigue. Cada archivo baja una vez: Safari
  repite lo que adelanta un `<link rel="preload">` y lo que dos workers piden a la vez, así que el relieve lo pide un guion de
  index.html y lo recoge el juego, y las veredas, los puentes y los postes se prestan a los workers de las casas (`lendAhead`).
  Primero el código y el relieve, y al final las calles, que es lo que más pesa. Mientras llegan se arma casi toda la ciudad y se piden sus programas; en Safari, además, se estrenan (`rehearse`,
  en `src/app/boot/rehearsal.ts`).
- **Ningún programa se estrena jugando**: pedirlo no basta, porque Safari 27.2 lo termina de armar en su primer dibujo
  y ahí se traba. Detrás de la pantalla de carga, una pieza de cada clase que se preparó sin verse sale en un cuadro
  del juego, con sus sombras (`drawUnseen`). En los navegadores con motor de Safari se piden de a uno y se estrena uno
  por cuadro, también jugando (`render.firstDraws`).
- **Rodeos para Safari** (`only` dice en qué navegador; en los demás no cambian nada). Hasta la 27.3 guarda un número
  por pasada en cada vista de textura y no lo borra: `render/three/freshViews.ts` las renueva cada `seconds`
  (0 lo apaga). Y detiene la página cada vez que three.js llena un búfer nuevo: `render/three/plainBuffers.ts` lo escribe sin esa espera. La cabecera
  `Cross-Origin-Opener-Policy` (`public/_headers`) le hace abrir cada visita sin la memoria de la anterior.
- **Sin compilaciones durante la exploración**: los shaders de personajes, planeadores y carro,
  con sus variantes de sombra, se compilan en la pantalla de carga, y los programas compilados se
  conservan aunque la carga por partes libere sus materiales.
- **La sombra lejana se dibuja solo cuando cambia** (`render.shadow.reuseFar`): va en la mitad derecha del
  mapa de sombras, un poco más grande de lo que se ve, y se queda hasta que la vista se sale de ella, el sol
  se mueve o pasa un segundo. Lo que entra o sale de la ciudad se junta medio segundo (`arrivals`) y se
  dibuja una sola vez, no una por pieza. Lo que se mueve cerca (carros, gente, el jugador)
  solo da sombra en la cercana. Volando se dibuja en todos los cuadros.
- **Lo que tapa se dibuja antes** (`render/drawOrder.ts`): la gráfica no pinta un punto si ya sabe que algo más
  cercano lo tapa. Primero van las fachadas, de cerca a lejos y con el muro liso de cada casa después de sus piezas de
  cerca (`wallsBehind`, en metros), y al último el cielo. Solo en las tarjetas de `config/draw-order.json`, donde se midió que gana (NVIDIA); en la de Apple
  ese orden pierde y queda el de siempre, de cerca a lejos.
- **Ajuste de color dentro del tone mapping** (`render.grading`), sin una pasada extra de
  pantalla completa.
- **Imagen satelital recortada a cada parte**: ~47 % menos memoria de video que con tiles
  enteros.
- **Solo se envía a la GPU lo que se ve**:
  - el horizonte lejano es un `BatchedMesh` por grupo que apaga las partes con detalle;
  - las palmeras se agrupan en celdas con distancia de dibujo;
  - los reflejos del río solo envían las luminarias cuya estela puede caer en la vista (~0,15 ms
    en la vista más cargada del Malecón);
  - el tráfico cuesta ~0,2 ms de CPU por cuadro con ~160 vehículos.

**Banco de pruebas** (solo en desarrollo): en la consola del navegador, `await __gye.bench()`
recorre una ruta fija (`config/bench.json`: quieto en el centro, vuelo rápido, manejo y llegada a
Durán). Reporta fps, percentiles del tiempo de cuadro, cuadros largos, tiempo de GPU, draw calls
y memoria.
