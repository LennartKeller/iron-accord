import { spriteNames } from '../maps/sprite-names.ts';

/**
 * Loads Commander Wars sprites and applies colour-table recolouring.
 *
 * This mirrors system/frac_matrix_shader.glsl exactly:
 *
 *     gl_FragColor = texture2D(colorTable, vec2(color.r, color.g));
 *     gl_FragColor.a = color.a;
 *
 * A pixel's red and green channels are texture coordinates into a colour table;
 * alpha passes through. Note the coordinates are normalised, so the table's own
 * size matters: player tables are 256x256 (a 1:1 mapping) but terrain biome
 * palettes are 64x64, where each axis divides by four.
 *
 * Both terrain and player recolouring go through here — terrain masks are keyed
 * by a biome palette such as "palette_clear", units and buildings by a player
 * table such as "orange_star".
 */

export interface LoadedSprite {
  image: CanvasImageSource;
  /** Full sheet size. */
  width: number;
  height: number;
  /** One frame's size; sheets are cols x rows frames (res.xml). */
  frameWidth: number;
  frameHeight: number;
  cols: number;
  rows: number;
}

/** sprite id -> [cols, rows], from data/sprites/index.json. */
export type SpriteManifest = Record<string, [number, number]>;

export class SpriteStore {
  private readonly base = new Map<string, Promise<LoadedSprite>>();
  private readonly recolored = new Map<string, Promise<LoadedSprite>>();
  private readonly tables = new Map<string, Promise<ImageData>>();
  private readonly failures: Array<() => void> = [];

  // Written out rather than declared as constructor parameter properties:
  // plain `node` type stripping erases the annotations but cannot generate the
  // assignments they imply, so the fields would silently stay undefined.
  private readonly spriteUrl: (id: string) => string;
  private readonly tableUrl: (name: string) => string;
  private manifest?: SpriteManifest;
  resolveName?: (id: string) => string;

  constructor(
    spriteUrl: (id: string) => string,
    tableUrl: (name: string) => string,
    manifest?: SpriteManifest,
  ) {
    this.spriteUrl = spriteUrl;
    this.tableUrl = tableUrl;
    if (manifest) this.setManifest(manifest);
  }

  has(id: string): boolean { return !this.manifest || Object.hasOwn(this.manifest, id); }

  setManifest(manifest: SpriteManifest): void {
    this.manifest = manifest;
    this.resolveName = spriteNames(Object.keys(manifest));
  }

  /** A failed request should cover every tile using the same artwork in a
   * single bake, but must be retried on the next map or gallery visit. */
  private remember<T>(cache: Map<string, Promise<T>>, key: string, entry: Promise<T>) {
    cache.set(key, entry);
    entry.catch(() => this.failures.push(() => cache.delete(key)));
  }

  /** A sprite with no recolouring applied. */
  get(id: string): Promise<LoadedSprite> {
    // Some unit scripts request both an army mask and an optional overlay.
    // The exported manifest is authoritative, even without a network.
    if (!this.has(id)) return Promise.reject(new Error('Unavailable sprite ' + id));
    let entry = this.base.get(id);
    if (!entry) {
      entry = loadImage(this.spriteUrl(id)).then(image => {
        const [cols, rows] = this.manifest?.[id] ?? [1, 1];
        return {
          image,
          width: image.naturalWidth,
          height: image.naturalHeight,
          frameWidth: image.naturalWidth / cols,
          frameHeight: image.naturalHeight / rows,
          cols, rows,
        };
      });
      this.remember(this.base, id, entry);
    }
    return entry;
  }

  /** A sprite recoloured through the named colour table. */
  getRecolored(id: string, table: string): Promise<LoadedSprite> {
    const key = `${id}|${table}`;
    let entry = this.recolored.get(key);
    if (!entry) {
      entry = Promise.all([this.get(id), this.colorTable(table)])
        .then(([sprite, lut]) => applyColorTable(sprite, lut));
      this.remember(this.recolored, key, entry);
    }
    return entry;
  }

  private colorTable(name: string): Promise<ImageData> {
    let entry = this.tables.get(name);
    if (!entry) {
      entry = loadImage(this.tableUrl(name)).then(image => {
        const canvas = createCanvas(image.naturalWidth, image.naturalHeight);
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
      });
      this.remember(this.tables, name, entry);
    }
    return entry;
  }

  /** The live board can draw partial frames. A gallery still needs every
   * layer before it can replace the terrain overview. */
  async preload(ids: Iterable<string>, tables: Iterable<string> = []): Promise<boolean> {
    for (const forget of this.failures.splice(0)) forget();
    const results = await Promise.allSettled([
      ...Array.from(ids, id => this.get(id)),
      ...Array.from(tables, name => this.colorTable(name)),
    ]);
    return results.every(result => result.status === 'fulfilled');
  }
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`failed to load ${url}`));
    image.src = url;
  });
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function applyColorTable(sprite: LoadedSprite, lut: ImageData): LoadedSprite {
  const canvas = createCanvas(sprite.width, sprite.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(sprite.image, 0, 0);

  const pixels = ctx.getImageData(0, 0, sprite.width, sprite.height);
  const data = pixels.data;
  const table = lut.data;
  const tableWidth = lut.width;

  // The shader samples with normalised coordinates, so a channel addresses the
  // table at channel/255 * size. That resolves differently per table and both
  // forms show up in the assets:
  //   player tables  256x256 -> index (r, g); unit masks use the full range
  //   biome palettes  64x64  -> index (r/4, g/4); terrain index colours are
  //                             authored as multiples of four with blue at 0
  const tableHeight = lut.height;
  const maxX = tableWidth - 1;
  const maxY = tableHeight - 1;

  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const tx = Math.min((data[i] * tableWidth) >> 8, maxX);
    const ty = Math.min((data[i + 1] * tableHeight) >> 8, maxY);
    const offset = (ty * tableWidth + tx) * 4;
    data[i] = table[offset];
    data[i + 1] = table[offset + 1];
    data[i + 2] = table[offset + 2];
    // alpha is preserved from the source sprite
  }
  ctx.putImageData(pixels, 0, 0);
  return { ...sprite, image: canvas };
}
