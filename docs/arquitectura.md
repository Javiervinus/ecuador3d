# Arquitectura

Dónde vive cada cosa del código y por qué está así. Qué hace cada parte de la ciudad está en
[como-funciona.md](como-funciona.md) y las reglas de los shaders, en [shaders.md](shaders.md). Si un cambio
mueve algo de lugar, este documento cambia en el mismo commit.

## Contenido

1. [De los datos a la pantalla](#de-los-datos-a-la-pantalla)
2. [Carpetas](#carpetas)
3. [La entrada](#la-entrada)
4. [Un cuadro](#un-cuadro)
5. [Un lugar modelado](#un-lugar-modelado)
6. [Dónde se agrega algo](#dónde-se-agrega-algo)
7. [Pruebas](#pruebas)
8. [Decisiones](#decisiones)

## De los datos a la pantalla

```mermaid
flowchart LR
  A[Datos abiertos] --> B[pipeline/]
  B --> C[public/world/]
  C --> D[Workers<br>casas, calles, suelo, fotos]
  E[config/] --> D
  E --> F[world/<br>lugares, puentes, árboles]
  D --> G[render/uploads.ts<br>sube de a poco]
  F --> G
  G --> H[Tarjeta gráfica]
```

- **`pipeline/`** corre en la computadora de quien publica: baja los datos y escribe `public/world/`, que no está
  en git.
- **`config/`** tiene todo lo que se puede ajustar: medidas, colores, distancias y cada lugar modelado. Cada tema
  tiene su archivo (`water.json`, `trees.json`), y `game.json` guarda lo general. `region.json` también tiene
  `buildings`, `bridges`, `water` y `trees`: ahí dice cómo se **hacen** los datos del mapa, no cómo se ven.
- **Los workers** (`buildingWorker`, `roadWorker`, `lampWorker`, `imageryWorker`) reciben un tramo del mapa y
  devuelven listas de números listas para la tarjeta. Así armar una cuadra no detiene el juego. Al abrir ayudan dos más:
  `yardWorker` arma las carrocerías de los carros, y `programWorker`, los programas de la tarjeta en Safari
  ([rendimiento.md](rendimiento.md)).
- **Nada entra en la escena sin pasar por `render/uploads.ts`:** subirlo al dibujarlo traba la imagen.

## Carpetas

| Carpeta | Qué hay | No importa |
|---|---|---|
| `src/main.ts` | El orden de la entrada, nada más | |
| `src/app/boot/` | Cada paso de la entrada en su archivo. Solo la importa `main.ts` | |
| `src/app/play/` | Un cuadro: `turns.ts` y `loop.ts` dicen el orden, y `systems.ts`, qué se actualiza del mundo | `boot/`, tampoco sus tipos |
| `src/app/` | Lo demás que une las piezas al jugar: suelo y choques, personaje, viajes y pantallas | `boot/`, tampoco sus tipos |
| `src/core/` | Lo que no sabe de 3D: descargas, orden de carga, teclas, ajustes, reparto del tiempo por cuadro | A nadie, tampoco `three` |
| `src/render/` | La imagen: renderer, luz, materiales, calidad y los arreglos a three.js | `world/`, `vehicles/`, `player/`, `ui/`, `meter/` |
| `src/world/` | La ciudad: casas, calles, terreno, lugares, puentes, tráfico y gente | `ui/`, `meter/` |
| `src/world/places/` | Lo común de los lugares modelados: sus tipos (`list.ts`), su índice (`summarize.ts`), lo que le dan a la ciudad antes de llegar (`city.ts`), cómo llega cada uno (`arriving.ts`) y por dónde se camina y se choca (`physics.ts`) | `ui/`, `meter/` |
| `src/vehicles/`, `src/player/` | El carro, y el personaje con su cámara | `ui/`, `meter/` |
| `src/ui/` | HUD, mapa, pausa, buscador y táctil | |
| `src/meter/` | El medidor de rendimiento (`?medir=`) | |
| `src/dev/` | Las fotos y medidas de la consola de pruebas (`__gye`), que no se publica | |
| `server/` | Lo que corre al armar la app y en Cloudflare | |
| `pipeline/` | Lo que hace los datos: `build_world.py` corre los pasos del mapa, que están en `pipeline/world/` | |
| `pipeline/streets/` | Cuánto se angosta cada calle donde las casas no dejan vereda (`npm run streets`) | |
| `pipeline/plans/` | Lo que se corrió una vez para sacar la config de un barrio, y sus reglas (`planting/`) | |
| `pipeline/sculpture/`, `pipeline/people/`, `pipeline/textures/` | Las estatuas, la gente, y las texturas y letras | |
| `pipeline/checks/` | Las revisiones de barrios, cercas y materiales | |
| `tests/`, `tools/` | Las pruebas, y lo que se revisa antes de publicar | |

Los límites entre carpetas los revisa `.oxlintrc.json`. Tampoco hay vueltas: si A importa a B, B no importa a A.

## La entrada

Lo primero que abre `main.ts`, después de con qué se avisa un fallo, es `core/profile`: ajusta la config al aparato, y
tiene que hacerlo antes de que otro módulo la lea. Lo cuida `tests/entry.test.ts`. Después, en este orden; cada paso
empieza apenas tiene lo suyo, sin esperar a los demás. Los archivos son de `src/app/boot/`:

| | Qué pasa | Dónde |
|---|---|---|
| 1 | Se piden los archivos y se abre la tarjeta gráfica | `askFirst` (`firstAsks.ts`), `openRenderer` (`openRenderer.ts`) |
| 2 | Relieve, suelos propios, túneles, puentes y los lugares que se ven desde toda la ciudad; los demás llegan al acercarse | `loadCity` (`loadCity.ts`) los pide con `askCity` (`cityJobs.ts`) y los arma `LandJobs` (`landJobs.ts`) |
| 3 | Casas y calles de alrededor, en los workers | `raiseCity` (`raise.ts`) |
| 4 | Lo que depende de las calles: veredas, árboles, cables y postes | `dressCity` (`dress.ts`) |
| 5 | Quien juega, sus viajes y las pantallas; y se le pone donde empieza | `openGame` (`openGame.ts`), `prepareNearby` (`prepareNearby.ts`) |
| 6 | Detrás de la pantalla de carga: los programas de lo que se va a ver, el tráfico y la gente | `startPlaying` (`startPlaying.ts`), `startWork` (`startWork.ts`), `workBehind` (`behind.ts`) |
| 7 | Se abre el telón cuando lo cercano está completo (`prewarm.gate`) | `EntryGate` (`entryGate.ts`) |

Los pasos 2 a 4 van dentro de `loadCity`.

## Un cuadro

El orden importa: cada paso usa lo que dejó el anterior. `Loop.frame` (`loop.ts`) empieza cada cuadro, y
`Turns.played` (`turns.ts`) hace los pasos 2 a 6. Los archivos son de `src/app/play/`, salvo que se diga otra cosa:

| | Qué pasa | Dónde |
|---|---|---|
| 1 | Teclas de las pantallas. En pausa el mundo no avanza, y solo se dibuja si algo cambió a la vista | `ScreenKeys` (`src/app/screenKeys.ts`), `Turns.paused` (`turns.ts`) |
| 2 | La hora, y lo que se pide con una tecla: cambiar de personaje, subir al carro | `Hours` (`hours.ts`), `Actions` (`actions.ts`) |
| 3 | El cuerpo, a pie o en el carro, con sus choques; y la cámara detrás | `Body` (`body.ts`) |
| 4 | El mundo: luz, alumbrado, lugares, plantas, gente, tráfico y agua | `World` (`world.ts`), una fila por sistema en `systems.ts` |
| 5 | La carga: qué pedir y qué soltar según hacia dónde se va | `loadRows` (`systems.ts`), `src/core/course.ts` |
| 6 | HUD y mapa | `Status` (`status.ts`), `Maps` (`src/app/maps.ts`) |
| 7 | Dibujar, y con lo que sobra del cuadro subir lo que llegó | `View` (`view.ts`), `src/core/frameBudget.ts` |

Las piezas de un cuadro se juntan una sola vez, al entrar: `openLoop`, `openView` y `openWorld`, en `src/app/boot/`.

## Un lugar modelado

Un lugar es un archivo en `config/sites/` o `config/streets/` con un `type`, y cada tipo es un archivo de
`src/world/` que cumple `PlaceType` (`placeKit.ts`):

| Función | Qué hace |
|---|---|
| `check` | Revisa los datos al armar el juego y dice qué está mal, con nombre |
| `signs`, `lights`, `clear` | Letreros, luces y dónde no va nada de los datos |
| `whole` | Le suma a su archivo lo que tiene en otros (las casas de una urbanización) |
| `load` | Baja lo que pesa aparte (figuras esculpidas) |
| `build` | Lo arma por pasos, con las piezas del `PlaceKit` |
| `landmark: true` | Se ve desde toda la ciudad: se arma entero al abrir y no se suelta (Palacio, faro, rueda) |

Ningún archivo de un lugar viaja con el código. Lo que la ciudad necesita saber de cada uno antes de que llegue el suyo
(dónde está, su alto, sus letreros, luces, árboles y despejes) sale de un índice que se calcula al armar el juego
(`virtual:places`, `server/placesIndex.ts`). Sumar un lugar le agrega a la primera descarga su renglón en el índice y la
dirección de su archivo, nada más. Con `npm run dev`, el índice se rehace al guardar.

Al acercarse se baja su archivo y `build` corre dos veces: primero solo cuenta la física, para que nadie atraviese un
edificio que todavía no se ve, y después arma lo que se dibuja. Al alejarse se suelta lo que se dibuja y su archivo; la
física se queda. Si el archivo no llega, se avisa y se pide otra vez a los `restSeconds` (`config/retry.json`). Todos los
lugares pasan por aquí, sin excepciones, menos los `landmark`, que vienen enteros en el índice.

Lo que se reparte por las calles espera a los lugares de su tramo (`Monuments.stand`, `Monuments.settled`), así queda igual
aunque un lugar llegue tarde.

Lo que más se usa del `PlaceKit`:

| Pieza | Para qué |
|---|---|
| `block`, `box`, `circle`, `ring`, `post`, `ground` | La física: qué se choca, qué se trepa y qué se pisa |
| `near`, `far` | Lo que solo se ve de cerca, o de lejos |
| `site(x, z)` | Un pedazo con su propia física y sus propias distancias: un lugar grande no se recorre entero |
| `finish` | El material con otro acabado: vidrio, metal, calado |
| `footing(radius, samples)` | El suelo más alto y el más bajo alrededor: dónde se asienta y hasta dónde baja su pie |
| `tree`, `palm`, `seat`, `car` | Lo que la ciudad dibuja junto con lo suyo |
| `live.each(parts, step)` | Lo que se mueve o se prende en cada cuadro. `step` recibe los segundos que lleva andando el mundo y si hay luces: nunca un reloj propio, así dos partidas en el mismo segundo se ven iguales |
| `live.reflect(count, write)` | Luces que se reflejan en el río |

`live` es solo para los `landmark`: se junta mientras se abre el juego.

## Dónde se agrega algo

| Para agregar | Se toca |
|---|---|
| Un lugar de un tipo que ya existe | Su archivo en `config/` y un renglón en `config/monuments.json` → `list` |
| Un tipo de lugar | Un archivo en `src/world/` con su `PlaceType`, y su nombre en `PLACE_TYPES` (`places/list.ts`) |
| Un barrio con su estilo de casas | Una carpeta en `config/districts/` ([barrios.md](barrios.md)) |
| Un dibujo de material | `src/render/shading/`, y se usa desde `surface()` del material |
| Algo que cambia en cada cuadro | Una fila en `src/app/play/systems.ts`, en su grupo |
| Un paso de la entrada | Un archivo en `src/app/boot/`, y su llamada donde le toca |
| Un ajuste | `config/`, nunca un número en el código |

## Pruebas

| Comando | Qué mira | Necesita |
|---|---|---|
| `npm run check` | Tipos, huellas, límites y armado. Lo corre también GitHub | Nada |
| `npm run check:release` | El juego de verdad contra la versión publicada, antes de publicar | El mapa y Chrome con WebGPU |

**Las huellas** (`tests/golden/`) resumen la forma exacta de cada lugar, casa, calle, suelo y túnel, lo que contesta
su física y qué se mueve. No dicen si algo está bien: dicen que cambió, y qué. También vigilan las partes de three.js
que el juego usa por dentro (`golden/three.txt`): al subir su versión, dicen qué hay que volver a leer.

**`check:release`** junta lo que solo se ve jugando:

- **mapa**: que `public/world` sea el publicado, archivo por archivo (`tools/release/map.sums`). El mapa no está en git
  y no se puede volver a sacar igual, porque sus fuentes cambian a diario. Cuando cambia a propósito, `npm run map:sums`
  escribe la huella otra vez, en el mismo commit.
- **fotos**: las mismas vistas de día, con lluvia y de noche, punto por punto; y que cambiar la hora sin moverse dé lo
  mismo que llegar a esa hora.
- **juego**: camina, salta, choca, maneja, pausa, busca y viaja solo, y compara cada paso.
- **tarjeta**: después de cuatro viajes no puede quedar más en la tarjeta gráfica.
- **velocidad**: cuánto tarda en entrar y en hacer cada cuadro, por turnos con la publicada.
- **bucles** y **barrios**: `check:loops` y `check:districts`.

Si una foto tenía que cambiar, se dice cuál: `npm run check:release -- --expected palacio`.

## Decisiones

- **Sin marco de juego ni ECS.** Hay unos treinta sistemas, casi todos únicos, y lo que se repite por miles ya va en
  listas compactas. Cambiarlo costaría una reescritura para ganar lo que ya está.
- **Un solo renderer, WebGPU, con WebGL2 de respaldo.** Los shaders se escriben una vez, en TSL.
- **three.js con versión exacta y arreglado por dentro.** Los arreglos están en `src/render/` y cada uno viene de una
  medida, casi siempre en Safari. Se mueven, no se reescriben.
- **La física de un lugar se arma entera antes de dibujarlo, y un viaje espera la de su destino.** Así viajar o caer en cualquier punto nunca atraviesa nada.
- **Todo se decide con números.** Un cambio de rendimiento se mide antes y después en el mismo equipo.
- **Nombres en inglés, explicaciones en español.** Un comentario dice por qué, no qué.
