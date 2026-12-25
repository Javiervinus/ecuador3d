# Árboles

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

## Plantas del malecón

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
