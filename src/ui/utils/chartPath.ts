export interface ChartPoint {
  x: number;
  y: number;
}

/**
 * Build a smooth cubic Bezier SVG path through points, clamping control-point
 * Y values within [minY, maxY] so steep jumps never overshoot the chart bounds.
 */
export function buildSmoothLinePath(
  points: ChartPoint[],
  minY: number,
  maxY: number,
): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;

  const clampY = (y: number) => Math.max(minY, Math.min(maxY, y));
  const parts: string[] = [`M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`];

  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];

    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = clampY(p2.y - (p3.y - p1.y) / 6);

    parts.push(
      `C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`,
    );
  }

  return parts.join(" ");
}

/**
 * Build a smooth Bezier SVG path across contiguous active segments, breaking
 * the line across empty gaps instead of dropping to 0%.
 */
export function buildSegmentedSmoothLinePath(
  segments: ChartPoint[][],
  minY: number,
  maxY: number,
): string {
  return segments
    .filter((seg) => seg.length >= 2)
    .map((seg) => buildSmoothLinePath(seg, minY, maxY))
    .filter(Boolean)
    .join(" ");
}

/**
 * Build straight dashed bridge segments connecting adjacent active segments
 * across idle gaps.
 */
export function buildGapBridgePath(segments: ChartPoint[][]): string {
  const nonEmpty = segments.filter((seg) => seg.length > 0);
  if (nonEmpty.length < 2) return "";

  const parts: string[] = [];
  for (let i = 0; i < nonEmpty.length - 1; i++) {
    const prevSeg = nonEmpty[i];
    const nextSeg = nonEmpty[i + 1];
    const from = prevSeg[prevSeg.length - 1];
    const to = nextSeg[0];
    parts.push(`M ${from.x.toFixed(1)} ${from.y.toFixed(1)} L ${to.x.toFixed(1)} ${to.y.toFixed(1)}`);
  }
  return parts.join(" ");
}
