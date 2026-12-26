# Calles y parques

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
  (`grounds.pitchPhoto`): césped, césped sintético verde o azul (azul oscuro en una cancha de fútbol grande), o piso
  pintado azul o turquesa; si la foto no lo dice, de
  `surface` de OSM, salvo el césped donde la foto es clara y casi no tiene verde al sol: ese piso es duro. El paso
  `pitch_surfaces` la vuelve a decidir sin rehacer las calles, y `uv run pipeline/checks/check_pitches.py` prueba la
  regla. Un piso duro sale del color de su foto, y de cerca no pasa de `hardBrightest` para que se lean sus líneas.
  En básquet, vóley y tenis lo verde de la foto nunca es pasto.
  Entre dos canchas pegadas, el worker marca los texeles donde se juntan (`streets/courtSeams.ts`) y ahí el shader lee
  cada cancha por separado, sin mezclar; a menos de 1 m una de otra, el piso sigue entre las dos.
  Si están más lejos, cada piso termina justo en su contorno, también en una franja más angosta que dos texeles.
  Las líneas no van en el rectángulo que envuelve la cancha sino en uno metido hasta su contorno
  (`streets/courtLines.ts`): cada lado entra lo justo para que el 90 % de su línea caiga dentro del piso, y nunca más
  del 15 %. Entre dos canchas duras o pintadas a menos de 3 m el suelo es de cemento, aunque la foto se vea verde.
- **Pisos de un parque**: `floors` en `pipeline/plans/planting/<parque>.json` (explanadas, paseos y ancho de los
  senderos) y el paso `park_floors`, después de `roads`, los pone en los chunks como un solo piso de adoquín.
  `floors.lawn` es el césped del resto del parque (clave `g` del chunk), seco donde la foto muestra tierra.

Configuración en `config/game.json` → `roads.parks`, `roads.pitches` y `terrain.ground`.
