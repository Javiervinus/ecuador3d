# Un barrio

Todo lo de un barrio vive en su carpeta, `config/districts/<barrio>/`, con su nombre en minúsculas y con guiones. No hay una lista que tocar: el juego lee las carpetas que encuentra. Dos personas pueden hacer dos barrios
sin cruzarse.

## Empezar

1. Copia la carpeta del barrio que más se le parezca, solo con su `style.json`:
   `mkdir config/districts/kennedy && cp config/districts/urdesa/style.json config/districts/kennedy/`.
2. En `areas`, di qué zonas son suyas: el nombre que tienen en `public/world/zones.json` (los límites de
   OpenStreetMap) o, si no hay límite, un polígono a mano en metros, con su fuente. Una zona va en un solo barrio: si otro
   ya la tiene, sácala de su `areas`.
3. En `style`, di cómo se construye: `name`, alto de piso, colores, techos, ventanas, rejas, frente del lote.
   Cada valor está explicado en `src/formats/districts.ts`.
4. Corre `npm run check:districts` y míralo con `npm run dev`.

Pon solo lo que viste. Lo contado en fotos de ese barrio lleva `"basis": "measured"`; lo que se puso por parecido,
`"assumed"`, con su `why`. De qué fotos se puede medir: [CONTRIBUTING.md](../CONTRIBUTING.md#reglas).

## Qué puede traer

Lo único que necesita un barrio nuevo es `style.json`. Lo demás se agrega cuando haga falta, en este orden:

| Archivo | Qué es | Cómo se hace |
|---|---|---|
| `style.json` | Sus zonas, cómo se construye y cómo son sus calles | A mano |
| `map.json` | Correcciones de los datos: `buildings` (una casa con otra planta u otro alto, o que no existe), `moves` (una calle corrida) y `levels` (niveles del suelo). En cada una, por qué | A mano, con la foto aérea; entra al armar el mapa (`npm run data`) |
| `fronts.json` | Casas que se reconocen: encima del estilo, lo que se vio en una foto de esa casa | A mano |
| `ground.json` | Suelo propio de una plaza o un parque del barrio | Un guion, como `pipeline/plans/plan_colinas.py` |
| `structures.json` | Barandas, casetas y mobiliario | El mismo guion |
| `plants.json` | Lo plantado | El mismo guion, o `pipeline/plans/plant_grounds.py <barrio>` si hay reglas en `pipeline/plans/planting/<barrio>.json` |
| `verge.json` | El bordillo pintado de su parterre | Un guion, como `pipeline/plans/plan_suburbio.py` |

Un archivo con otro nombre no lo lee nadie, y `npm test` lo dice.

`style.json` lleva `areas` y `style`, y puede llevar estas tablas. Si falta una, `npm run check:districts` dice qué vale en
su lugar:

| Tabla | Qué es |
|---|---|
| `streets` | Desgaste, baldosas de la vereda, pasos cebra y material de las calles |
| `clutter` | Qué parte de los sitios de una vereda lleva arbolito, fundas, tacho o maceta |
| `wires` | Cuántos cables, cruces y acometidas |
| `vendors`, `posters` | Qué parte de las esquinas tiene un puesto, y de los postes, carteles |

## Comprobar

- **`npm run check:districts`** (necesita el mapa): que cada zona exista y sea de un solo barrio, que lo supuesto diga por qué,
  cuántos edificios le tocan y si los colores salen como se midieron.
- **`npm run check`**: tipos y pruebas. Un barrio nuevo suma líneas a las huellas de `tests/golden/`: `npm test -- -u` las guarda. Si
  cambió la línea de otro barrio, algo se movió sin querer.
- **En el juego**, desde el mismo punto y con el mismo lente que una foto de la calle.

Los parques y las plazas que no son de un barrio van en `config/grounds/`, y un lugar modelado, en `config/` con su renglón en
`config/monuments.json` ([arquitectura.md](arquitectura.md#dónde-se-agrega-algo)). Lo de toda la ciudad (`blend`, `fallback`,
pintura) está en `config/districts.json`, y cómo se usa todo esto, en
[edificios.md](edificios.md#fachadas).
