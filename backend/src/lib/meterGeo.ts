/**
 * GPS validation + reverse geocoding for meter registration (#1307).
 *
 * - latitude must be within -90..90 and longitude within -180..180
 * - the coordinates are reverse-geocoded (OpenCage when OPENCAGE_API_KEY is
 *   set, otherwise OpenStreetMap Nominatim) to a country code and region
 * - when ALLOWED_REGIONS (comma-separated ISO 3166-1 alpha-2 codes) is set,
 *   registrations outside those countries are rejected
 */
import { indexMeterGeo } from "./meterMetadataIndex.js";
import { logger } from "./logger.js";

export class LocationError extends Error {
  constructor(
    message: string,
    readonly code: "INVALID_COORDINATES" | "REGION_NOT_ALLOWED" | "GEOCODING_FAILED",
    readonly status: number,
  ) {
    super(message);
  }
}

export type ResolvedLocation = {
  lat: number;
  lng: number;
  country: string | null;
  region: string | null;
};

export function validateCoordinates(lat: unknown, lng: unknown): { lat: number; lng: number } {
  const la = typeof lat === "string" && lat.trim() !== "" ? Number(lat) : lat;
  const ln = typeof lng === "string" && lng.trim() !== "" ? Number(lng) : lng;
  if (typeof la !== "number" || !Number.isFinite(la) || la < -90 || la > 90) {
    throw new LocationError("location_lat must be a number between -90 and 90", "INVALID_COORDINATES", 400);
  }
  if (typeof ln !== "number" || !Number.isFinite(ln) || ln < -180 || ln > 180) {
    throw new LocationError("location_lng must be a number between -180 and 180", "INVALID_COORDINATES", 400);
  }
  return { lat: la, lng: ln };
}

export function allowedRegions(): string[] {
  return (process.env.ALLOWED_REGIONS ?? "")
    .split(",")
    .map((r) => r.trim().toUpperCase())
    .filter(Boolean);
}

async function reverseGeocode(lat: number, lng: number): Promise<{ country: string | null; region: string | null }> {
  const key = process.env.OPENCAGE_API_KEY;
  if (key) {
    const url = `https://api.opencagedata.com/geocode/v1/json?q=${lat}+${lng}&key=${encodeURIComponent(key)}&no_annotations=1&limit=1`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`OpenCage responded ${res.status}`);
    const data = (await res.json()) as { results?: Array<{ components?: Record<string, string> }> };
    const c = data.results?.[0]?.components ?? {};
    return { country: c.country_code ? c.country_code.toUpperCase() : null, region: c.state ?? c.region ?? c.county ?? null };
  }
  const base = process.env.NOMINATIM_URL ?? "https://nominatim.openstreetmap.org";
  const url = `${base}/reverse?format=jsonv2&zoom=5&addressdetails=1&lat=${lat}&lon=${lng}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "stellar-solar-grid-backend" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Nominatim responded ${res.status}`);
  const data = (await res.json()) as { address?: Record<string, string> };
  const a = data.address ?? {};
  return { country: a.country_code ? a.country_code.toUpperCase() : null, region: a.state ?? a.region ?? a.county ?? null };
}

/**
 * Validate coordinates, reverse-geocode them and enforce ALLOWED_REGIONS.
 * If geocoding is unavailable the registration is only blocked when a region
 * allow-list is configured (we cannot prove the meter is in an allowed region).
 */
export async function resolveMeterLocation(lat: unknown, lng: unknown): Promise<ResolvedLocation> {
  const coords = validateCoordinates(lat, lng);
  const allowed = allowedRegions();
  let country: string | null = null;
  let region: string | null = null;
  try {
    ({ country, region } = await reverseGeocode(coords.lat, coords.lng));
  } catch (err) {
    logger.warn("Reverse geocoding failed", { err });
    if (allowed.length > 0) {
      throw new LocationError("Could not determine the region for these coordinates", "GEOCODING_FAILED", 503);
    }
  }
  if (allowed.length > 0 && (!country || !allowed.includes(country))) {
    throw new LocationError(
      `Meter location (${country ?? "unknown"}) is outside the allowed regions: ${allowed.join(", ")}`,
      "REGION_NOT_ALLOWED",
      422,
    );
  }
  return { ...coords, country, region };
}

/** Persist a resolved location for a registered meter. */
export function saveMeterLocation(meterId: string, loc: ResolvedLocation): void {
  indexMeterGeo(meterId, loc.lat, loc.lng, loc.country, loc.region);
}
