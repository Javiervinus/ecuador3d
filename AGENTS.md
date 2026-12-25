# Ecuador 3D: para quien programa con un agente

Las reglas para aportar están en [CONTRIBUTING.md](CONTRIBUTING.md) y cómo funciona cada parte, en
[docs/](docs/como-funciona.md). Dónde vive cada cosa y por qué, en [docs/arquitectura.md](docs/arquitectura.md).
Aquí va solo lo que hay que saber antes de tocar el código.

## Antes de dar algo por hecho

`npm run check` tiene que pasar. Corre tipos, pruebas y armado, y no necesita los datos del mapa.
Antes de publicar, además, `npm run check:release`: abre el juego y lo compara con la versión publicada.

## Quién importa a quién

| Carpeta | No importa |
| --- | --- |
| `src/core/` | A nadie, tampoco `three` |
| `src/render/` | `world/`, `vehicles/`, `player/`, `ui/`, `meter/` |
| `src/world/`, `src/vehicles/`, `src/player/` | `ui/`, `meter/` |
| `src/app/`, fuera de `boot/` | `boot/`, tampoco sus tipos |

A `src/app/` solo la importa `main.ts`: une las piezas, y ninguna la necesita.

Tampoco hay vueltas: si A importa a B, B no importa a A. Lo revisa `.oxlintrc.json`.

## Topes

- Una función: hasta 80 líneas, 6 parámetros y 20 caminos.
- Lo que ya se pasaba está anotado en `tests/limits.json`, y solo baja. Un archivo nuevo nace sin avisos.
- `npm run limits` guarda lo que bajó. Un archivo movido se lleva los suyos. No edites `limits.json` a mano.

## Huellas

`tests/golden/` guarda la forma exacta de cada lugar, casa, calle y suelo, y lo que contesta la física. Si una prueba
dice que cambió algo que no tocaste, el error está en tu cambio: no la actualices.

## Commits

- Mover y cambiar van en commits separados. El que mueve deja las huellas iguales.
- Mensajes en inglés, con [Conventional Commits](https://www.conventionalcommits.org/es/v1.0.0/).

## El repositorio es público

Nada privado en código, documentos ni commits: claves, rutas de tu máquina, direcciones internas ni datos personales.
