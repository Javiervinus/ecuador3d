# Shaders y renderer

El juego dibuja con `WebGPURenderer` de three.js (versión fija en `package.json`). Donde el
navegador no tiene WebGPU, el mismo renderer usa WebGL2. Los shaders están escritos una sola vez, en
TSL, y three.js los traduce a cada caso. `?renderer=webgl2` fuerza el respaldo para probarlo.

## Dónde está cada cosa

- `render/tsl.ts`: `shared()` (valor común a todo), `own()` y `ownTexture()` (del material),
  `sharedTexture()` y `bake()` (valores de la config escritos en el shader).
- `render/surfaceMaterial.ts`: base de los materiales del mundo. Cada uno devuelve color, rugosidad,
  luz propia y normal en `surface()`. Los dibujos están en `render/shading/`.
- `render/three/`: los arreglos a three.js por dentro, cada uno en su archivo. Los instala `render/renderer.ts` y
  `tests/three.test.ts` avisa cuando una versión nueva cambia lo que usan.
  Los materiales y `render/output.ts` también salen en esa prueba y se quedan en `render/`: extienden three.js por donde
  él lo permite (`setup…`, `contextNode`), no le cambian nada por dentro.
- `render/three/observer.ts`: qué se revisa por objeto en cada cuadro.
- `render/three/instancing.ts`: `InstancedMesh` con un shader por material, no uno por malla.
- `render/warmup.ts`: compila antes de mostrar, también lo escondido.
- `render/three/shaderCache.ts`: conserva los shaders ya compilados. three.js los borra con el último objeto que
  los usa, y al llegar lejos se sueltan todos los tramos a la vez.
- `render/uploads.ts`: sube texturas y geometría de a poco, unos milisegundos por cuadro.

## Reglas que costaron un error

- `onBeforeCompile`, `ShaderMaterial` y `EffectComposer` no funcionan en este renderer.
- Un `Fn` con tipos declarados se comparte entre todos los shaders: solo para funciones puras.
- Los nodos que calcula three.js (`normalWorld`, `positionViewDirection`…) se piden antes de un `If`.
- **Ningún bucle ni `switch` en un programa de píxel del mundo.** Safari ejecuta el programa entero una vez por muestra
  (4 por píxel) si tiene uno, aunque no pase por él: el mundo costaba ocho a diez veces más que en Chrome. Se escriben
  repetidos con `repeat` o `repeatUpTo` (`render/unroll.ts`), y si el cuerpo es grande, en un `Fn` con tipos, para que el
  programa no crezca. `npm run check:loops -- <dirección>` lo revisa en el WGSL final. Los `Loop` que quedan están en
  vértices o en pasadas de una sola muestra (`post.ts`, la imagen de las nubes).
- WebGPU acepta 8 buffers de vértices por dibujo. Con uno más, el cuadro entero sale negro: los
  atributos se intercalan (`setLightAttributes`).
- Una luz que está en una pasada y en la otra no rearma los shaders en cada cuadro. Tiene que estar en
  las dos y cambiar solo su valor (`render/cockpit.ts`).
- `renderer.compileAsync` no compila lo escondido ni lo que está fuera de la vista: usar `compileUnseen`.
- Un material que lee una textura o un dato nuevo tiene que avisarlo: textura con `ownTexture` o
  `sharedTexture`, dato con `setData`. Si no, el cambio no llega a la pantalla.
- Lo que aparece jugando pasa por `uploads` antes de entrar en la escena: subirlo al dibujarlo traba la
  imagen. Las imágenes se decodifican como `ImageBitmap`, no como imagen de la página.
- `markStill` es para lo que no se mueve ni cambia de forma. Un atributo que se actualiza lo descarta.
- El azar por `fract(sin())` se redondea distinto según la tarjeta gráfica: lo que la geometría y el
  shader deban saber por igual se calcula una vez en la CPU y viaja como atributo o en una tabla
  (`formats/relief.ts` describe la de las fachadas con volumen).
- El pase de sombras usa otro material: un `positionNode` no puede leer valores de `own()`, solo de
  `shared()`. Además, la cámara es la del sol: lo que depende de la distancia usa `reliefView.uEye`. Los paños de un
  solo lado sí miran `cameraPosition`: en ese pase se quita el que le da la espalda al sol, y el muro liso, que está
  delante, deja la misma sombra.
- Lo que no se va a ver no se calcula: una cara de espaldas al sol no lee el mapa de sombras (`render/sunLight.ts`),
  un material que se mezcla lee su segunda textura solo donde de verdad se mezcla (`sampleMaterial`), y el paño de una
  pared que nadie puede ver por detrás no pinta su reverso (`ONE_SIDED`; cuáles son, en `lids`,
  `world/relief/build.ts`). Al agregar una lectura de textura, ponerla dentro del `If` que la usa.
- La tabla de las fachadas con volumen va en 32 bits (`RGBAIntegerFormat` + `UnsignedIntType`).

El límite suele ser el procesador: cada objeto dibujado cuesta. Conviene juntar mallas o usar instancias.
