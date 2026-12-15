// Diseños ficticios de tarjeta (sin números reales ni datos de clientes).
// Módulo puro: lo usan el portal (navegador, dibuja el SVG en un canvas) y los scripts de Node (sharp).

export const WIDTH = 1012;
export const HEIGHT = 638; // proporción ID-1 (1,586)

// Paletas con nombre: [inicio, medio, fin] del degradado
const PALETTES = [
  { name: 'Oro', colors: ['#7a5a12', '#b8860b', '#f5d76e'] },
  { name: 'Platino', colors: ['#4b5563', '#9ca3af', '#e5e7eb'] },
  { name: 'Negro', colors: ['#0b0b0f', '#1f2937', '#3f3f46'] },
  { name: 'Azul noche', colors: ['#0b1736', '#1e3a8a', '#3b82f6'] },
  { name: 'Esmeralda', colors: ['#064e3b', '#047857', '#34d399'] },
  { name: 'Rubí', colors: ['#4c0519', '#9f1239', '#f43f5e'] },
  { name: 'Oro rosa', colors: ['#7c3f3a', '#b76e79', '#f4c2c2'] },
  { name: 'Violeta', colors: ['#2e1065', '#6d28d9', '#c084fc'] },
  { name: 'Océano', colors: ['#083344', '#0e7490', '#67e8f9'] },
  { name: 'Atardecer', colors: ['#7c2d12', '#ea580c', '#fbbf24'] },
  { name: 'Grafito', colors: ['#18181b', '#3f3f46', '#71717a'] },
  { name: 'Turquesa', colors: ['#134e4a', '#0d9488', '#5eead4'] },
  { name: 'Cobre', colors: ['#431407', '#9a3412', '#d97706'] },
  { name: 'Aurora', colors: ['#1e1b4b', '#0f766e', '#a3e635'] },
  { name: 'Magenta', colors: ['#500724', '#be185d', '#f9a8d4'] },
  { name: 'Índigo', colors: ['#1e1b4b', '#4338ca', '#a5b4fc'] },
];

const HARMONIES = { análogo: [0, 30, 60], complementario: [0, 20, 180], triádico: [0, 120, 240], dividido: [0, 150, 210] };
export const STYLES = ['liso', 'ondas', 'círculos', 'franjas', 'puntos', 'brillo', 'geométrico'];
const ANGLES = [[0, 0, 1, 1], [0, 1, 1, 0], [0, 0, 1, 0], [0, 0, 0, 1], [1, 0, 0, 1]];

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const rand = (min, max) => min + Math.random() * (max - min);

function hslToHex(h, s, l) {
  s /= 100; l /= 100;
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const hueOf = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (!d) return null; // gris: sin tono
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
};
const hueDist = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

// Memoria corta para no repetir: últimas paletas, estilos y tonos
const recent = { palettes: [], styles: [], hues: [] };
const remember = (list, v, n) => { list.unshift(v); list.length = Math.min(list.length, n); };

function randomHarmony() {
  const [kind, offsets] = pick(Object.entries(HARMONIES));
  let h;
  for (let i = 0; i < 20; i++) {
    h = Math.floor(Math.random() * 360);
    if (recent.hues.every((r) => hueDist(r, h) >= 50)) break;
  }
  const s = rand(45, 85);
  const colors = [
    hslToHex(h, s, rand(14, 24)),
    hslToHex((h + offsets[1]) % 360, s, rand(30, 42)),
    hslToHex((h + offsets[2]) % 360, s + 5, rand(50, 66)),
  ];
  return { name: `Armonía ${kind}`, colors };
}

/** Diseño aleatorio que evita repetir la paleta, el estilo y el tono de los últimos diseños. */
export function randomDesign() {
  let palette;
  if (Math.random() < 0.5) {
    const fresh = PALETTES.filter((p) => !recent.palettes.includes(p.name));
    palette = pick(fresh.length ? fresh : PALETTES);
  } else {
    palette = randomHarmony();
  }
  const freshStyles = STYLES.filter((s) => !recent.styles.includes(s));
  const style = pick(freshStyles);
  remember(recent.palettes, palette.name, 6);
  remember(recent.styles, style, 3);
  const hue = hueOf(palette.colors[1]);
  if (hue !== null) remember(recent.hues, hue, 4);
  return {
    palette: palette.name,
    colors: palette.colors,
    style,
    angle: pick(ANGLES),
    chip: Math.random() < 0.7 ? 'gold' : 'silver',
    seed: Math.floor(Math.random() * 1e9),
  };
}

