import type { SpriteStore } from '../render/sprites.ts';
import { el } from './visuals.ts';

/** Draw one still frame using the same recoloured layers as the battlefield. */
export function portrait(
  sprites: SpriteStore, layers: readonly { id: string }[], table: string | undefined, className: string,
) {
  const canvas = el('canvas', className);
  canvas.width = canvas.height = 64;
  canvas.setAttribute('aria-hidden', 'true');
  void Promise.all(layers.map(({ id }) =>
    (table && id.endsWith('+mask') ? sprites.getRecolored(id, table) : sprites.get(id)).catch(() => null),
  )).then(images => {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    for (const sprite of images) {
      if (!sprite) continue;
      const scale = 58 / Math.max(sprite.frameWidth, sprite.frameHeight);
      const w = Math.round(sprite.frameWidth * scale), h = Math.round(sprite.frameHeight * scale);
      ctx.drawImage(sprite.image, 0, 0, sprite.frameWidth, sprite.frameHeight, Math.floor((64 - w) / 2), 61 - h, w, h);
    }
  });
  return canvas;
}
