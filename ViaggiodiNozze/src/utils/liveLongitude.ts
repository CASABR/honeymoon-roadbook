export const shortestLongitudeDelta = (from: number, to: number): number => ((to - from + 540) % 360) - 180;
export const longitudeMidpoint = (from: number, to: number): number => shortestLongitudeDelta(0, from + shortestLongitudeDelta(from, to) / 2);