/** Diseño fijo a partir de dos o tres colores (tarjetas de ejemplo del seed). */
export const fixedDesign = (colors, style = 'liso') =>
  ({ palette: 'fija', colors, style, angle: ANGLES[0], chip: 'gold', seed: 1 });

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Generador pseudoaleatorio determinista: el mismo diseño produce el mismo SVG
function rng(seed) {
  let x = seed >>> 0 || 1;
  return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function pattern(style, r, ink) {
  const W = WIDTH, H = HEIGHT;
  switch (style) {
    case 'ondas': {
      let out = '';
      for (let i = 0; i < 5; i++) {
        const y = 300 + i * 70 + r() * 30, a = 40 + r() * 60;
        out += `<path d="M0 ${y} C ${W * 0.3} ${y - a}, ${W * 0.6} ${y + a}, ${W} ${y - a / 2} L ${W} ${H} L 0 ${H} Z" fill="${ink}" opacity="${(0.05 + r() * 0.06).toFixed(3)}"/>`;
      }
      return out;
    }
    case 'círculos': {
      let out = '';
      for (let i = 0; i < 4; i++) {
        out += `<circle cx="${(W * (0.45 + r() * 0.6)).toFixed(0)}" cy="${(H * r()).toFixed(0)}" r="${(120 + r() * 260).toFixed(0)}" fill="${ink}" opacity="${(0.06 + r() * 0.08).toFixed(3)}"/>`;
      }
      return out;
    }
    case 'franjas': {
      let out = '';
      const w = 30 + r() * 50, gap = w * (1.5 + r());
      for (let x = -H; x < W; x += w + gap) {
        out += `<polygon points="${x},${H} ${x + w},${H} ${x + w + H},0 ${x + H},0" fill="${ink}" opacity="0.07"/>`;
      }
      return out;
    }
    case 'puntos': {
      let out = '';
      const step = 26 + Math.floor(r() * 14), x0 = W * (0.5 + r() * 0.15);
      for (let x = x0; x < W; x += step) {
        for (let y = step / 2; y < H; y += step) {
          const t = (x - x0) / (W - x0);
          out += `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(2 + 4 * t).toFixed(1)}" fill="${ink}" opacity="0.12"/>`;
        }
      }
      return out;
    }
    case 'brillo':
      return `<defs><radialGradient id="glow" cx="${(0.6 + r() * 0.3).toFixed(2)}" cy="${(0.1 + r() * 0.3).toFixed(2)}" r="0.7">
        <stop offset="0" stop-color="#fff" stop-opacity="0.35"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>
        <rect width="${W}" height="${H}" fill="url(#glow)"/>`;
    case 'geométrico': {
      let out = '';
      for (let i = 0; i < 7; i++) {
        const cx = W * (0.4 + r() * 0.65), cy = H * r(), s = 80 + r() * 200, rot = r() * 360;
        out += `<polygon points="0,${-s} ${s * 0.87},${s / 2} ${-s * 0.87},${s / 2}" transform="translate(${cx.toFixed(0)} ${cy.toFixed(0)}) rotate(${rot.toFixed(0)})" fill="${ink}" opacity="${(0.04 + r() * 0.07).toFixed(3)}"/>`;
      }
      return out;
    }
    default:
      return '';
  }
}

/** SVG de 1012x638 del diseño. `label` va abajo a la derecha (versión u hora). */
export function cardSvg(design, name, label) {
  const { colors, style, angle, chip, seed } = design;
  const [x1, y1, x2, y2] = angle;
  const stops = colors.map((c, i) => `<stop offset="${(i / (colors.length - 1)).toFixed(2)}" stop-color="${c}"/>`).join('');
  // Texto oscuro sobre paletas claras (p. ej. Platino), blanco en el resto
  const light = colors.reduce((s, c) => s + luminance(c), 0) / colors.length > 0.4;
  const text = light ? '#111827' : '#ffffff';
  const ink = light ? '#000' : '#fff';
  const chipFill = chip === 'silver' ? '#d4d4d8' : '#e8d18a';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <linearGradient id="g" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops}</linearGradient>
    <clipPath id="card"><rect width="${WIDTH}" height="${HEIGHT}" rx="44"/></clipPath>
  </defs>
  <g clip-path="url(#card)">
    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#g)"/>
    ${pattern(style, rng(seed), ink)}
  </g>
  <rect x="80" y="210" width="130" height="100" rx="14" fill="${chipFill}" opacity="0.92"/>
  <path d="M80 260 H210 M145 210 V310" stroke="#00000022" stroke-width="3"/>
  <text x="80" y="130" font-family="Helvetica, Arial, sans-serif" font-size="54" font-weight="700" fill="${text}">${esc(name)}</text>
  <text x="80" y="420" font-family="Menlo, monospace" font-size="46" fill="${text}" opacity="0.85">•••• •••• •••• ••••</text>
  <text x="80" y="560" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="${text}" opacity="0.8">DISEÑO DE PRUEBA</text>
  <text x="932" y="560" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="40" font-weight="700" fill="${text}">${esc(label)}</text>
</svg>`;
}
