import { describe, expect, it } from "vitest";
import { treemap } from "../treemap";

describe("treemap", () => {
  const values = [11.3, 11, 9.7, 8, 7.9, 6.7, 6.6, 6.5, 5.8, 4.8, 3.6, 0.4];
  const total = values.reduce((a, b) => a + b, 0);

  it.each([[440, 380], [340, 320], [1000, 200]])("fills %i by %i, each area in proportion and none over another", (width, height) => {
    const rects = treemap(values, width, height);
    expect(rects).toHaveLength(values.length);
    rects.forEach((r, i) => {
      expect(r.width * r.height).toBeCloseTo((values[i] / total) * width * height, 6);
      expect(r.x).toBeGreaterThanOrEqual(-1e-6);
      expect(r.y).toBeGreaterThanOrEqual(-1e-6);
      expect(r.x + r.width).toBeLessThanOrEqual(width + 1e-6);
      expect(r.y + r.height).toBeLessThanOrEqual(height + 1e-6);
      for (const o of rects.slice(i + 1)) {
        const overlapX = Math.min(r.x + r.width, o.x + o.width) - Math.max(r.x, o.x);
        const overlapY = Math.min(r.y + r.height, o.y + o.height) - Math.max(r.y, o.y);
        expect(Math.min(overlapX, overlapY)).toBeLessThanOrEqual(1e-6);
      }
    });
  });

  it("keeps the tiles close to square", () => {
    const sides = treemap(values.slice(0, 11), 440, 380).map((r) => Math.max(r.width / r.height, r.height / r.width));
    expect(Math.max(...sides)).toBeLessThan(2.5);
  });

  it("gives one value everything, and nothing without values or room", () => {
    expect(treemap([5], 100, 50)).toEqual([{ x: 0, y: 0, width: 100, height: 50 }]);
    expect(treemap([], 100, 50)).toEqual([]);
    expect(treemap([0], 100, 50)).toEqual([]);
    expect(treemap([5], 0, 50)).toEqual([]);
  });
});
