/** Group nearby projected positions without dropping any selectable point. */
export function groupNearbyPins<T>(markers: T[], project: (marker: T) => { x: number; y: number }, radius: number): T[][] {
  const groups: { members: T[]; x: number; y: number }[] = [];
  for (const marker of markers) {
    const { x, y } = project(marker);
    const group = groups.find(g => Math.hypot(x - g.x, y - g.y) < radius);
    if (group) group.members.push(marker);
    else groups.push({ members: [marker], x, y });
  }
  return groups.map(g => g.members);
}
