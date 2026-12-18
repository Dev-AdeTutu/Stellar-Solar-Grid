/**
 * Edge runtime status lookup.
 *
 * `routes/meters.ts` imports `getEdgeStatus` from this module, but the
 * module did not exist, so the backend could not load at all. No edge
 * runtime registry exists yet, so this returns null and the route responds
 * 404 EDGE_NOT_FOUND, as it already handles.
 */
export function getEdgeStatus(
  _meterId: string,
  _limit: number,
): Record<string, unknown> | null {
  return null;
}
