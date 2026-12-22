import * as THREE from 'three/webgpu';

/** Un cartel de papel: letras inventadas, sin teléfonos ni marcas. */
export interface PosterStyle {
  style: string;
  lines: string[];
  paper: string;
  ink: string;
}

export interface PlateAtlasConfig {
  size: number[];
  font: string;
  posters: PosterStyle[];
  /** Tablero de cada puesto: texto, fondo y letras. */
  boards: Record<string, string[]>;
}

/** Esquina de abajo a la izquierda y tamaño, en uv, y ancho sobre alto. */
export interface PlateRect {
  uv: [number, number, number, number];
  aspect: number;
}

type Draw = (c: CanvasRenderingContext2D, w: number, h: number) => void;

const RED = '#c21f1f';
const WHITE = '#f4f3ee';
const BLACK = '#141517';

/** Letras centradas en (x, y), angostadas si no caben en `room`. */
function write(c: CanvasRenderingContext2D, text: string, x: number, y: number, size: number, room: number, color: string, font: string, weight = 700): void {
  c.font = `${weight} ${size}px ${font}`;
  c.fillStyle = color;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  const width = c.measureText(text).width;
  c.save();
  c.translate(x, y);
  c.scale(Math.min(1, room / width), 1);
  c.fillText(text, 0, 0);
  c.restore();
}

/** Flecha horizontal con una o dos puntas; `way` −1 mira a la izquierda. */
function arrow(c: CanvasRenderingContext2D, w: number, h: number, way: number, both: boolean): void {
  const [x0, x1, y, shaft, head] = [w * 0.06, w * 0.94, h / 2, h * 0.27, h * 0.42];
  c.beginPath();
  const tip = (x: number, s: number): void => {
    c.lineTo(x - s * head, y - s * shaft);
    c.lineTo(x - s * head, y - s * head);
    c.lineTo(x, y);
    c.lineTo(x - s * head, y + s * head);
    c.lineTo(x - s * head, y + s * shaft);
  };
  c.moveTo(both || way < 0 ? x0 + head : x0, y - shaft);
  if (both || way > 0) tip(x1, 1);
  else {
    c.lineTo(x1, y - shaft);
    c.lineTo(x1, y + shaft);
  }
  if (both || way < 0) tip(x0, -1);
  else c.lineTo(x0, y + shaft);
  c.closePath();
  c.fillStyle = WHITE;
  c.fill();
}

function signs(font: string): Record<string, [number, number, Draw]> {
  const way = (dir: number, both: boolean, text: string): Draw => (c, w, h) => {
    c.fillStyle = BLACK;
    c.fillRect(0, 0, w, h);
    c.strokeStyle = WHITE;
    c.lineWidth = 3;
    c.strokeRect(5, 5, w - 10, h - 10);
    arrow(c, w, h, dir, both);
    write(c, text, w / 2 + (both ? 0 : dir * -h * 0.08), h / 2 + 2, h * 0.36, w * 0.56, BLACK, font, 800);
  };
  const octagon = (c: CanvasRenderingContext2D, w: number, inset: number): void => {
    const [r, k] = [w / 2 - inset, Math.tan(Math.PI / 8)];
    c.beginPath();
    for (const [x, y] of [[-1, -k], [-k, -1], [k, -1], [1, -k], [1, k], [k, 1], [-k, 1], [-1, k]]) c.lineTo(w / 2 + x * r, w / 2 + y * r);
    c.closePath();
  };
  return {
    left: [230, 84, way(-1, false, 'UNA VÍA')],
    right: [230, 84, way(1, false, 'UNA VÍA')],
    both: [230, 84, way(1, true, 'DOBLE VÍA')],
    pare: [150, 150, (c, w) => {
      octagon(c, w, 2);
      c.fillStyle = WHITE;
      c.fill();
      octagon(c, w, 8);
      c.fillStyle = RED;
      c.fill();
      write(c, 'PARE', w / 2, w / 2 + 3, w * 0.36, w * 0.76, WHITE, font, 800);
    }],
    parking: [120, 164, (c, w, h) => {
      c.fillStyle = WHITE;
      c.fillRect(0, 0, w, h);
      c.strokeStyle = BLACK;
      c.lineWidth = 2;
      c.strokeRect(4, 4, w - 8, h - 8);
      write(c, 'E', w / 2, w * 0.47, w * 0.56, w, BLACK, font, 800);
      c.strokeStyle = RED;
      c.lineWidth = w * 0.085;
      c.beginPath();
      c.arc(w / 2, w * 0.46, w * 0.34, 0, Math.PI * 2);
      c.moveTo(w / 2 - w * 0.24, w * 0.22);
      c.lineTo(w / 2 + w * 0.24, w * 0.7);
      c.stroke();
      write(c, 'NO', w / 2, h * 0.76, h * 0.1, w * 0.84, RED, font, 800);
      write(c, 'ESTACIONAR', w / 2, h * 0.88, h * 0.11, w * 0.84, RED, font, 800);
    }],
    bus: [120, 160, (c, w, h) => {
      c.fillStyle = '#1c5a96';
      c.fillRect(0, 0, w, h);
      c.fillStyle = WHITE;
      c.fillRect(w * 0.14, h * 0.09, w * 0.72, h * 0.6);
      c.fillStyle = '#1c5a96';
      // Un bus de frente.
      c.beginPath();
      c.roundRect(w * 0.26, h * 0.15, w * 0.48, h * 0.42, 8);
      c.fill();
      c.fillRect(w * 0.3, h * 0.55, w * 0.09, h * 0.08);
      c.fillRect(w * 0.61, h * 0.55, w * 0.09, h * 0.08);
      c.fillStyle = WHITE;
      c.fillRect(w * 0.31, h * 0.22, w * 0.38, h * 0.17);
      c.beginPath();
      c.arc(w * 0.35, h * 0.49, w * 0.035, 0, 7);
      c.arc(w * 0.65, h * 0.49, w * 0.035, 0, 7);
      c.fill();
      write(c, 'PARADA', w / 2, h * 0.84, h * 0.15, w * 0.84, WHITE, font, 800);
    }],
  };
}

