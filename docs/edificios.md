# Edificios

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
