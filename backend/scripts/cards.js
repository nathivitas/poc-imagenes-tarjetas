import sharp from 'sharp';

// Diseños ficticios de tarjeta (sin números reales ni datos de clientes)
export const SAMPLE_CARDS = [
  { productId: 'tarjeta-oro', name: 'Tarjeta Oro', channels: ['persona'], colors: ['#b8860b', '#f5d76e'] },
  { productId: 'tarjeta-platinum', name: 'Tarjeta Platinum', channels: ['persona', 'empresas'], colors: ['#4b5563', '#d1d5db'] },
  { productId: 'tarjeta-empresarial', name: 'Tarjeta Empresarial', channels: ['empresas'], colors: ['#0f2a4a', '#2f6fb3'] },
];

/** Genera un PNG de 1012x638 (proporción ID-1). `label` permite marcar la versión. */
export async function renderCard({ name, colors }, label = 'v1') {
  const [a, b] = colors;
  const svg = `
  <svg xmlns="http://www.w3.org/2000/svg" width="1012" height="638" viewBox="0 0 1012 638">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>
    <rect width="1012" height="638" rx="44" fill="url(#g)"/>
    <rect x="80" y="210" width="130" height="100" rx="14" fill="#e8d18a" opacity="0.9"/>
    <text x="80" y="130" font-family="Helvetica, Arial, sans-serif" font-size="54" font-weight="700" fill="#fff">${name}</text>
    <text x="80" y="420" font-family="Menlo, monospace" font-size="46" fill="#fff" opacity="0.85">•••• •••• •••• ••••</text>
    <text x="80" y="560" font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#fff" opacity="0.8">DISEÑO DE PRUEBA</text>
    <text x="932" y="560" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="40" font-weight="700" fill="#fff">${label}</text>
  </svg>`;
  return sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: true }).toBuffer();
}

/** Color aleatorio para simular "una foto nueva". */
export function randomColors() {
  const h = Math.floor(Math.random() * 360);
  return [`hsl(${h},55%,30%)`, `hsl(${(h + 40) % 360},65%,55%)`];
}
