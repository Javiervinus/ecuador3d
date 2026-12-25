# Publicar

La versión pública está en https://ecuador3d.javiervinueza.workers.dev, un Worker de Cloudflare
configurado en `wrangler.jsonc`. Las direcciones anteriores, `kuntur3d.javiervinueza.workers.dev`
y `guayaquil-3d.javiervinueza.workers.dev`, redirigen a esta.

Primero, la revisión completa contra la versión publicada. Necesita los datos del mapa y un Chrome con WebGPU abierto
con `--remote-debugging-port=9222`; mientras corre, la tarjeta gráfica tiene que estar libre:

```bash
npm run check:release
```

Qué mira cada parte está en [arquitectura.md](arquitectura.md#pruebas). Después:

```bash
npm run deploy   # revisión de tipos + vite build + los archivos de la versión anterior + wrangler deploy
```

Wrangler sube solo los archivos que cambiaron.

## Direcciones anteriores

Cada dirección vieja es un Worker aparte con el mismo nombre que ella, que solo corre
`server/cloudflare/redirect.ts`: responde con una redirección 301 a la dirección nueva y conserva
la ruta y la búsqueda, así que los links compartidos con `?lat=&lon=` siguen abriendo el mismo
punto. Tiene su propia configuración, `server/cloudflare/redirect.wrangler.jsonc`, sin assets. Si
la dirección cambia otra vez, se vuelven a publicar apuntando directo a la nueva, para que nadie
pase por dos redirecciones:

```bash
npx wrangler deploy -c server/cloudflare/redirect.wrangler.jsonc --name kuntur3d --var TARGET:<origen nuevo>
npx wrangler deploy -c server/cloudflare/redirect.wrangler.jsonc --name guayaquil-3d --var TARGET:<origen nuevo>
```

## Cómo se sirve

- **Archivos estáticos**: la app y los datos del mundo (`dist/`, que incluye lo que `npm run data`
  genera en `public/`) se sirven como *assets* desde la red de Cloudflare, sin pasar por el
  Worker. La red tiene nodos en Guayaquil y Quito.
- **Worker** (`server/cloudflare/worker.ts`): atiende solo lo que no es un archivo, que es la ruta
  que expande los links cortos de Google Maps (`server/edge/resolveMapLink.ts`, el mismo código
  que usa el servidor de desarrollo).
- **Imagen satelital**: en producción los tiles se piden directo a Esri, que permite CORS. En
  desarrollo pasan por un proxy con caché (`server/tileProxy.ts`).
- **Caché**: `public/_headers` deja un año en caché los archivos de `/assets`, que llevan un hash
  en el nombre.
- **Con el juego abierto desde antes**: cada versión sirve solo sus archivos, y una página vieja pide los suyos mientras
  se juega. Por eso los de `/assets` se quedan siete días después de que otra versión los reemplaza
  (`server/cloudflare/keepAssets.ts`, parte de `npm run deploy`). La lista publicada, `/assets/files.json`, dice
  desde cuándo sobra cada uno.
- **Peso**: `npm run build` reescribe en `dist/` los archivos grandes del mapa (`server/packWorld.ts`), sin
  perder ni un dato: el relieve, los postes, los estacionados y las redes de gente y tráfico salen como
  `*.packed` (cada número como diferencia con el de la fila anterior, y gzip: `src/core/packed.ts`), y las
  calles en dos partes, la de entrar y la de ya jugando. Los nombres los pone el manifest publicado. Hace
  falta porque Cloudflare comprime el texto, no los archivos binarios. `public/` queda como estaba: el
  pipeline y el juego en desarrollo leen siempre los archivos de ahí.
- **Texturas en dos partes**: la vista general del teléfono, el color y el relieve de los materiales salen además partidos
  (`-half.ktx2` y `-rest.bin`, `src/core/splitTexture.ts`). La primera se abre sola, a la mitad de tamaño; con la segunda
  se arma el archivo entero. El manifest dice cuáles (`split`).
- **Si un archivo no llega** (justo después de publicar, la red puede responder 404 un rato), la
  página espera, pregunta otra vez y sigue sola: el programa principal, sus partes, los workers y los
  datos sin los que no se entra. Con una versión vieja abierta, se recarga para tomar la nueva. Al
  final de los intentos avisa, con un botón para probar otra vez. Las esperas, los topes y los textos
  están en `config/retry.json`; el código, en `src/core/pageRetry.ts` (va escrito dentro del HTML,
  porque es lo único que hay si falta el programa) y `src/core/retry.ts`.
- **Vista previa al compartir** (WhatsApp, Facebook, X…): el título, la descripción y la imagen
  (`public/og.jpg`, 1200 × 630) salen de `config/game.json` → `app.share`. El plugin
  `server/shareMeta.ts` los escribe en el HTML al armar la app.

## Límites

- El plan gratuito admite hasta 20 000 archivos (hoy ~9 500) y 25 MB por archivo. Por eso el
  relieve se guarda comprimido: 4,7 MB en vez de 29 MB (ver el paso `terrain` en
  [como-funciona.md](como-funciona.md#pipeline-de-datos)).
- Los datos del mundo no están en Git. La integración continua (`.github/workflows/ci.yml`)
  revisa los tipos y arma la app, pero no publica. Publicar desde CI requeriría generar los
  datos ahí o alojarlos aparte (`worldUrl` en `config/game.json`).
