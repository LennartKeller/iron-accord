import { describe, expect, it, vi } from 'vitest';
import { movementDuration, sampleRoute, visibleMotionTile } from '../src/render/motion.ts';
import { SceneRenderer } from '../src/render/renderer.ts';
import { drawLabels, flightTime, projectile } from '../src/render/effects.ts';
import { Camera } from '../src/render/camera.ts';
import type { SpriteStore } from '../src/render/sprites.ts';

describe('presentation movement', () => {
  const path = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }];

  it('follows route corners and clamps times outside the animation', () => {
    expect(sampleRoute(path, 0.25)?.position).toEqual({ x: 0.5, y: 0 });
    expect(sampleRoute(path, 0.75)?.position).toEqual({ x: 1, y: 0.5 });
    expect(sampleRoute(path, -1)?.position).toEqual(path[0]);
    expect(sampleRoute(path, 2)?.position).toEqual(path[2]);
    expect(path).toEqual([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }]);
  });

  it('finishes playback without changing game unit state and supports reduced motion', () => {
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn(), fillRect: vi.fn() };
    const canvas = { getContext: () => ctx, clientWidth: 100, clientHeight: 100 } as unknown as HTMLCanvasElement;
    const renderer = new SceneRenderer(canvas, {} as SpriteStore);
    const unit = { uid: 1, x: 1, y: 1, owner: 0, id: 'INFANTRY', sprites: [], hasMoved: true };
    renderer.liveUnits = [unit];
    expect(renderer.animateMove(1, path, undefined, 0)).toBe(220);
    expect(renderer.isAnimating).toBe(true);
    renderer.render(221);
    expect(renderer.isAnimating).toBe(false);
    expect(renderer.liveUnits).toEqual([unit]);
    renderer.reducedMotion = true;
    expect(renderer.animateMove(1, path, undefined, 0)).toBe(0);
    expect(renderer.isAnimating).toBe(false);
    renderer.addEffect(1, 1, 'TRAP!', '#fff', 200, 0);
    renderer.render(899);
    expect(renderer.isAnimating).toBe(true);
    renderer.render(900);
    expect(renderer.isAnimating).toBe(false);
  });

  it('clears pending motion and effects together when resetting presentation', () => {
    const canvas = { getContext: () => ({}), clientWidth: 100, clientHeight: 100 } as unknown as HTMLCanvasElement;
    const renderer = new SceneRenderer(canvas, {} as SpriteStore);
    renderer.animateMove(2, path, { uid: 2, x: 0, y: 0, owner: 0, id: 'INFANTRY', sprites: [], hasMoved: false }, 0);
    renderer.addEffect(1, 1, '-3', '#fff', 200, 0);
    expect(renderer.isAnimating).toBe(true);
    renderer.clearAnimations();
    expect(renderer.isAnimating).toBe(false);
  });

  it('handles empty routes and caps long movement playback', () => {
    expect(sampleRoute([], 0)).toBeNull();
    expect(movementDuration([])).toBe(0);
    expect(movementDuration([path[0]])).toBe(0);
    expect(movementDuration(path)).toBe(220);
    expect(movementDuration(Array.from({ length: 100 }, (_, x) => ({ x, y: 0 })))).toBe(1000);
  });

  it('does not expose movement on fogged, shrouded, or out-of-bounds tiles', () => {
    const fog = new Uint8Array([2, 1, 0]);
    expect(visibleMotionTile({ x: 0, y: 0 }, fog, 3)).toBe(true);
    expect(visibleMotionTile({ x: 1, y: 0 }, fog, 3)).toBe(false);
    expect(visibleMotionTile({ x: 2, y: 0 }, fog, 3)).toBe(false);
    expect(visibleMotionTile({ x: 3, y: 0 }, fog, 3)).toBe(false);
    expect(visibleMotionTile({ x: 1, y: 0 }, null, 3)).toBe(true);
  });

  it('fires directly over adjacent tiles and uses a bounded arc for artillery', () => {
    const from = { x: 2, y: 3 }, to = { x: 8, y: 3 };
    expect(projectile(from, to, -1)).toEqual({ x: 40, y: 56 });
    expect(projectile(from, to, 1)).toEqual({ x: 136, y: 56 });
    expect(projectile(from, to, .5).y).toBeLessThan(56);
    expect(projectile(path[0], path[1], .5)).toEqual({ x: 16, y: 8 });
    expect(projectile(path[0], { x: 50, y: 0 }, .5).y).toBeGreaterThan(0);
    expect(flightTime(from, to)).toBeGreaterThan(flightTime(path[0], path[1]));
    expect(flightTime(from, { x: 90, y: 0 })).toBeLessThan(400);
  });

  it('keeps capture captions clear of the flag or below the tile near the top edge', () => {
    const camera = new Camera({ width: 390, height: 520 });
    const ctx = {
      save: vi.fn(), restore: vi.fn(), fillRect: vi.fn(), fillText: vi.fn(),
      measureText: () => ({ width: 78 }),
    };
    const capture = { x: 0, y: 0, text: 'CAPTURED', color: '#ffffff' };
    const caption = () => {
      drawLabels(ctx as unknown as CanvasRenderingContext2D, camera, 390, 520, [capture]);
      return ctx.fillText.mock.calls.at(-1)![2];
    };
    camera.x = 8;
    for (const scale of [1.625, 2.375, 4.5, 12]) {
      camera.scale = scale;
      camera.y = 8;
      expect(caption() + 11).toBeLessThan(260 - 15 * scale);
      camera.y = 8 + (260 - 8 * scale) / scale;
      expect(caption() - 11).toBeGreaterThan(16 * scale);
    }
  });

  it('scales and cancels flights, explosions and captures, and omits them for reduced motion', () => {
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn() };
    const canvas = { getContext: () => ctx, clientWidth: 100, clientHeight: 100 } as unknown as HTMLCanvasElement;
    const renderer = new SceneRenderer(canvas, {} as SpriteStore);
    renderer.durationScale = 0.5;
    const arrival = renderer.shoot(path[0], path[1], 120, 0);
    expect(arrival).toBe(120 + flightTime(path[0], path[1]) / 2);
    renderer.burst(path[1], arrival, 0);
    expect(renderer.awaitingImpact).toBe(true);
    renderer.render(arrival + 1);
    expect(renderer.awaitingImpact).toBe(false);
    expect(renderer.isAnimating).toBe(true);
    renderer.render(arrival + 300);
    expect(renderer.isAnimating).toBe(false);
    renderer.raiseFlag(path[1], 1, 0, 0);
    expect(renderer.isAnimating).toBe(true);
    renderer.clearAnimations();
    expect(renderer.isAnimating).toBe(false);
    renderer.reducedMotion = true;
    expect(renderer.shoot(path[0], path[1], 0, 0)).toBe(0);
    renderer.burst(path[1], 0, 0);
    renderer.raiseFlag(path[1], 0, 0, 0);
    expect(renderer.isAnimating).toBe(false);
  });
});
