import { TILE_SIZE, tileSpritesAt, type Scene, type SceneSpriteRef } from '../maps/scene.ts';
import { drawFrame, drawHighlights, drawRoute, drawSelection, drawSpent, shroudTexture, type Highlight } from './overlays.ts';
import { Camera } from './camera.ts';
import { SpriteStore, type LoadedSprite } from './sprites.ts';
import { movementDuration, sampleRoute, visibleMotionTile, type MotionPoint } from './motion.ts';
import { drawExplosion, drawFlag, drawLabels, drawProjectile, drawTrail, flightTime, type BoardLabel, type Trail } from './effects.ts';

/**
 * Canvas2D renderer for a Commander Wars scene.
 *
 * Terrain changes infrequently, so it is baked into an offscreen
 * canvas at 1:1 tile scale; each frame is then a single transformed blit plus
 * the dynamic layers. That keeps pan/zoom smooth on phones without a GPU path.
 */
/** Status icons shown on a unit. */
export interface UnitBadges {
  /** 1–9 when damaged; omitted at full health. */
  hp?: number;
  /** Sprite ids drawn along the bottom-left, e.g. "fuel", "ammo", "capture". */
  icons: string[];
}

export type { Highlight } from './overlays.ts';

export interface LiveUnit {
  uid?: number;
  x: number; y: number; owner: number; id: string; hasMoved: boolean;
  sprites: Array<{ id: string; table?: string }>;
  badges?: UnitBadges;
  trail?: Trail;
}

type Animation = { at: MotionPoint; start: number; duration: number } & (
  | { kind: 'shot'; from: MotionPoint }
  | { kind: 'burst' }
  | { kind: 'flag'; color: string }
);

