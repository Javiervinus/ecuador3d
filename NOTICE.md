# Ecuador 3D — aviso de licencia

Copyright © 2026 Javier Vinueza ([@Javiervinus](https://github.com/Javiervinus)) y quienes aportan
al proyecto.

## Código

El código de Ecuador 3D es software libre: puedes redistribuirlo y modificarlo bajo los términos de
la **GNU Affero General Public License** publicada por la Free Software Foundation, versión 3 o (a
tu elección) cualquier versión posterior, con los términos adicionales de abajo. Se distribuye sin
ninguna garantía. El texto completo está en [LICENSE](LICENSE).

En resumen: puedes usarlo para lo que quieras, incluso cobrando por servicios, pero si publicas o
pones en línea una versión modificada, tienes que publicar su código con esta misma licencia.

### Términos adicionales (sección 7 de la AGPL-3.0)

Estos términos aplican a todo el código de este repositorio y a las versiones que se hagan a partir
de él:

1. **Crédito visible (7b).** Toda versión, modificada o no, debe mantener en su pantalla de
   créditos (o en un lugar igual de visible de su interfaz) el aviso *"Ecuador 3D, creado por Javier
   Vinueza"* con un enlace a <https://github.com/Javiervinus/ecuador3d>, junto con el aviso de
   licencia y de ausencia de garantía que ya muestra la app.
2. **No presentarse como el original (7c).** Las versiones modificadas deben indicar de forma
   razonable que lo son y no pueden presentarse como la versión original ni como publicadas por su
   autor.
3. **Nombre y logo (7e).** Esta licencia no da derechos sobre el nombre "Ecuador 3D" ni sobre sus
   logos: una versión modificada que se publique debe usar otro nombre (puede decir que está
   "basada en Ecuador 3D").

<details>
<summary>English version of the additional terms</summary>

1. **Attribution (7b).** Every version, modified or not, must preserve in its credits screen (or an
   equally visible place in its user interface) the notice *"Ecuador 3D, created by Javier
   Vinueza"* with a link to <https://github.com/Javiervinus/ecuador3d>, together with the license and
   no-warranty notice the app already displays.
2. **No misrepresentation of origin (7c).** Modified versions must be marked in reasonable ways as
   different from the original version and may not be presented as the original or as published by
   its author.
3. **Name and logo (7e).** This license grants no rights to the name "Ecuador 3D" or its logos: a
   published modified version must use a different name (it may say it is "based on Ecuador 3D").

</details>

## Contenido propio

Los textos de las fichas de lugares (`config/places.json`), las fotos propias y los modelos hechos a
mano para el proyecto se publican bajo
[Creative Commons Atribución-CompartirIgual 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.es)
(CC BY-SA 4.0), salvo que el archivo diga otra cosa.

## Datos y materiales de terceros

No son parte de esta licencia y conservan la suya; la app los acredita en **Pausa → CRÉDITOS**:

- Mapas y calles: © colaboradores de OpenStreetMap ([ODbL](https://opendatacommons.org/licenses/odbl/)).
- Edificios, agua y negocios: Overture Maps Foundation (licencias de cada tema: ODbL / CDLA).
- Alturas: Google Open Buildings 2.5D Temporal (CC BY 4.0).
- Relieve: Copernicus DEM GLO-30 (© DLR e.V. y © Airbus Defence and Space, bajo COPERNICUS).
- Árboles: Meta y World Resources Institute, High Resolution Canopy Height Maps (CC BY 4.0).
- Imagen satelital: © Esri, Maxar, Earthstar Geographics (uso no comercial con atribución).
- Fachadas con foto (`public/facades/`): obras derivadas de panorámicas de
  [Mapillary](https://www.mapillary.com/) ([CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.es)),
  con la misma licencia; cada foto y su autor, en el `manifest.json` de su carpeta. El logo de Mapillary
  es una marca de su dueño y solo se usa para dar el crédito.
- Fotos de las fichas: Wikimedia Commons (cada ficha muestra autor y licencia).
- Letras de los letreros (`public/signs/letters.png`): Bebas Neue (© Dharma Type) y Lilita One (© Juan
  Montoreano), bajo la [SIL Open Font License 1.1](https://openfontlicense.org/).
- Materiales con relieve (`public/textures/material-*.ktx2`: asfalto, veredas, enlucidos, bloque, ladrillo, zinc, teja,
  césped y tierra): [Poly Haven](https://polyhaven.com/textures) (CC0). La lista exacta está en `config/materials.json`.
- Lector de texturas comprimidas (`public/basis/`): Basis Universal, © Binomial LLC (Apache 2.0).
- Personaje Humano y clips de correr, saltar, nadar y manejar: Quaternius, Universal Base Characters y Universal Animation Library (CC0).
- Peatones (`public/people/`): [Microsoft Rocketbox](https://github.com/microsoft/Microsoft-Rocketbox), © 2020 Microsoft (MIT),
  convertidos a glTF por [rocketbox-threejs](https://github.com/ch-bas/rocketbox-threejs) (MIT). La lista exacta está en
  `config/people.json` y la licencia, en `public/people/LICENSE-ROCKETBOX.md`.
- Estatuas de La Rotonda (`public/monuments/`): esculpidas por `pipeline/sculpture/build_rotonda.ts` sobre un cuerpo de Microsoft
  Rocketbox, © 2020 Microsoft (MIT); la licencia, en `public/monuments/LICENSE-ROCKETBOX.md`.
