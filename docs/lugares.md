# Lugares modelados

Los lugares que la gente reconoce se construyen uno por uno. Usan piezas procedurales (no hay
modelos externos) y van en su posición y a su escala. Cada uno es una entrada de
`config/game.json` → `monuments`. Los íconos del centro llevan ahí mismo sus formas, colores y
luces. Las calles, los centros comerciales, las torres y las urbanizaciones llevan ahí solo dónde
están y el nombre de su archivo, que vive en `config/streets/` o en `config/sites/`. Se pisan y
no se atraviesan.

## Contenido

1. [Íconos](#íconos)
2. [Centros comerciales](#centros-comerciales)
3. [Urbanizaciones](#urbanizaciones)
4. [Calles](#calles)
5. [Cómo se modela un lugar](#cómo-se-modela-un-lugar)
6. [Costo](#costo)

## Íconos

- **La Perla**, la rueda moscovita del Malecón. Tiene rayos y cabinas que giran, y de noche los LED
  de colores que recorren la rueda.
- **Torre Morisca**. Es octogonal, con zócalo de azulejo, ventanas de arco apuntado con celosía, una
  cornisa de mocárabes en cada cuerpo, cúpula y un reloj que marca la hora del día en el mundo.
- **Hemiciclo de La Rotonda**, de cara a la 9 de Octubre. Tiene diez columnas en curva con su cornisa,
  guirnalda y escudos, dos torres de mármol con cóndores y pebeteros, las banderas de diez países y las
  estatuas de Bolívar (al norte) y San Martín (al sur) dándose la mano. Llega ya hecho en un archivo,
  que hace `pipeline/build_rotonda.ts` con las medidas de `config/rotonda.json`; el piso y las gradas
  de afuera son de `config/grounds/zones/malecon.json`.
- **Faro del cerro Santa Ana**. Tiene franjas en espiral, galería, linterna y haces que giran de
  noche.
- **Escalinata Diego Noboa**, del pie del cerro Santa Ana al Faro: 444 escalones iguales en 73 tramos, con un descanso
  en cada quiebre. El eje se midió en la foto aérea, por el hueco entre los techos; el largo de cada tramo y el material
  son supuestos (`candidate`). Sale de `uv run pipeline/plan_santa_ana.py`, que escribe
  `config/grounds/zones/cerro-santa-ana.json`: hay que volver a correrlo si cambian el relieve o el eje.
- **La Bahía**, las calles peatonales Manabí, Huancavilca y Huayna Cápac: un pasillo entre dos filas de puestos de techo
  rojo, con toldos de lona a dos aguas encima, y al lado la plaza de ladrillo del Palacio de Cristal. El ancho, el largo
  y los toldos se midieron en la foto aérea; las formas salen de fotos de Mapillary (2016 y 2023). Cuántos puestos hay y
  qué venden es supuesto, sin letreros ni marcas. Sale de `uv run pipeline/plan_bahia.py`
  (`config/grounds/zones/la-bahia.json` y `config/grounds/structures/la-bahia.json`); necesita los pasajes abiertos en
  el mapa (`buildings.alleys.open`).
- **Arco del Puente de la A**, sobre el Estero Salado. Un cajón de acero blanco cruza las dos calzadas
  en diagonal; a cada lado un tubo curvo sube, baja por fuera de la baranda y se apoya en el arco, con
  24 tirantes por abanico. Sale de `python3 config/sites/puente-de-la-a/build.py`, con las medidas de
  siete fotos.
- **Arcos del Puente Estero - El Muerto**. Dos tubos de acero nacen en las esquinas del tablero, se
  inclinan hacia adentro y se tocan en la cumbre, a 22 m de la calzada; cuatro travesaños y un tirante
  cada 12,9 m. Sale de `python3 config/sites/puente-el-muerto/build.py`, con las medidas de cuatro fotos.
- **Puentes a la isla Santay**, el de Guayaquil y el de Durán. Cada 80 m, cuatro mástiles rojos que se abren hacia
  afuera; en 10 de sus 15 estaciones cuelga entre ellos una vela blanca, alta en dos esquinas opuestas y baja en las
  otras dos. El tablero va de estación a estación sobre una cercha azul en equis con el cordón de abajo blanco, y la
  baranda es de láminas que se quiebran. Sale de `python3 config/sites/puentes-santay/build.py`: las estaciones, de la
  aérea; la forma, de las fotos de Wikimedia Commons.
- **Celosías del puente de la Av. Samborondón**, sobre la vía a Durán. A cada lado, 88 m de lamas grises
  y de color madera que se abren hacia afuera, con techo en la parte del medio y la punta norte en alto.
  Sale de `python3 config/sites/puente-samborondon/build.py`.
- **Pasarelas de la Av. Samborondón** (tipo `footbridge`: UEES, Riocentro, centro y norte). Viga de caja gris
  redondeada, baranda de vidrio y una torre con escalera en cada punta. Eje, giro y largo salen de la aérea; la
  gente camina por el tablero modelado aunque el mapa lo tenga unos metros al lado (`replaces`).
- **Palacio Municipal** (Maccaferri, 1924-1929). Ocupa la manzana entera, en su huella de OSM de
  63,6 × 58,5 m:
  - portales en arcada que se caminan, con baldosas, locales y faroles colgados;
  - balcón corrido con balaustrada y logia de columnas corintias de dos pisos;
  - entablamento con modillones y dentículos, y ático con jarrones;
  - esquinas redondeadas con cuatro cúpulas de escamas, cuyos nervios se encienden de noche;
  - un pabellón con frontón y gran arco al centro de cada fachada, con cóndores y el escudo de
    Guayaquil;
  - el **Pasaje Arosemena**, con su bóveda de vidrio y costillas de hierro, balcones, faroles de
    globo y la cúpula octogonal del crucero. Se entra por el gran arco del Malecón o de
    Pichincha.

  Se trepa como cualquier edificio y se camina por la terraza.
- **Iglesia de San Francisco y Plaza Rocafuerte** (`src/world/church.ts`, un tipo paramétrico de
  iglesia):
  - fachada de dos cuerpos y las dos torres, con campanario, reloj y cúpulas de nervios;
  - nave, crucero con cúpula sobre tambor, y ábside;
  - el costado sobre la avenida, con los locales, los ventanales apuntados, los pináculos y el
    escudo franciscano;
  - las alas del convento;
  - en la plaza, la pila con sus surtidores y Vicente Rocafuerte sobre su pedestal.

  Tiene los colores actuales: blanco, con molduras y cúpulas azules.
- **Parque Centenario y Columna de los Próceres** (`src/world/column.ts`, `src/world/park.ts`):
  - la columna de 27 m, con su plataforma, el pedestal de granito rosado, los próceres de bronce
    y las alegorías;
  - el fuste con los grupos en espiral y la Libertad sobre el cóndor;
  - en el parque, los paseos de losas, la plaza circular, la reja de lanzas con sus portadas,
    los grupos de bronce, los faroles de globos y los mástiles con la bandera.
- **The Point**, en Puerto Santa Ana: la torre de oficinas de 36 pisos y 136,5 m
  (`src/world/tower.ts`, un tipo paramétrico de torre):
  - el fuste de franjas blancas redondeadas y vidrio oscuro, con la planta de 32 × 32 m y las
    esquinas redondeadas, que gira piso a piso como en las fotos;
  - de noche, las líneas LED en los cantos de las losas y la corona azul;
  - la corona, con su anillo sobre aletas, la pérgola y la terraza con baranda de vidrio;
  - al pie, la terraza sobre su zócalo con el soportal de las vitrinas, la rampa y las escaleras;
    la marquesina de la entrada con las letras THE POINT sobre el carril de dejar pasajeros; el
    anexo de oficinas y la torre de parqueo con su rampa helicoidal.

  Se sube a la terraza por la rampa o las escaleras, se camina el soportal y bajo la marquesina,
  y el malecón pasa por el lado del río.
- **Palacio de la Gobernación** (`config/sites/gobernacion/`), hoy también Universidad de las Artes: el portal de
  arcos se camina por los cuatro lados y el pasaje de techo de vidrio cruza la manzana, del Malecón a Pichincha,
  por la hoja abierta de la reja (a pie se pasa, en carro no). Del lado de Pichincha solo hay fotos de esquina, y el
  del Municipio es supuesto: repite el de Aguirre.
- **Basílica de La Merced** (`config/sites/la-merced/`): la portada de arquivoltas con su gablete y el rosetón, las
  dos torres con sus agujas y relojes, el costado de cinco tramos sobre Pedro Carbo y, detrás, la casa parroquial.
  La nave va un 10 % más corta que la real para que quepa en la huella de los datos.
- **Palacio de Correos** (`config/sites/correos/`): la manzana blanca y celeste al oeste de la Gobernación. Portal por los
  cuatro lados sobre pilares de mármol café, el par de pilares gigantes con su franja blanca, y las fachadas norte y sur
  metidas detrás de la terraza y los balcones corridos. El lado oeste repite el este: no sale en ninguna foto.
- **Terminal Terrestre** (`config/sites/terminal-terrestre/`): los dos muros metálicos de los extremos, las cubiertas
  voladas de acero sobre su zigzag de puntales, las franjas de lamas con el letrero azul, el salón de vidrio de la entrada,
  los andenes, el jardín de la esquina, la entrada de los buses y las dos paradas curvas de techo celeste. Se camina por los dos portales y las paradas; adentro no se entra.
  El extremo oeste no sale de cerca en ninguna foto: repite el de la avenida. El suelo lo empareja la zona
  `terminalTerrestre` de `terrain.levels`: el relieve de los datos traía ahí un cerro de 5 m.
- **Aeropuerto José Joaquín de Olmedo** (`config/sites/aeropuerto/`): el salón de vidrio y piedra bajo su techo de ala, con
  el letrero azul; el paso cubierto de dos pisos que sale en U hacia el viaducto, que se camina abajo y arriba; las oficinas,
  el ala de vidrio sobre la entrada de ladrillo, el vestíbulo de embarque con sus mangas y los jardines. Adentro no se entra.
  La calzada del viaducto es el puente 330 de los datos; las dos veredas que llegan a ella son del lugar (`opens` les
  abre la baranda). El lado de la pista solo sale en la aérea: es sencillo. El suelo lo empareja la zona `aeropuerto` de `terrain.levels`.
- **Corte Provincial de Justicia** (`config/sites/corte-provincial/`), frente a la estación de la Aerovía: el cuerpo blanco de
  ventanas corridas sobre columnas metálicas, el relieve de hormigón de su terraza, las lamas y la torre de vidrio de 42 m con un quiebrasol
  por piso. El relieve y el mosaico del lado del parque llevan sus colores y sus masas, no el dibujo de sus autores.
- **Biblioteca y Museo Municipal** (`config/sites/biblioteca/`): el pórtico de cuatro pilares de la 10 de Agosto con su escalinata, sus rampas y
  el vestíbulo, que se camina por la reja abierta del medio; las alas de ventanas hundidas entre machones; y a la espalda, los dos cubos del museo con
  sus murales y el portón de la calle Sucre. Los murales llevan los colores y las masas del mosaico, no el dibujo de su autor. Adentro no se entra.
- **Mercado Central** (`config/sites/mercado-central/`), la cuadra entera de Clemente Ballén, Lorenzo de Garaycoa, 10 de Agosto y 6 de Marzo:
  las torres de franjas café y blancas con el escudo, los ventanales de reja, los relieves, la balaustrada de cruces, las esquinas ochavadas, la
  jardinera con sus palmas y los techos de teja con las dos bóvedas en cruz. Se entra por los cuatro portones y se cruza de lado a lado; adentro es
  sencillo y estimado. El lado de la 6 de Marzo no sale en ninguna foto: repite el de la Lorenzo de Garaycoa.
- **Iglesia de Santo Domingo y casa del convento** (`config/sites/santo-domingo/`), en la Plaza Colón, al pie de Las Peñas: la portada con sus dos
  linternas de cúpula rosada y el rosetón, el atrio en alto al que se sube por dos escalinatas, el muro de azulejos «Santiago de Guayaquil», la casa de
  dos pisos con sus ventanas dobles y la pileta. Adentro no se entra; el alto de la nave es estimado.
- **Mall del Sur** (`config/sites/mall-del-sur/`), sobre la 25 de Julio: la pared curva de ladrillo con sus juntas inclinadas y las dos franjas rosadas,
  los locales con sus letreros y toldos, el cubo del cine, las dos entradas de marco rosado y el cilindro de vidrio de la esquina. Adentro no se entra;
  las naves de atrás son estimadas. El suelo lo empareja la zona `mallDelSur` de `terrain.levels`: el relieve de los datos traía ahí un cerro de 7 m que también levantaba la avenida.
- **Cruce de San Marino** (`config/sites/cruce-san-marino/`), bajo el viaducto de la Av. Plaza Dañín: la isla de adoquín con su franja pintada de colores,
  el macetero amarillo «Guayaquil», la caseta con su mural de montañas, el bordillo amarillo y negro y las pilas pintadas, copiados de fotos del 5 de
  septiembre de 2026. Las pilas van alrededor de las columnas que pone el juego (`bridges.piers`): si esas cambian de sitio, cambia `PIERS` en su `build.py`.
- **Costado norte del Parque Seminario** (`config/sites/parque-seminario-norte/`), por Clemente Ballén, entre
  Chimborazo y Chile: la esquina blanca en voladizo, el edificio crema de arcos con su balcón de balaústres, el
  hotel Unipark (paneles blancos sobre cuatro pilares, marquesina y torre) y el edificio de portales de la esquina
  de Chile. Reemplaza cuatro bloques de los datos (uno de 66 m). El portal se camina de punta a punta. Fotos de
  2016 (kaartcam) para los frentes y de 2023 (kaart_2) para los altos; las ventanas de la torre son supuestas.
- **Accesos de la Aerovía** en el centro (`config/sites/aerovia-accesos/`): las pasarelas de lamas, sus escaleras y
  la torre del ascensor, que se suben a pie.
- **Puentes del Estero Salado**, cada uno con sus medidas sacadas de fotos con fecha (el `build.py` de cada
  carpeta de `config/sites/` escribe su archivo y dice de cuáles):
  - el **puente peatonal del arco**, junto al 5 de Junio (`puente-arco-salado/`): tablero curvo de tablas
    colgado de un arco inclinado, sus patas en trípode, las escaleras amarillas y las dos explanadas;
  - el **Puente del Velero** (`puente-velero/`): dos mástiles en el parterre, las dos arcadas grises con dientes
    y las velas de tirantes; la baranda de tubos sobre la barrera es de `bridges.railings`;
  - la **plaza redonda** al pie del Velero (`plaza-velero/`): cubierta en abanico colgada de ocho pares de
    tubos, tarima con costillas de madera, portón y el paseo junto al agua.

## Centros comerciales

Se modela el exterior de cada centro comercial: sus volúmenes, una fachada distinta por lado, los
techos, las entradas, los parqueaderos y lo de alrededor (`src/world/mall.ts`, un tipo
paramétrico de centro comercial). No tienen interiores: cada entrada termina en su puerta de
vidrio. Los letreros llevan solo el nombre de cada tienda, con una letra genérica, y de noche se
encienden con las vitrinas.

- **Mall del Sol**, entre la Juan Tanca Marengo y la Joaquín Orrantia (unos 400 m de punta a
  punta):
  - el portal del arco naranja, con el rosetón, el letrero MALL DEL SOL, las cuatro antenas y la
    marquesina colgada de su pilar;
  - el muro curvo del oeste con sus paneles de colores y el piso de vidrio de arriba; el bloque
    del suroeste con la terraza de Portela; el frente de Megamaxi; la cuña norte; las dos Torres
    del Mall sobre su podio;
  - en los techos, los lucernarios con la cúpula del cruce, los equipos de aire y las antenas;
  - tres parqueos en altura, con autos en cada piso y rampas que se suben caminando;
  - la plaza de la entrada con la fuente, las rejas, las jardineras con palmeras, las paradas de
    bus y los dos puentes peatonales.

  Se camina bajo las marquesinas del portal, de Megamaxi y de la entrada oeste.
- **San Marino Shopping**, en la esquina de la Francisco de Orellana y la Carlos Luis Plaza
  Dañín, de estilo colonial español y misión californiana:
  - la torre del reloj con su esfera, el tambor y la cupulita, con piedra rústica y rombos en
    relieve;
  - la rotonda de la esquina con la cúpula azul, la pérgola y la balaustrada, y la torre Casa Res;
  - los bloques de tres pisos con techos de teja, balcones de hierro y frontones curvos; el
    frontón de De Prati con las bocas del parqueo; la torre Zara con su mirador de arcos;
  - el patio de parqueo del frente con sus palmeras, la reja con portones y los postes de
    reflectores en cruz. De noche, los reflectores bañan la fachada crema.

  Se sube por las gradas de Zara a la placita y se sigue a la explanada de De Prati.
- **CityMall**, en la Benjamín Carrión, en la Alborada, con la fachada renovada en diciembre de
  2025:
  - el frente curvo con la franja de rayas amarillas y verdes bajo la viga, los paneles rojos de
    Kywi y ETAFASHION y el muro de MEGAMAXI;
  - el tambor de Marathon con su cáscara cobre, en la esquina suroeste;
  - al noreste, la galería con el panel de CityMall y multicines, el pórtico cobre de City Garden
    y los cines con su lucernario;
  - atrás, el podio del parqueo a nivel de la calle, con sus rejas;
  - de noche, los paneles rojos y las rayas encendidos.

  Se camina bajo las marquesinas del frente, el voladizo de Kywi y el pórtico.
- **Paseo Shopping Durán**, en el km 3,5 de la vía Durán-Boliche, junto al terminal terrestre: una
  sola planta de unos 290 m de frente.
  - la esquina sureste en L de mosaico rojo, la caja gris de Supercines con su letrero azul de
    letras amarillas y las cajas blancas de las dos entradas, con sus marquesinas rojas;
  - al medio, el portal ciego (sin entrada) entre dos bloques de mosaico rojo, con las letras EL
    PASEO Shopping DURÁN;
  - sobre los locales, los voladizos azules y verdes, escalonados y de borde redondeado, sobre
    columnas que se abren en Y y siguen como mástiles con sus tensores;
  - al noroeste, el Hipermarket (Mi Comisariato, Ferrisariato, Río Store y Mi Juguetería) con su
    esquina roja;
  - atrás, la bodega con sus andenes, las naves (una de tres aguas, con remates en diente de
    sierra), los paneles solares y los equipos de aire;
  - el parqueadero a nivel, con unos 390 puestos y sus autos, las torres de vigilancia, las filas
    de motos junto a la reja, los paraderos de techo curvo, la valla de dos caras con sus
    reflectores y los postes de luz. De noche se encienden los letreros, los plafones de los
    voladizos, las puertas, las casetas de las torres y la valla.

  Se entra por los pasos peatonales y el acceso de autos de la reja, y se camina bajo los
  voladizos y las marquesinas de las entradas.

## Urbanizaciones

- **Durán City**, una urbanización cerrada de Durán (`src/world/urbanization.ts` y las casas de
  `src/world/house.ts`):
  - el bulevar de entrada con su parterre, el monolito con el nombre y los postes;
  - tres etapas amuralladas, cada una con su garita (torre, aleros sobre los carriles, portones y
    plumas), su área social (casa club, piscinas, canchas con sus líneas y cerramientos, juegos
    infantiles) y sus calles internas con veredas, bordillos y postes;
  - unas 1.480 casas de 14 modelos, cada una en su lote medido en la foto satelital, con los
    colores de su etapa, su mano (el modelo o su espejo) y el color de techo que se ve desde
    arriba. Las que están en obra van como bloque sin enlucir y sin techo.

  Se entra por el bulevar y los carriles de las garitas; los muros y las rejas atajan.

## Calles

Una calle se modela con cada uno de sus edificios. Cada edificio lleva lo suyo (pisos, vanos,
alturas, colores, letreros y retiro), medido en las fotos más recientes y en el satélite.

- **Av. 9 de Octubre**, del Malecón al Parque Centenario (~840 m, 18 cuadras, 66 edificios):
  - portal guayaquileño, balcones corridos, esquinas *streamline*, muro cortina, retículas,
    brutalismo y neoclásico;
  - torres retranqueadas donde las hay (La Previsora, el Banco Central);
  - veredas de baldosa terracota;
  - los faroles de hierro de dos linternas con la estrella de Guayaquil (78, que alumbran de
    noche), árboles en macetero y bancas.
- **Av. Rodolfo Baquerizo Nazur**, la principal de la Alborada, de la Egas Miranda a la Benjamín
  Carrión (~570 m, 45 edificios y 13 lotes):
  - el Pizza Hut, con su portal de columnas blancas que se camina;
  - los bancos Internacional, Pichincha y Guayaquil, y el McDonald's;
  - el Santuario de La Alborada, la capilla con su torre y el Centro Comercial La Alborada;
  - cada local con su letrero (el nombre del negocio en una tipografía genérica, sin logos), que
    se enciende de noche;
  - delante de los locales, parqueaderos con puestos, topes, autos y palmeras, o patios y
    jardineras con rejas;
  - en el medio, el parterre con su cerca baja y los postes LED de dos brazos.

Cada calle tiene sus fuentes versionadas en `config/streets/<calle>/`: el eje y las cuadras
(`spec.json`), el inventario de edificios (`inventory.json`) y la calzada medida en la app
(`transects.json`). El script `build_street.py` genera a partir de ellas
`config/streets/<calle>.json`. En la app:
- cada edificio se arma sobre una familia de fachada paramétrica (`src/world/downtown.ts`);
- el mobiliario sale de reglas por cuadra (`src/world/streetFurniture.ts`);
- los parterres se arman en `src/world/medians.ts`, y los retiros y los carriles de parqueo en
  `src/world/streetLots.ts`;
- los letreros van en un atlas compartido (`src/render/signAtlas.ts`).

Cada cuadra es su propio objeto de física y de nivel de detalle. La calle quita de los datos los
edificios, árboles y postes que reemplaza (`clear`).

## Cómo se modela un lugar

El procedimiento completo está en
[`.agents/skills/model-place/SKILL.md`](../.agents/skills/model-place/SKILL.md). Sirve para un
edificio, para una calle con todos sus edificios o para un lugar a partir de fotos propias, y
exige que el resultado sea fiel a cómo está el lugar hoy. En resumen:

- **Medidas reales.** La planta sale de OSM y del satélite. Las alturas y los detalles salen de
  fotos con una escala conocida. Se prefieren las fotos más recientes: Mapillary, Wikimedia
  Commons o fotos propias.
- **Comparación desde el mismo punto.** Cada foto de referencia tiene su captura de la app desde
  la misma posición y con el mismo lente (`__mp.shotPhoto`).
- **Tipos paramétricos.** Palacio, iglesia, columna, parque, calle, centro comercial (`mall`),
  torre (`tower`), urbanización (`urbanization`), casa (`house`), barrio de edificios medianos (`quarter`) y pabellón o edificio público bajo
  (`pavilion`). Los seis últimos llevan su config en un archivo propio, `config/sites/<lugar>.json`, y comparten una base
  (`src/world/placeKit.ts`): la física y el nivel de detalle por pedazos, y los letreros, luces,
  árboles, palmeras y autos que suman a los de la ciudad.
- **Kit de piezas**:
  - arquitectura (`src/world/classical.ts`, `src/world/monumentParts.ts`): molduras barridas,
    muros con vanos, columnas corintias, balaustres, cúpulas con nervios, arcos apuntados,
    figuras, escudos y techos de teja;
  - centros comerciales (`mallParts.ts`, `mallSite.ts`, `parking.ts`): fachadas por lado,
    marquesinas que se caminan, lucernarios, cúpulas, equipos de techo, parqueos en altura con
    rampas, parqueaderos a nivel, puentes peatonales, paradas, rejas, vallas, torres de
    vigilancia y filas de motos;
  - torres (`towerShaft.ts`, `towerBase.ts`): el fuste que gira según una tabla, la corona, y la
    terraza, las escaleras y la marquesina de la calle;
  - urbanizaciones (`urbanizationParts.ts`, `urbanSocial.ts`, `urbanStreets.ts`, `walls.ts`):
    garitas, pabellones, portones, plumas, piscinas, canchas, juegos, veredas de las calles
    internas y muros o vallas corridas;
  - casas (`house.ts`): volúmenes, techo, vanos contados, zócalo, tejadillos, balcones,
    cerramiento, tanques y aires, todo desde la config;
  - barrios de edificios medianos (`quarter.ts`, `quarterFace.ts`, `quarterParts.ts`,
    `quarterBronzes.ts`): volúmenes con su planta, fachadas con nombre (filas de vanos, franjas,
    costillas, lamas, toldos), balcones y barandas, pilares, estructura en obra con su grúa, y
    bronces. Es el tipo de Puerto Santa Ana y Ciudad del Río. Sus `config/sites/psa-*.json` no se
    editan a mano: salen de `python3 config/sites/puerto-santa-ana/build.py` (`paseo.py`, el paseo
    y Las Peñas; `rio.py`, Ciudad del Río). Sus bronces salen de `npm run bronzes:puerto` y
    `bronces.json`.
- **Materiales** (`src/render/surfacePatterns.ts`): cada vértice lleva su oclusión ambiental y un
  dibujo procedural con relieve (revoque, escamas, cortinas metálicas, terrazo, baldosas, losas,
  teja, piedra rústica, rombos, mosaico de placas (`mosaic`: trae sus propios rojos; para teselas de otro color, `tiles`), franjas pintadas, plancha ondulada,
  bloque en hiladas y, calados, la malla de alambre y los hilos de un cerco). De noche, los
  reflectores alumbran según la orientación de cada cara.
- **Casas repetidas.** Van instanciadas por celdas: cada modelo se arma una vez, cada casa lleva
  el color de sus paredes por instancia y la otra mano comparte la geometría. A media distancia se
  dibujan sin lo fino; de lejos, cuatro mallas para toda la urbanización (muros, muros de las
  casas en obra, hastiales y aguas), con una caja y su techo por casa. Los lotes salen de un
  script versionado en la skill, a partir de las fuentes de `config/houses/<conjunto>/`.
- **Física**: los volúmenes macizos entran al índice de edificios y se trepan; los que tienen
  techo inclinado se pisan por sus aguas. Los aleros, bóvedas, portales y marquesinas son
  obstáculos elevados que dejan caminar por debajo.
- **Configuración**: todos los valores van en `config/`, nunca en el código.

## Costo

Medido con copias en la vista más cargada de cada lugar, a resolución 2× y con sombras: 10 copias
en los primeros cinco; 30 en los centros comerciales, The Point y Durán City, cuyas corridas dieron
~0,56-0,57 ms para el Palacio.

| Lugar | GPU | Geometría |
|---|---|---|
| Palacio Municipal | ~0,66 ms | 7,9 MB |
| Av. 9 de Octubre (18 cuadras) | ~0,45 ms | ~26 MB |
| Iglesia de San Francisco y su plaza | ~0,15 ms | 3,6 MB |
| Parque Centenario y la Columna | ~0,11 ms | 4 MB |
| Principal de la Alborada | ~0,4 × la 9 de Octubre | 8,6 MB + ~6 MB del atlas de letreros |
| Mall del Sol | ~0,22 ms | 4 MB |
| San Marino Shopping | ~0,16 ms | 2,7 MB |
| CityMall | ~0,12 ms | 2,6 MB |
| Paseo Shopping Durán | ~0,18 ms visto desde arriba (a la altura de los ojos, dentro del ruido) | 1,6 MB |
| The Point | ~0,08 ms desde la base, ~0,10 ms a 300 m | 2,9 MB |
| Durán City | ~0,65 ms | 4,4 MB (3 de geometría y 1,3 de instancias) |

En los centros comerciales, The Point y Durán City:
- **Llamadas de dibujo** en la vista (pasada principal + sombras): Mall del Sol 62 + 91, San
  Marino 71 + 102, CityMall 71 + 78, Paseo Shopping Durán 76 + 118, The Point 21 + 26 y Durán
  City 71 + 184 (el Palacio, 15 + 14). Suman de 0,1 ms (The Point) a 0,8 ms (Durán City) de CPU
  por cuadro.
- **Durán City**: las casas de las cuatro celdas de cerca cuestan ~0,42 ms, ~0,07 de ellos en
  sombras; las veredas, ~0,07 ms y 1,2 MB. The Point: el fuste pesa 2 MB.
- **Atlas de letreros**: con sus letreros pasa de 2048 × 527 a 2048 × 821 px (~+3,2 MB); los del
  Paseo lo llevan a 944 de los 1024 px del tope (`monuments.signs.size`).
- **Descarga**: su config suma 589 kB al JavaScript principal (121 kB con gzip).

Las técnicas que mantienen ese costo bajo:
- las piezas repetidas van instanciadas, con una versión simple para la distancia;
- las casas repetidas van por celdas; a media distancia se dibujan sin lo fino, y de lejos toda
  la urbanización son cuatro mallas de pocos triángulos por casa, que son también las que
  proyectan en la cascada lejana de la sombra;
- los adornos chicos no proyectan sombra;
- los pisos de la urbanización se triangulan sobre su contorno y se parten solo donde el relieve
  lo pide, y sus losas no proyectan sombra (caería debajo de ellas);
- los volúmenes grandes se parten en cuadrantes o pedazos, para que la cámara y las sombras
  descarten lo que no ven, y lo chico de cada pedazo se esconde según la distancia a él;
- las piezas que se juntan con `Parts` se sueldan, y los atributos de cada vértice se guardan
  compactos.

El Palacio se arma en ~80 ms durante la carga; la 9 de Octubre, la iglesia y el parque, juntos,
en ~140 ms; Mall del Sol, San Marino y CityMall, en ~90 ms, y The Point, en ~20 ms. Con el juego
ya cargado, Paseo Shopping Durán se arma en ~17 ms y Durán City en ~55 ms.