export class SceneRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private terrainLayer: HTMLCanvasElement | null = null;
  /** The terrain again, one canvas per animation step, baked after the first paint. */
  private terrainFrames: HTMLCanvasElement[] = [];
  /**
   * Advances the idle animation: a sprite sheet with several columns shows
   * column `animationTick % cols`. The app bumps it a few times a second;
   * left at zero everything shows its first frame, as it always did.
   */
  animationTick = 0;

  private frameOf(sprite: LoadedSprite): number {
    return this.reducedMotion || sprite.cols <= 1 ? 0 : this.animationTick % sprite.cols;
  }
  private dpr = 1;
  private loadVersion = 0;

  scene: Scene | null = null;
  readonly camera: Camera;
  /** Tile the user has selected, or null. */
  selected: { x: number; y: number } | null = null;
  /** Extra tinted tiles, e.g. a movement range. */
  highlights: Highlight[] = [];
  showGrid = false;
  showFrame = false;
  private shroud?: HTMLCanvasElement;
  reducedMotion = false;
  durationScale = 1;
  private motions: Array<{ uid: number; path: MotionPoint[]; unit: LiveUnit; start: number; duration: number }> = [];
  private effects: Array<BoardLabel & { start: number; duration: number }> = [];
  private animations: Animation[] = [];
  private heldUnits: Array<{ unit: LiveUnit; until: number }> = [];
  /** Stationary labels for inspecting an order in a paused replay. */
  annotations: BoardLabel[] = [];
  private frameTime = 0;

  get isAnimating(): boolean { return !!(this.motions.length || this.effects.length || this.animations.length); }
  get awaitingImpact(): boolean { return !!this.motions.length || this.animations.some(a => a.kind === 'shot'); }

  /** A long route with counterfire can outlast the usual replay interval. */
  get remainingMs(): number {
    let end = 0;
    for (const track of [this.motions, this.effects, this.animations]) {
      for (const { start, duration } of track) end = Math.max(end, start + duration);
    }
    return Math.max(0, end - performance.now());
  }

  clearAnimations(): void {
    this.motions = [];
    this.effects = [];
    this.animations = [];
    this.heldUnits = [];
    this.annotations = [];
  }

  /** A visual snapshot only: the game already holds the action's final state. */
  animateMove(uid: number, path: readonly MotionPoint[], oldUnit?: LiveUnit, now = performance.now()): number {
    const unit = oldUnit ?? this.liveUnits?.find(candidate => candidate.uid === uid);
    const duration = this.reducedMotion ? 0 : movementDuration(path) * this.durationScale;
    if (!unit || !duration) return 0;
    this.motions = this.motions.filter(motion => motion.uid !== uid);
    this.motions.push({ uid, path: path.map(point => ({ ...point })), unit: {
      ...unit, sprites: unit.sprites.map(sprite => ({ ...sprite })),
      badges: unit.badges ? { ...unit.badges, icons: [...unit.badges.icons] } : undefined,
    }, start: now, duration });
    return duration;
  }

  /** Keep a hit unit's original sprite and badges on the board until the projectile arrives. */
  holdUnit(unit: LiveUnit, delayMs: number, now = performance.now()): void {
    if (delayMs > 0) this.heldUnits.push({ unit, until: now + delayMs });
  }

  shoot(from: MotionPoint, at: MotionPoint, delayMs: number, now = performance.now()): number {
    if (this.reducedMotion || !this.durationScale) return delayMs;
    const duration = flightTime(from, at) * this.durationScale;
    this.animations.push({ kind: 'shot', from, at, start: now + delayMs, duration });
    return delayMs + duration;
  }

  burst(at: MotionPoint, delayMs: number, now = performance.now()): void {
    if (this.reducedMotion || !this.durationScale) return;
    this.animations.push({ kind: 'burst', at, start: now + delayMs, duration: 490 * this.durationScale });
  }

  raiseFlag(at: MotionPoint, owner: number, delayMs: number, now = performance.now()): void {
    if (this.reducedMotion || !this.durationScale) return;
    const color = this.scene?.players[owner]?.color ?? '#f8c64b';
    this.animations.push({ kind: 'flag', color, at, start: now + delayMs, duration: 800 * this.durationScale });
  }

  addEffect(x: number, y: number, text: string, color = '#ffffff', delayMs = 0, now = performance.now()): void {
    if (!this.durationScale) return;
    const start = now + delayMs;
    this.effects.push({ x, y, text, color, start, duration: (this.reducedMotion ? 700 : 1000) * this.durationScale });
  }

  // Written out rather than declared as constructor parameter properties:
  // plain `node` type stripping erases the annotations but cannot generate the
  // assignments they imply, so the fields would silently stay undefined.
  private readonly canvas: HTMLCanvasElement;
  private readonly sprites: SpriteStore;

  constructor(canvas: HTMLCanvasElement, sprites: SpriteStore) {
    this.canvas = canvas;
    this.sprites = sprites;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('SceneRenderer: 2d context unavailable');
    this.ctx = ctx;
    this.camera = new Camera({ width: canvas.clientWidth, height: canvas.clientHeight });
  }

  get worldWidth(): number { return (this.scene?.width ?? 0) * TILE_SIZE; }
  get worldHeight(): number { return (this.scene?.height ?? 0) * TILE_SIZE; }

  /** Sizes the backing store for the device pixel ratio. */
  resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.camera.setViewport({ width: rect.width, height: rect.height });
  }

  /** Swap terrain art without resetting the camera, fog, units or pending animations. */
  async refreshTerrain(scene: Scene): Promise<void> {
    const version = ++this.loadVersion;
    this.scene = scene;
    this.terrainSteps = 1;
    const layer = await this.bakeTerrain(scene);
    if (version !== this.loadVersion) return;
    this.terrainFrames = [];
    this.terrainLayer = layer;
    this.onSpriteReady?.();
    void this.bakeTerrainFrames(scene, version);
  }

  async load(scene: Scene): Promise<void> {
    const version = ++this.loadVersion;
    this.scene = scene;
    this.clearAnimations();
    this.terrainLayer = null;
    this.terrainFrames = [];
    this.terrainSteps = 1;
    this.selected = null;
    this.highlights = [];
    this.path = [];
    this.fog = null;
    this.visionOverlay = null;
    this.liveBuildings = null;
    this.liveUnits = null;
    for (const [key, value] of this.ready) if (!value) this.ready.delete(key);
    await this.sprites.preload(scene.spriteIds);
    if (version !== this.loadVersion) return;
    const layer = await this.bakeTerrain(scene);
    if (version !== this.loadVersion) return;
    this.terrainLayer = layer;
    void this.bakeTerrainFrames(scene, version);
    this.resize();
    this.camera.fit(this.worldWidth, this.worldHeight);
  }

  /** One still, using exactly the game's palettes and first frames. No animation
   * layers, live units, camera or per-thumbnail render loop are needed here. */
  async preview(scene: Scene): Promise<HTMLCanvasElement> {
    if (!await this.sprites.preload(scene.spriteIds, scene.tables)) throw new Error('Incomplete map artwork');
    const art = await this.bakeTerrain(scene);
    const ctx = art.getContext('2d')!;
    for (const tile of [...scene.buildings, ...scene.units]) {
      for (const ref of tile.sprites) {
        const sprite = await this.resolve(scene, ref);
        if (sprite) this.drawSprite(ctx, sprite, tile.x, tile.y);
      }
    }
    return art;
  }

  /** Screen position (CSS px) -> tile coordinate, or null if off-map. */
  tileAt(screenX: number, screenY: number): { x: number; y: number } | null {
    if (!this.scene) return null;
    const world = this.camera.screenToWorld(screenX, screenY);
    const x = Math.floor(world.x / TILE_SIZE);
    const y = Math.floor(world.y / TILE_SIZE);
    if (x < 0 || y < 0 || x >= this.scene.width || y >= this.scene.height) return null;
    return { x, y };
  }

  /**
   * Draws one frame of a sprite sheet, anchored the way Commander Wars anchors
   * terrain: bottom-centre on the tile
   * (game/terrain.cpp: setPosition(-(w - imageSize) / 2, -(h - imageSize))).
   * That anchoring is what lets mountains, forests and units stand above their
   * own tile rather than being squashed into it.
   */
  private drawSprite(
    ctx: CanvasRenderingContext2D, sprite: LoadedSprite,
    tileX: number, tileY: number, frame = 0,
  ): void {
    const { frameWidth, frameHeight, cols } = sprite;
    const sx = (frame % cols) * frameWidth;
    const sy = Math.floor(frame / cols) * frameHeight;
    // game/unit.cpp: setScale(imageSize / anim->getWidth()) — a frame is scaled
    // so its WIDTH matches the tile. Height follows, so tall sprites still stand
    // above their tile instead of being squashed into it.
    const scale = TILE_SIZE / frameWidth;
    const drawWidth = frameWidth * scale;
    const drawHeight = frameHeight * scale;
    const dx = tileX * TILE_SIZE - (drawWidth - TILE_SIZE) / 2;
    const dy = tileY * TILE_SIZE - (drawHeight - TILE_SIZE);
    ctx.drawImage(sprite.image, sx, sy, frameWidth, frameHeight, dx, dy, drawWidth, drawHeight);
  }

  private async resolve(scene: Scene, ref: SceneSpriteRef): Promise<LoadedSprite | null> {
    const [index, tableIndex] = ref;
    const id = scene.spriteIds[index];
    if (!id) return null;
    const table = tableIndex >= 0 ? scene.tables[tableIndex] : undefined;
    try {
      return table
        ? await this.sprites.getRecolored(id, table)
        : await this.sprites.get(id);
    } catch {
      return null; // a sprite we could not decode should not kill the frame
    }
  }

  /**
   * Bakes the remaining animation steps of the terrain in the background. The
   * sea is most of what moves on a map, and it is terrain; redrawing every tile
   * each tick would be wasteful, a handful of pre-drawn canvases is not.
   */
  private async bakeTerrainFrames(scene: Scene, version: number): Promise<void> {
    // How many steps the terrain's own sprites have, learned while baking the
    // first frame. One means nothing on this map's terrain moves.
    const steps = this.terrainSteps;
    if (steps <= 1) return;
    try {
      const frames: HTMLCanvasElement[] = [];
      for (let frame = 0; frame < steps; frame++) {
        const layer = await this.bakeTerrain(scene, frame);
        if (version !== this.loadVersion) return;
        frames.push(layer);
      }
      this.terrainFrames = frames;
    } catch {
      // Animation is decoration: a failed bake leaves the still terrain in place.
    }
  }

  /** The most columns any terrain sprite on the current scene has. */
  private terrainSteps = 1;

  private async bakeTerrain(scene: Scene, frame = 0): Promise<HTMLCanvasElement> {
    const layer = document.createElement('canvas');
    layer.width = scene.width * TILE_SIZE;
    layer.height = scene.height * TILE_SIZE;
    const ctx = layer.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;

    // Row by row so that tall sprites overlap the row above, as the desktop
    // client does with its per-row draw priorities.
    for (let y = 0; y < scene.height; y++) {
      for (let x = 0; x < scene.width; x++) {
        for (const ref of tileSpritesAt(scene, x, y)) {
          const sprite = await this.resolve(scene, ref);
          if (!sprite) continue;
          if (frame === 0 && sprite.cols > this.terrainSteps) this.terrainSteps = sprite.cols;
          this.drawSprite(ctx, sprite, x, y, sprite.cols > 1 ? frame % sprite.cols : 0);
        }
      }
    }
    // Buildings are NOT baked in: capturing one changes its sprites, and a
    // static layer would keep showing the previous owner's colours.
    return layer;
  }

  render(now = performance.now()): void {
    this.frameTime = now;
    this.motions = this.motions.filter(motion => now < motion.start + motion.duration);
    this.effects = this.effects.filter(effect => now < effect.start + effect.duration);
    this.animations = this.animations.filter(effect => now < effect.start + effect.duration);
    this.heldUnits = this.heldUnits.filter(held => now < held.until);
    const { ctx, canvas, scene } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!scene || !this.terrainLayer) return;

    const { camera } = this;
    const origin = camera.worldToScreen(0, 0);

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.save();
    ctx.translate(origin.x, origin.y);
    ctx.scale(camera.scale, camera.scale);

    const animated = this.reducedMotion ? null
      : this.terrainFrames[this.animationTick % Math.max(1, this.terrainFrames.length)];
    ctx.drawImage(animated ?? this.terrainLayer, 0, 0);
    this.drawBuildings(ctx, scene);
    drawHighlights(ctx, this.highlights, camera.scale, scene);
    this.drawUnits(ctx, scene);
    // Fog sits above the board but below the player's own overlays, so a
    // selection or path stays readable across unseen ground.
    this.drawFog(ctx, scene);
    if (this.fog && this.highlights.length) {
      const inputs = this.highlights.filter(h => h.selectable && this.fog![h.y * scene.width + h.x] === 0);
      if (inputs.length) drawHighlights(ctx, inputs, camera.scale);
    }
    // Same layer as fog: above the board, below selection and path.
    this.drawVisionOverlay(ctx, scene);
    if (this.showGrid) this.drawGrid(ctx, scene);
    drawRoute(ctx, this.path, camera.scale);
    drawSelection(ctx, this.selected, this.path, this.highlights, camera.scale,
      tile => visibleMotionTile(tile, this.fog, scene.width));
    this.impacts.forEach(({ x, y }, index) => {
      const size = Math.min(7, 11 / this.camera.scale);
      ctx.save();
      ctx.translate(x * TILE_SIZE + size, y * TILE_SIZE + size);
      ctx.beginPath();
      ctx.arc(0, 0, size, 0, Math.PI * 2);
      ctx.fillStyle = '#9b3024';
      ctx.fill();
      ctx.strokeStyle = '#ffd2ae';
      ctx.lineWidth = size / 7;
      ctx.stroke();
      ctx.fillStyle = 'white';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold ' + size * 1.25 + 'px system-ui';
      ctx.fillText(String(index + 1), 0, 0, size * 1.6);
      ctx.restore();
    });
    for (const effect of this.animations) {
      if (now < effect.start || !visibleMotionTile(effect.at, this.fog, scene.width)) continue;
      const progress = (now - effect.start) / effect.duration;
      if (effect.kind === 'burst') drawExplosion(ctx, effect.at, progress);
      if (effect.kind === 'flag') drawFlag(ctx, effect.at, progress, effect.color);
      if (effect.kind === 'shot' && visibleMotionTile(effect.from, this.fog, scene.width)) {
        drawProjectile(ctx, effect.from, effect.at, progress);
      }
    }
    ctx.restore();
    if (this.showFrame) drawFrame(ctx, origin, scene.width, scene.height, camera.scale);
    if (this.effects.length || this.annotations.length) {
      const labels = this.effects.filter(e => now >= e.start).map(e => ({
        ...e, progress: this.reducedMotion ? 0 : (now - e.start) / e.duration,
      }));
      drawLabels(ctx, camera, canvas.width / this.dpr, canvas.height / this.dpr,
        (this.isAnimating ? labels : this.annotations).filter(e => visibleMotionTile(e, this.fog, scene.width)));
    }
  }

  /**
   * Live buildings, supplied by the game. Each carries the sprite ids its script
   * resolved for its *current* owner.
   */
  liveBuildings: Array<{ x: number; y: number; owner: number; sprites: Array<{ id: string; table?: string }> }> | null = null;

  private drawBuildings(ctx: CanvasRenderingContext2D, scene: Scene): void {
    if (this.liveBuildings) {
      for (const building of this.liveBuildings) {
        for (const layer of building.sprites) {
          const sprite = this.peek(layer.id, layer.table);
          if (sprite) this.drawSprite(ctx, sprite, building.x, building.y, this.frameOf(sprite));
        }
      }
      return;
    }
    // Map-viewer fallback: the scene's baked sprites.
    for (const building of scene.buildings) {
      for (const ref of building.sprites) {
        const id = scene.spriteIds[ref[0]];
        const table = ref[1] >= 0 ? scene.tables[ref[1]] : undefined;
        const sprite = this.peek(id, table);
        if (sprite) this.drawSprite(ctx, sprite, building.x, building.y);
      }
    }
  }

  /**
   * Live units, supplied by the game each frame. Falls back to the scene's
   * starting units when no game is attached (map-viewer mode).
   *
   * Sprite ids travel with each unit rather than being looked up from the scene:
   * a newly built unit type is not in the scene's palette at all, and deriving
   * ids from it left anything not already on the map invisible.
   */
  impacts: { x: number; y: number }[] = [];
  liveUnits: LiveUnit[] | null = null;

  private drawUnits(ctx: CanvasRenderingContext2D, scene: Scene): void {
    if (this.liveUnits) { this.drawLiveUnits(ctx, scene); return; }
    for (const unit of scene.units) {
      for (const ref of unit.sprites) {
        const id = scene.spriteIds[ref[0]];
        const table = ref[1] >= 0 ? scene.tables[ref[1]] : undefined;
        // Only draw what is already decoded; the frame must not await.
        const cached = this.peek(id, table);
        if (cached) this.drawSprite(ctx, cached, unit.x, unit.y);
        else void this.resolve(scene, ref);
      }
    }
  }

  /**
   * Draws units from game state. Sprite ids are looked up per unit id and owner
   * so a unit that moved or was built still renders, even though it is not in
   * the baked scene.
   */
  private drawLiveUnits(ctx: CanvasRenderingContext2D, _scene: Scene): void {
    for (const unit of this.liveUnits ?? []) {
      if (this.heldUnits.some(held => held.unit.uid === unit.uid)) continue;
      if (this.motions.some(motion => motion.uid === unit.uid)) continue;
      this.drawLiveUnit(ctx, unit);
    }
    for (const { unit } of this.heldUnits) {
      if (!this.motions.some(motion => motion.uid === unit.uid)) this.drawLiveUnit(ctx, unit);
    }
    for (const motion of this.motions) {
      const progress = (this.frameTime - motion.start) / motion.duration;
      const sample = sampleRoute(motion.path, progress);
      if (!sample || !visibleMotionTile(sample.from, this.fog, _scene.width) || !visibleMotionTile(sample.to, this.fog, _scene.width)) continue;
      if (motion.unit.trail) drawTrail(ctx, motion.path, progress, motion.unit.trail);
      this.drawLiveUnit(ctx, { ...motion.unit, ...sample.position, hasMoved: false });
    }
  }

  private drawLiveUnit(ctx: CanvasRenderingContext2D, unit: LiveUnit): void {
    // Keep a strong silhouette. A check denotes a completed order even with
    // motion disabled, where idle animation cannot distinguish ready units.
    ctx.save();
    if (unit.hasMoved) ctx.globalAlpha = .8;
    for (const layer of unit.sprites) {
      const sprite = this.peek(layer.id, layer.table);
      if (sprite) this.drawSprite(ctx, sprite, unit.x, unit.y, unit.hasMoved ? 0 : this.frameOf(sprite));
    }
    ctx.restore();
    if (unit.hasMoved) drawSpent(ctx, unit);
    if (unit.badges) this.drawBadges(ctx, unit.x, unit.y, unit.badges);
  }

  /**
   * Status icons, drawn small in the tile's corners the way Advance Wars does:
   * the HP digit bottom-right, condition markers bottom-left. They are drawn at
   * a fixed pixel size rather than scaled to the tile, because the source icons
   * are 32 or 48 px and would otherwise swamp the unit.
   */
  private drawBadges(
    ctx: CanvasRenderingContext2D, tileX: number, tileY: number, badges: UnitBadges,
  ): void {
    const size = 8;
    const left = tileX * TILE_SIZE;
    const top = tileY * TILE_SIZE;

    if (badges.hp && badges.hp >= 1 && badges.hp <= 9) {
      const sprite = this.peek(String(badges.hp));
      if (sprite) {
        ctx.drawImage(sprite.image, 0, 0, sprite.frameWidth, sprite.frameHeight,
          left + TILE_SIZE - size, top + TILE_SIZE - size, size, size);
      }
    }

    // Condition markers stack leftwards along the bottom edge.
    let offset = 0;
    for (const icon of badges.icons) {
      const sprite = this.peek(icon);
      if (!sprite) continue;
      ctx.drawImage(sprite.image, 0, 0, sprite.frameWidth, sprite.frameHeight,
        left + offset, top + TILE_SIZE - size, size, size);
      offset += size - 2;
    }
  }

  /** Route to preview, including its starting tile. */
  path: Array<{ x: number; y: number }> = [];

  /**
   * Per-tile visibility for the viewing player, row-major. Null disables fog.
   * Shrouded tiles are painted over; the units on them simply are not supplied.
   */
  fog: Uint8Array | null = null;

  /**
   * What the ACTING player can see, drawn as a light wash instead of occlusion.
   *
   * For watching an AI play: the board stays fully visible, but the tiles the
   * agent is blind to are shaded, so a move that looks foolish can be read
   * against what the agent actually knew. Occluding fog (`fog`) answers "what
   * may I see"; this answers "what is it working with", and they are different
   * questions — which is why this is a separate field rather than a mode of
   * the same one.
   */
  visionOverlay: Uint8Array | null = null;

  private drawVisionOverlay(ctx: CanvasRenderingContext2D, scene: Scene): void {
    if (!this.visionOverlay) return;
    ctx.save();
    for (let y = 0; y < scene.height; y++) {
      for (let x = 0; x < scene.width; x++) {
        // Clear tiles are left alone, so the unshaded region IS the agent's
        // vision — the eye reads the negative space without a legend.
        if (this.visionOverlay[y * scene.width + x] === 2) continue;
        ctx.fillStyle = 'rgba(13, 17, 23, 0.34)';
        ctx.fillRect(x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
      }
    }
    ctx.restore();
  }

  private drawFog(ctx: CanvasRenderingContext2D, scene: Scene): void {
    if (!this.fog) return;
    ctx.save();
    // Cover whole device pixels. Two fractional, antialiased rectangles
    // otherwise leave fine lines of the unexplored terrain between them.
    const transform = ctx.getTransform();
    // At the outer edges WebKit blends even the fraction of a pixel
    // outside the nearest centre, so round the perimeter outwards.
    const edge = (n: number, max: number, pixel: number) =>
      n === 0 ? Math.floor(pixel) : n === max ? Math.ceil(pixel) : Math.round(pixel);
    const dx = (x: number) => edge(x, scene.width, transform.e + x * TILE_SIZE * transform.a);
    const dy = (y: number) => edge(y, scene.height, transform.f + y * TILE_SIZE * transform.d);
    ctx.resetTransform();
    for (let y = 0; y < scene.height; y++) {
      const top = dy(y), height = dy(y + 1) - top;
      for (let x = 0; x < scene.width; x++) {
        const vision = this.fog[y * scene.width + x];
        if (vision === 2) continue;
        const left = dx(x), width = dx(x + 1) - left;
        if (top + height <= 0 || top >= this.canvas.height || left + width <= 0 || left >= this.canvas.width) continue;
        if (vision === 0) ctx.drawImage(this.shroud ??= shroudTexture(), left, top, width, height);
        else {
          ctx.fillStyle = 'rgba(27, 47, 66, .43)';
          ctx.fillRect(left, top, width, height);
        }
      }
    }
    ctx.restore();
  }

  /**
   * Called when a sprite that was missing during a frame finishes decoding.
   * Without this the frame that first needs a sprite draws nothing and the
   * artwork only appears on whatever render happens next — a unit built this
   * turn stayed invisible until the following click.
   */
  onSpriteReady: (() => void) | null = null;

  /** Synchronous cache peek so render() stays non-blocking. */
  private readonly ready = new Map<string, LoadedSprite | null>();
  private readonly pending = new Set<string>();

  private peek(id: string, table?: string): LoadedSprite | null {
    const key = table ? `${id}|${table}` : id;
    const hit = this.ready.get(key);
    if (hit !== undefined) return hit;
    // One request per sprite; render() runs often and must not pile up handlers.
    if (this.pending.has(key)) return null;
    this.pending.add(key);

    const promise = table ? this.sprites.getRecolored(id, table) : this.sprites.get(id);
    promise
      .then(sprite => {
        this.ready.set(key, sprite);
        this.pending.delete(key);
        this.onSpriteReady?.();
      })
      .catch(() => { this.ready.set(key, null); this.pending.delete(key); });
    return null;
  }

  private drawGrid(ctx: CanvasRenderingContext2D, scene: Scene): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1 / this.camera.scale;
    ctx.beginPath();
    for (let x = 0; x <= scene.width; x++) {
      ctx.moveTo(x * TILE_SIZE, 0);
      ctx.lineTo(x * TILE_SIZE, scene.height * TILE_SIZE);
    }
    for (let y = 0; y <= scene.height; y++) {
      ctx.moveTo(0, y * TILE_SIZE);
      ctx.lineTo(scene.width * TILE_SIZE, y * TILE_SIZE);
    }
    ctx.stroke();
    ctx.restore();
  }
}
