# Puentes y malecones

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
