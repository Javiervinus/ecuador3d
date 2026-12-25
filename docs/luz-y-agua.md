# Horizonte, noche y agua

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