function poster({ style, lines, paper, ink }: PosterStyle, font: string): Draw {
  return (c, w, h) => {
    c.fillStyle = paper;
    c.fillRect(0, 0, w, h);
    const heads = style === 'photo' ? h * 0.13 : h * 0.17;
    let y = h * 0.16;
    if (style === 'party') {
      c.fillStyle = ink;
      for (let k = 0; k < 9; k++) {
        c.beginPath();
        c.moveTo((k / 8) * w - 9, 0);
        c.lineTo((k / 8) * w + 9, 0);
        c.lineTo((k / 8) * w, h * 0.08);
        c.fill();
      }
      y = h * 0.22;
    }
    lines.slice(0, 2).forEach((line, k) => write(c, line, w / 2, y + k * heads * 1.08, heads, w * 0.88, ink, font, 800));
    y += heads * 2.1;
    if (style === 'photo') {
      c.fillStyle = '#8f9296';
      c.fillRect(w * 0.2, y - heads * 0.4, w * 0.6, h * 0.36);
      c.fillStyle = '#4e5156';
      c.beginPath();
      c.ellipse(w * 0.5, y + h * 0.17, w * 0.14, h * 0.11, 0, 0, 7);
      c.moveTo(w * 0.38, y + h * 0.1);
      c.lineTo(w * 0.41, y - h * 0.01);
      c.lineTo(w * 0.48, y + h * 0.07);
      c.moveTo(w * 0.62, y + h * 0.1);
      c.lineTo(w * 0.59, y - h * 0.01);
      c.lineTo(w * 0.52, y + h * 0.07);
      c.fill();
      y += h * 0.4;
    }
    write(c, lines[2], w / 2, Math.min(y + h * 0.04, h * 0.76), h * 0.09, w * 0.84, ink, font, 600);
    // Tiritas para arrancar, dobladas cada una a su manera.
    if (style === 'plain' || style === 'photo') {
      c.strokeStyle = 'rgba(0,0,0,0.35)';
      c.lineWidth = 1.5;
      for (let k = 1; k < 7; k++) {
        c.beginPath();
        c.moveTo((k / 7) * w, h * 0.83);
        c.lineTo((k / 7) * w, h);
        c.stroke();
      }
      c.clearRect((2 / 7) * w, h * 0.84, w / 7, h);
      c.clearRect((5 / 7) * w, h * 0.84, w / 7, h);
    }
    // Sol y lluvia.
    const stain = c.createLinearGradient(0, 0, w * 0.4, h);
    stain.addColorStop(0, 'rgba(120,105,70,0.05)');
    stain.addColorStop(0.7, 'rgba(120,105,70,0.16)');
    stain.addColorStop(1, 'rgba(90,75,50,0.3)');
    c.globalCompositeOperation = 'source-atop';
    c.fillStyle = stain;
    c.fillRect(0, 0, w, h);
    c.globalCompositeOperation = 'source-over';
  };
}

/** Señales de tránsito, carteles de papel y tableros de los puestos, dibujados en una sola textura. */
export class PlateAtlas {
  readonly texture: THREE.CanvasTexture;
  readonly posters: PlateRect[] = [];
  private readonly rects = new Map<string, PlateRect>();

  constructor(cfg: PlateAtlasConfig) {
    const [W, H] = cfg.size;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const c = canvas.getContext('2d');
    if (!c) throw new Error('Sin canvas 2D para las señales');
    const pad = 6;
    let [x, y, row] = [pad, pad, 0];
    const put = (w: number, h: number, draw: Draw): PlateRect => {
      if (x + w + pad > W) [x, y, row] = [pad, y + row + pad * 2, 0];
      if (y + h + pad > H) throw new Error('Las señales no entran en su atlas (config/character.json → atlas.size)');
      c.save();
      c.beginPath();
      c.translate(x, y);
      c.rect(0, 0, w, h);
      c.clip();
      draw(c, w, h);
      c.restore();
      const rect: PlateRect = { uv: [x / W, 1 - (y + h) / H, w / W, h / H], aspect: w / h };
      x += w + pad * 2;
      row = Math.max(row, h);
      return rect;
    };
    for (const [name, [w, h, draw]] of Object.entries(signs(cfg.font))) this.rects.set(name, put(w, h, draw));
    for (const [name, [text, back, ink]] of Object.entries(cfg.boards)) {
      this.rects.set(name, put(250, 76, (ctx, w, h) => {
        ctx.fillStyle = back;
        ctx.fillRect(0, 0, w, h);
        write(ctx, text, w / 2, h / 2 + 3, h * 0.62, w * 0.9, ink, cfg.font, 800);
      }));
    }
    for (const p of cfg.posters) this.posters.push(put(176, 236, poster(p, cfg.font)));
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;
    this.texture.name = 'plates';
  }

  rect(name: string): PlateRect {
    const rect = this.rects.get(name);
    if (!rect) throw new Error(`Señal sin dibujo: ${name}`);
    return rect;
  }
}
