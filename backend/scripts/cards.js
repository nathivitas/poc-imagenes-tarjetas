import sharp from 'sharp';
import { cardSvg, fixedDesign, randomDesign } from '../../web/card-design.js';

// Diseños ficticios de tarjeta (sin números reales ni datos de clientes)
export const SAMPLE_CARDS = [
  { productId: 'tarjeta-oro', name: 'Tarjeta Oro', channels: ['persona'], colors: ['#b8860b', '#f5d76e'] },
  { productId: 'tarjeta-platinum', name: 'Tarjeta Platinum', channels: ['persona', 'empresas'], colors: ['#4b5563', '#d1d5db'] },
  { productId: 'tarjeta-empresarial', name: 'Tarjeta Empresarial', channels: ['empresas'], colors: ['#0f2a4a', '#2f6fb3'] },
];

/**
 * Genera un PNG de 1012x638 (proporción ID-1). `label` permite marcar la versión.
 * Acepta `design` (de randomDesign) o `colors` fijos (tarjetas de ejemplo).
 */
export async function renderCard({ name, design, colors }, label = 'v1') {
  const svg = cardSvg(design ?? fixedDesign(colors), name, label);
  return sharp(Buffer.from(svg)).png({ compressionLevel: 9, palette: true }).toBuffer();
}

/** Diseño aleatorio (paleta, estilo y ángulo) para simular "una foto nueva". */
export { randomDesign };
