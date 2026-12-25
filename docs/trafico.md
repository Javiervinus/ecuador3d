# Tráfico y peatones

## Tráfico

Carros, taxis amarillos, SUVs, camionetas, furgonetas, camiones, buses, motos y tricimotos circulan por la derecha, en su carril, por las
calles reales alrededor de la cámara: ~400 m, más en las avenidas y menos en los barrios.

El paso `traffic` arma la red desde OSM: ~78 mil tramos entre cruces, con su sentido, sus
carriles, su velocidad (`maxspeed` o la del tipo de vía) y si van por un puente. Los carriles de
OSM se recortan a los que caben en el ancho con que se dibuja la calle
(`config/region.json` → `traffic.laneFitTolerance`).

- **Conducción**: modelo del conductor inteligente (IDM). Los vehículos aceleran hasta su
  velocidad, guardan distancia, frenan antes de doblar según la curva y se detienen ante una
  persona o un carro en la calle.
- **Cruces**: turnos de acceso, como un semáforo adaptativo. Donde se cortan dos calles principales
  hay además rojo y verde fijos (`traffic.junction.lights`), con filas de espera: los tiempos y los
  lugares son un supuesto. Cada poste va a la derecha del que llega, antes de la calle que cruza; si ahí no
  hay sitio y el cruce se queda sin ninguno, se busca más atrás (`traffic.signals.further`).
- **Manejo**: cada quien deja su propia distancia (`care`), frena de a poco (`jerk`) y va un poco
  corrido dentro de su carril (`drift`).
- **Flujo por calle**: no hay aforos abiertos de toda la ciudad, así que se estima como en los
  modelos de transporte. El paso `traffic` simula ~24 mil viajes por el camino más rápido, entre
  orígenes y destinos ponderados por lo construido alrededor (Open Buildings), y cuenta cuántos
  pasan por cada tramo y sentido. Las avenidas principales se llenan y las calles de barrio
  quedan tranquilas (`config/region.json` → `traffic.flow`; `config/traffic.json` →
  `flow`).
- **Hora del día**: una curva horaria con picos de mañana (7-8 h) y de tarde (17-19 h), y muy poco
  tráfico de madrugada (`traffic.hourly`).
- **Rutas**: en cada cruce eligen salida al azar, con preferencia por seguir derecho y por las
  calles más transitadas; los buses solo van por avenidas y paran cada tanto a la derecha
  (`traffic.busStops`). Al doblar siguen un arco entre los dos carriles, con direccional.
- **Qué circula en cada barrio**: más tricimotos y camionetas en el sur, más taxis y buses en el
  centro (`config/vehicles.json` → `zones`). Es un supuesto, no una medida.
- **Luces**: luz de freno siempre; de noche, faros y luces traseras con halos direccionales.
- **Modelos** (`src/vehicles/`, `config/vehicles.json`): sin marcas y hechos por la app al cargar.
  - La carrocería es un volumen descrito por sus perfiles (trompa, capó, costado, cabina); de ahí
    salen la malla y sus reflejos (`shell.ts`). Ventanas, faros, parrilla y juntas se dibujan una vez
    sobre sus cuatro vistas (`skin.ts`), y las tres distancias usan el mismo dibujo.
  - Tres niveles: ~12 mil triángulos a menos de 34 m, ~2.600 hasta 115 m y ~300 más lejos
    (`traffic.detail`). Un dibujo por tipo y nivel; el tráfico y los estacionados comparten mallas y
    material (`fleet.ts`). Las ruedas giran y doblan en el shader.
  - Los estacionados que se tocarían pasan a un tipo más corto o no se dibujan (`parking.apart`).
  - El carro del jugador usa por fuera la misma carrocería (`vehicles.car.exterior`); su interior es
    el de `carModel.ts` y solo se ve en primera persona.

Configuración en `config/traffic.json`.

## Peatones

Gente camina por las veredas y senderos reales alrededor de la cámara (~170 m). Hay más en el
Malecón y en las avenidas del centro, menos en los barrios, y la cantidad cambia según la hora.

El paso `walks` arma la red peatonal: las veredas de cada calle a cada lado, los senderos, los
puentes peatonales y los paseos junto al agua. En cada extremo de un tramo, la red sabe dónde
parar para no pisar la calzada de las otras calles del cruce.

- **Comportamiento**:
  - caminan por su derecha a su ritmo;
  - en las esquinas doblan o cruzan la calle, esperando a que no vengan carros; los carros frenan
    ante quien cruza;
  - algunos se detienen o conversan de a dos;
  - ante la persona que explora se detienen y, si no se mueve, se dan la vuelta;
  - otros están parados: esperando, con el teléfono o vendiendo junto a su carrito;
  - algunos ocupan un lugar fijo: detrás de los puestos de venta, esperando el bus o un cruce, o sentados
    en las bancas y paraderos;
  - rodean columnas, postes, árboles, basura y carros estacionados, y solo pisan la calzada para cruzar.
- **Aspecto**: 23 personas de *Microsoft Rocketbox* (MIT) elegidas para Guayaquil, con estatura, contextura,
  tono y colores de ropa propios de cada una. Algunas llevan mochila o bolsa. Dos iguales casi nunca quedan
  cerca.
- **Cómo se dibujan**: vértices, triángulos y huesos de todas van en texturas, y una sola malla instanciada
  por nivel de detalle (cuatro, de ~8 mil triángulos a ~200) saca de ahí a la persona que le toca. Son los
  mismos dibujos con una persona que con doscientas. Los cambios de nivel se funden con un tramado, y la
  sombra de los cercanos usa el nivel simple. La velocidad de la zancada sale del clip: los pies no patinan.
- **Datos**: `npm run people` (`pipeline/people/build_people.ts`, necesita `ktx`) baja el paquete, comprueba su
  suma y arma `public/people/`: 6,7 MB, que se descargan después de empezar y suben de a poco. También
  arma los personajes Vecino y Vecina (4,8 MB, uno solo al empezar) con dos de esas personas.

Configuración: el comportamiento en `config/pedestrians.json`; las personas, en `config/people.json`.
