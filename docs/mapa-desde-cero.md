# Armar el mapa desde cero

El mapa publicado no sale de una sola corrida: se fue corrigiendo sobre sí mismo mientras OpenStreetMap y Overture
seguían cambiando. Armarlo hoy, con descargas nuevas, da la misma ciudad con diferencias. **No se busca que sean
iguales**; esta página dice cuáles se esperan y por qué.

```bash
PYTHON_CPU_COUNT=4 npm run data   # todo, con cuatro procesos a la vez
```

`trees` y `ao` reparten la ciudad entre tantos procesos como núcleos haya. Con `PYTHON_CPU_COUNT` se le pone un límite
para seguir usando la computadora.

## Qué cambia y por qué

Comparado el 25 de diciembre de 2026 contra el mapa publicado ese día.

| Qué | Cómo cambia | Por qué |
| --- | --- | --- |
| `buildings`, `skyline` | 1.842 de 1.981 cuadros · 574.402 edificios en vez de 572.318 | Overture publica una versión nueva cada mes |
| `roads`, `traffic.bin`, `walks.bin`, `map.json` | 1.082 de 2.002 cuadros · 45.125 calles en vez de 44.959 | OpenStreetMap cambia a diario |
| `lamps.bin`, `parking.bin`, `bridges.json` | 244 postes y un puente más, 2.662 estacionados menos | salen de las calles y de los edificios |
| `heightmap*.bin` | igual a menos de 1 cm, salvo 361 puntos de 7,3 millones | son orillas de ríos y esteros, donde el fondo queda unos 6 m más abajo, y el borde del mapa |
| `trees` | todos los cuadros · 594.171 árboles en vez de 593.667 | casi siempre es la última cifra de la altura del suelo; en 740 cuadros cambia cuántos hay, porque dejan libres calles y edificios |
| `ao` | 2.385 de 2.782 cuadros | sale de los edificios, los árboles y el relieve |
| `search.json`, `zones.json` | 2.006 lugares más y dos barrios nuevos (Los Ceibos y Jardines del Río) | OpenStreetMap y Overture |
| `water.json` | un polígono más | Overture |

La foto general (`overview.jpg`) sale idéntica.

## Qué no sale de `npm run data`

- **Fotos de las fichas** (`places/`): Wikimedia pide un contacto (`places.photos.contact` en `config/region.json`).
  Sin él, el mapa se arma sin ellas y se conservan las que ya estuvieran.
- **Parque Samanes** (`landmarks`): lo agrega `build_samanes.py`.
- **La sombra de los puentes en `ao`**: el paso `deck_shade`, aparte.
- **Las personas** (`public/people`): `npm run people`.
- **El personaje básico** (`public/models/human.glb`): el repositorio de donde se bajaba su cuerpo ya no existe. El armado lo
  dice y sigue; hace falta guardar una copia del archivo o apuntar a otro origen.

## Correcciones que ya no encuentran su lugar

`config/region.json` corrige puntos concretos de los datos. Cuando el dato de afuera cambia, la corrección se salta, el
armado llega al final y la lista sale en pantalla (la corrida termina con código 1). Con los datos de ese día son 34:

| Lista | Cuántas | Qué pasó |
| --- | --- | --- |
| `roads.moves → apart` | 14 de 71 | OpenStreetMap ya separó o movió esos cruces |
| `roads.moves` | 9 vértices | la calle se volvió a dibujar |
| `buildings.avenues` | 9 de 720 | el edificio ya no está en ese punto |
| `bridges.overpass.ground` | 1 | ya no figura como puente |
| `bridges.overpass.switch` | 1 | ya no hay puente que ajustar |

Cada línea se revisa contra la foto aérea: o la corrección sobra y se borra, o se le pone el punto nuevo.
