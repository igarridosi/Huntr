/**
 * While the first prices load: the outline of a price chart in the space the
 * chart will take, with a soft light running along it. A flat grey box read
 * as broken; a ghost of the chart reads as "a chart, coming".
 *
 * The line is a price-like walk rather than a drawn zigzag: a fixed seed, so
 * it is the same on every load and on the server; small daily steps with
 * calm and nervous stretches, a dip and a recovery, the way a real year
 * looks. A regular sawtooth read as fake at a glance.
 */

const WIDTH = 200;
const HEIGHT = 80;
const POINTS = 160;

/** Mulberry32: a tiny deterministic generator, so the ghost never changes. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildPath(): string {
  const rand = seeded(1234);
  // Box-Muller: normal steps, so most days are small and a few are large.
  const normal = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

  const values: number[] = [];
  let price = 0;
  let vol = 1;
  for (let i = 0; i < POINTS; i++) {
    const t = i / (POINTS - 1);
    // Volatility drifts between calm and nervous stretches.
    vol = Math.min(2.2, Math.max(0.5, vol + normal() * 0.12));
    // A gentle uptrend, interrupted by a drawdown a third of the way in.
    // The seed is one that starts low, dips mid-year and ends near the top.
    const drift = 0.4 - (t > 0.28 && t < 0.42 ? 1.1 : 0);
    price += drift + normal() * 0.9 * vol;
    values.push(price);
  }

  const min = Math.min(...values);
  const max = Math.max(...values);
  const top = 10;
  const bottom = HEIGHT - 8;
  return values
    .map((v, i) => {
      const x = (i / (POINTS - 1)) * WIDTH;
      const y = bottom - ((v - min) / (max - min || 1)) * (bottom - top);
      return `${i === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`;
    })
    .join(" ");
}

const GHOST_PATH = buildPath();

export function PriceGhost() {
  return (
    <div aria-hidden className="relative h-full w-full overflow-hidden rounded-lg">
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="price-ghost absolute inset-0 h-full w-full">
        <path d={`${GHOST_PATH} L${WIDTH} ${HEIGHT} L0 ${HEIGHT} Z`} className="fill-snow-peak/[0.035]" />
        <path
          d={GHOST_PATH}
          className="fill-none stroke-snow-peak/[0.16]"
          strokeWidth={1.5}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {/* The same line, brighter, seen only through a moving window: a light
          travelling along the chart, left to right, the way it will draw. */}
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" className="price-ghost-sheen absolute inset-0 h-full w-full">
        <path
          d={GHOST_PATH}
          className="fill-none stroke-snow-peak/45"
          strokeWidth={1.75}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}
