/**
 * A squarified treemap (Bruls, Huizing, van Wijk): one rectangle per value,
 * its area in proportion, each as close to a square as the rest allows.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The longest side over the shortest, for the worst tile of a row laid along `side`. */
function worst(row: readonly number[], side: number): number {
  const sum = row.reduce((a, b) => a + b, 0);
  const thickness = sum / side;
  return Math.max(...row.map((area) => Math.max(area / thickness / thickness, (thickness * thickness) / area)));
}

/** `values` above 0 and largest first; the rectangles come in the same order. */
export function treemap(values: readonly number[], width: number, height: number): Rect[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (!(total > 0) || !(width > 0) || !(height > 0)) return [];
  const areas = values.map((v) => (v / total) * width * height);

  const rects: Rect[] = [];
  const free: Rect = { x: 0, y: 0, width, height };
  for (let i = 0; i < areas.length; ) {
    // Each row goes along the shortest side of what is left, and takes tiles
    // while they make it squarer.
    const side = Math.min(free.width, free.height);
    const row = [areas[i]];
    while (i + row.length < areas.length && worst([...row, areas[i + row.length]], side) <= worst(row, side)) {
      row.push(areas[i + row.length]);
    }
    const thickness = row.reduce((a, b) => a + b, 0) / side;
    const vertical = free.width >= free.height;
    let along = 0;
    for (const area of row) {
      const length = area / thickness;
      rects.push(
        vertical
          ? { x: free.x, y: free.y + along, width: thickness, height: length }
          : { x: free.x + along, y: free.y, width: length, height: thickness }
      );
      along += length;
    }
    if (vertical) {
      free.x += thickness;
      free.width -= thickness;
    } else {
      free.y += thickness;
      free.height -= thickness;
    }
    i += row.length;
  }
  return rects;
}
