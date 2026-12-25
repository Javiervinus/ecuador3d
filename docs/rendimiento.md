# Carga y rendimiento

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
  del juego, con sus sombras (`drawUnseen`). En los navegadores con motor de Safari se estrenan de a pocos por cuadro,
  también jugando (`render.firstDraws`).
- **En Safari los programas los arman unos ayudantes** (`render/three/programHelpers.ts`). Hasta la 27.2 compila de a
  uno, en la misma fila que atiende los cuadros; pero cada worker tiene su propia fila, y el sistema guarda lo que se
  compila en cualquiera. Cuatro workers hacen a la vez el mismo programa que la página va a pedir, con el mismo texto y
  la misma forma, y lo dibujan una vez en una imagen que nadie ve: la página lo encuentra hecho y no se traba. A los
  `restSeconds` sin trabajo se van. Lo que no puedan hacer lo pide la página de a uno. Desde la 27.3 Safari ya los
  compila a la vez y aparte, y no se usa nada de esto (`solvedWith`).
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
