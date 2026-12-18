import { config } from "../config/index.js";
import { Experience } from "../models/experience.model.js";

export interface VerifiedMediaItem {
  url: string;
  thumbnailUrl: string;
  title: string;
  source: string;
  attribution: string;
  license: string;
  sourceUrl: string;
  isExactMatch: boolean;
}

export interface NearbyPlaceItem {
  name: string;
  category: "attraction" | "dining" | "facility";
  subType: string;
  lat: number;
  lon: number;
  distanceMeters: number;
  source: string;
  sourceUrl: string;
}

export interface LocationMeta {
  verified: boolean;
  lat?: number | null | undefined;
  lon?: number | null | undefined;
  displayName: string;
  city: string;
  state: string;
  country: string;
  elevationMeters?: number | null | undefined;
  provider: string;
  osmUrl: string;
  googleMapsUrl: string;
  directionsUrl: string;
  resolvedAt?: Date | null | undefined;
}

export interface ExperienceEnrichmentResult {
  location: LocationMeta;
  media: VerifiedMediaItem[];
  nearby: NearbyPlaceItem[];
  model3d: {
    available: boolean;
    url: string;
    attribution: string;
  };
  summary: {
    description: string;
    sourceUrl: string;
  } | null;
  syncedAt: string;
}

const USER_AGENT = "BookIt-Experiences/1.0 (contact@bookit.local)";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const memoryCache = new Map<string, { expiresAt: number; data: ExperienceEnrichmentResult }>();
const inFlightRequests = new Map<string, Promise<ExperienceEnrichmentResult | null>>();

const STOPWORDS = new Set([
  "the",
  "and",
  "in",
  "of",
  "at",
  "to",
  "for",
  "with",
  "central",
  "tour",
  "trip",
  "experience",
  "adventure",
  "thrills",
  "visit",
  "guided",
  "explore",
  "day",
  "night",
]);

function stripHtml(raw: string): string {
  return raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w));
}

function hasRelevantTokenOverlap(candidateText: string, queryTokens: string[]): boolean {
  if (queryTokens.length === 0) return false;
  const hay = candidateText.toLowerCase();
  return queryTokens.some((tok) => hay.includes(tok));
}

export function isValidImageUrl(url?: string | null): boolean {
  if (!url || typeof url !== "string") return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

async function fetchJsonWithTimeout<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 7000
): Promise<T | null> {
  try {
    const res = await fetch(url, {
      ...init,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("json")) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

interface NominatimItem {
  lat: string;
  lon: string;
  display_name: string;
  class?: string;
  type?: string;
  importance?: number;
  address?: {
    city?: string;
    town?: string;
    village?: string;
    state?: string;
    county?: string;
    country?: string;
  };
}

interface PhotonResponse {
  features?: Array<{
    geometry?: { coordinates?: [number, number] };
    properties?: {
      name?: string;
      city?: string;
      state?: string;
      country?: string;
      osm_value?: string;
      osm_key?: string;
    };
  }>;
}

async function geocodeQuery(query: string): Promise<{
  lat: number;
  lon: number;
  displayName: string;
  city: string;
  state: string;
  country: string;
  provider: string;
} | null> {
  const clean = query.trim();
  if (!clean) return null;

  // 1. OpenStreetMap Nominatim (fetch top 5 and prefer landmarks, regions, cities over random buildings)
  const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&accept-language=en&limit=5&q=${encodeURIComponent(
    clean
  )}`;
  const nomRes = await fetchJsonWithTimeout<NominatimItem[]>(nomUrl);
  const nomCandidates = Array.isArray(nomRes) ? nomRes : [];
  const preferredNom =
    nomCandidates.find((item) =>
      ["tourism", "historic", "natural", "place", "boundary", "leisure", "waterway"].includes(
        item.class || ""
      )
    ) || nomCandidates[0];

  if (preferredNom && preferredNom.lat && preferredNom.lon) {
    const lat = Number(preferredNom.lat);
    const lon = Number(preferredNom.lon);
    if (!Number.isNaN(lat) && !Number.isNaN(lon)) {
      return {
        lat,
        lon,
        displayName: preferredNom.display_name || clean,
        city:
          preferredNom.address?.city ||
          preferredNom.address?.town ||
          preferredNom.address?.village ||
          "",
        state: preferredNom.address?.state || preferredNom.address?.county || "",
        country: preferredNom.address?.country || "",
        provider: "OpenStreetMap Nominatim",
      };
    }
  }

  // 2. Komoot Photon (OpenStreetMap-backed geocoder with typo tolerance)
  const photonUrl = `https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(clean)}`;
  const photonRes = await fetchJsonWithTimeout<PhotonResponse>(photonUrl);
  const feat = photonRes?.features?.[0];
  const coords = feat?.geometry?.coordinates;
  if (coords && coords.length >= 2) {
    const [lon, lat] = coords;
    if (typeof lat === "number" && typeof lon === "number") {
      const props = feat?.properties || {};
      const parts = [props.name, props.city, props.state, props.country].filter(Boolean);
      return {
        lat,
        lon,
        displayName: parts.join(", ") || clean,
        city: props.city || "",
        state: props.state || "",
        country: props.country || "",
        provider: "Photon / OpenStreetMap",
      };
    }
  }

  return null;
}

async function fetchRealElevation(lat: number, lon: number): Promise<number | undefined> {
  const url = `https://api.open-meteo.com/v1/elevation?latitude=${lat}&longitude=${lon}`;
  const res = await fetchJsonWithTimeout<{ elevation?: number[] }>(url, {}, 5000);
  const val = res?.elevation?.[0];
  return typeof val === "number" && Number.isFinite(val) ? Math.round(val) : undefined;
}

export async function resolveRealLocation(
  title: string,
  place: string
): Promise<LocationMeta> {
  const cleanTitle = title.trim();
  const cleanPlace = place
    .trim()
    .replace(/\bhimalyas\b/gi, "Himalayas");

  // Try specific venue/landmark + place first, then place alone, then stripped place
  const candidates = Array.from(
    new Set(
      [
        cleanTitle && cleanPlace ? `${cleanTitle}, ${cleanPlace}` : "",
        cleanPlace,
        cleanPlace.replace(/\b(central|downtown|north|south|east|west)\b/gi, "").trim(),
        cleanTitle,
      ].filter((c) => c.length >= 2)
    )
  );

  let geo: Awaited<ReturnType<typeof geocodeQuery>> = null;
  for (const q of candidates) {
    geo = await geocodeQuery(q);
    if (geo) break;
  }

  if (!geo) {
    return {
      verified: false,
      displayName: cleanPlace || cleanTitle,
      city: "",
      state: "",
      country: "",
      provider: "Unverified",
      osmUrl: `https://www.openstreetmap.org/search?query=${encodeURIComponent(cleanPlace || cleanTitle)}`,
      googleMapsUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
        cleanPlace || cleanTitle
      )}`,
      directionsUrl: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
        cleanPlace || cleanTitle
      )}`,
      resolvedAt: new Date(),
    };
  }

  const elevationMeters = await fetchRealElevation(geo.lat, geo.lon);

  return {
    verified: true,
    lat: geo.lat,
    lon: geo.lon,
    displayName: geo.displayName,
    city: geo.city,
    state: geo.state,
    country: geo.country,
    elevationMeters,
    provider: geo.provider,
    osmUrl: `https://www.openstreetmap.org/?mlat=${geo.lat}&mlon=${geo.lon}#map=15/${geo.lat}/${geo.lon}`,
    googleMapsUrl: `https://www.google.com/maps/search/?api=1&query=${geo.lat},${geo.lon}`,
    directionsUrl: `https://www.google.com/maps/dir/?api=1&destination=${geo.lat},${geo.lon}`,
    resolvedAt: new Date(),
  };
}

export async function fetchNearbyPlaces(
  lat: number,
  lon: number
): Promise<NearbyPlaceItem[]> {
  const results: NearbyPlaceItem[] = [];
  const seenNames = new Set<string>();

  const pushUnique = (item: NearbyPlaceItem) => {
    const key = item.name.trim().toLowerCase();
    if (!key || seenNames.has(key)) return;
    seenNames.add(key);
    results.push(item);
  };

  // 1. Wikipedia Geosearch for genuine nearby landmarks & transit hubs (within 2.5km)
  const wikiGeoUrl = `https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lat}|${lon}&gsradius=2500&gslimit=12&format=json`;
  const wikiGeo = await fetchJsonWithTimeout<{
    query?: {
      geosearch?: Array<{
        title: string;
        lat: number;
        lon: number;
        dist: number;
      }>;
    };
  }>(wikiGeoUrl);

  for (const item of wikiGeo?.query?.geosearch || []) {
    const lower = item.title.toLowerCase();
    const isTransit = /station|metro|airport|railway|terminal|bus/.test(lower);
    pushUnique({
      name: item.title,
      category: isTransit ? "facility" : "attraction",
      subType: isTransit ? "Transit" : "Landmark",
      lat: item.lat,
      lon: item.lon,
      distanceMeters: Math.round(item.dist),
      source: "Wikipedia Geosearch",
      sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(
        item.title.replace(/ /g, "_")
      )}`,
    });
  }

  // 2. OpenStreetMap Overpass API for nearby dining & facilities (within 1.2km)
  const overpassQuery = `[out:json][timeout:8];(node["amenity"~"restaurant|cafe|hospital|parking"](around:1200,${lat},${lon});node["tourism"~"attraction|museum|viewpoint"](around:1200,${lat},${lon}););out body 18;`;
  const overpassData = await fetchJsonWithTimeout<{
    elements?: Array<{
      id: number;
      lat?: number;
      lon?: number;
      tags?: Record<string, string>;
    }>;
  }>(
    "https://overpass-api.de/api/interpreter",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `data=${encodeURIComponent(overpassQuery)}`,
    },
    6500
  );

  for (const el of overpassData?.elements || []) {
    const name = el.tags?.name;
    if (!name || typeof el.lat !== "number" || typeof el.lon !== "number") continue;
    const dist = haversineMeters(lat, lon, el.lat, el.lon);
    const amenity = el.tags?.amenity || "";
    const tourism = el.tags?.tourism || "";

    let category: NearbyPlaceItem["category"] = "attraction";
    let subType = tourism || amenity || "Place";
    if (amenity === "restaurant" || amenity === "cafe") {
      category = "dining";
      subType = amenity === "cafe" ? "Cafe" : "Restaurant";
    } else if (amenity === "hospital" || amenity === "parking") {
      category = "facility";
      subType = amenity === "hospital" ? "Medical" : "Parking";
    } else {
      subType = tourism ? tourism.charAt(0).toUpperCase() + tourism.slice(1) : "Attraction";
    }

    pushUnique({
      name,
      category,
      subType,
      lat: el.lat,
      lon: el.lon,
      distanceMeters: dist,
      source: "OpenStreetMap",
      sourceUrl: `https://www.openstreetmap.org/node/${el.id}`,
    });
  }

  // 3. Fallback dining/facilities via Photon proximity if Overpass returned few dining results
  const diningCount = results.filter((r) => r.category === "dining").length;
  if (diningCount < 3) {
    const photonDining = await fetchJsonWithTimeout<PhotonResponse>(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(
        "restaurant"
      )}&lat=${lat}&lon=${lon}&limit=8`
    );
    for (const feat of photonDining?.features || []) {
      const name = feat.properties?.name;
      const coords = feat.geometry?.coordinates;
      if (!name || !coords || coords.length < 2) continue;
      const [pLon, pLat] = coords;
      if (typeof pLat !== "number" || typeof pLon !== "number") continue;
      const dist = haversineMeters(lat, lon, pLat, pLon);
      if (dist <= 5000) {
        pushUnique({
          name,
          category: "dining",
          subType: "Restaurant",
          lat: pLat,
          lon: pLon,
          distanceMeters: dist,
          source: "OpenStreetMap / Photon",
          sourceUrl: `https://www.openstreetmap.org/?mlat=${pLat}&mlon=${pLon}#map=17/${pLat}/${pLon}`,
        });
      }
    }
  }

  return results.sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 18);
}

interface WikiSearchResponse {
  query?: {
    pages?: Record<
      string,
      {
        title: string;
        extract?: string;
        fullurl?: string;
        thumbnail?: { source: string };
      }
    >;
  };
}

interface CommonsSearchResponse {
  query?: {
    pages?: Record<
      string,
      {
        title: string;
        imageinfo?: Array<{
          url?: string;
          thumburl?: string;
          descriptionurl?: string;
          mime?: string;
          extmetadata?: {
            Artist?: { value?: string };
            LicenseShortName?: { value?: string };
            ObjectName?: { value?: string };
          };
        }>;
      }
    >;
  };
}

async function fetchWikipediaSummaryAndImage(
  title: string,
  place: string,
  city: string,
  country: string
): Promise<{
  media: VerifiedMediaItem[];
  summary: { description: string; sourceUrl: string } | null;
}> {
  const media: VerifiedMediaItem[] = [];
  let summary: { description: string; sourceUrl: string } | null = null;

  const queryTokens = tokenize(`${title} ${place} ${city}`);
  const searchQueries = Array.from(
    new Set(
      [
        `${title} ${city || place}`.trim(),
        place.trim(),
        city.trim(),
      ].filter((q) => q.length >= 2)
    )
  );

  for (const q of searchQueries) {
    const wikiUrl = `https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(
      q
    )}&gsrlimit=3&prop=pageimages|info|extracts&inprop=url&exintro=1&explaintext=1&pithumbsize=1200&format=json`;
    const data = await fetchJsonWithTimeout<WikiSearchResponse>(wikiUrl);
    const pages = Object.values(data?.query?.pages || {});
    for (const page of pages) {
      const candidateText = `${page.title} ${page.extract || ""}`;
      if (!hasRelevantTokenOverlap(candidateText, queryTokens)) continue;
      if (/pageant|airport|discography|filmography|album|episode|season\s+\d+/i.test(page.title)) {
        continue;
      }

      const isTitleOrPlaceMatch =
        hasRelevantTokenOverlap(page.title, tokenize(title)) ||
        hasRelevantTokenOverlap(page.title, tokenize(place.replace(/\bhimalyas\b/gi, "Himalayas")));

      if (!isTitleOrPlaceMatch) continue;

      if (!summary && page.extract && page.fullurl) {
        summary = {
          description: page.extract.slice(0, 320).trim(),
          sourceUrl: page.fullurl,
        };
      }

      if (page.thumbnail?.source && isValidImageUrl(page.thumbnail.source)) {
        media.push({
          url: page.thumbnail.source,
          thumbnailUrl: page.thumbnail.source,
          title: page.title,
          source: "Wikipedia",
          attribution: "Wikimedia Commons / Wikipedia",
          license: "CC / Public Domain",
          sourceUrl: page.fullurl || "https://en.wikipedia.org",
          isExactMatch: isTitleOrPlaceMatch,
        });
      }
    }
    if (media.length > 0 && summary) break;
  }

  // Wikimedia Commons high-res verified photos
  const normalizedPlace = place.replace(/\bhimalyas\b/gi, "Himalayas");
  const commonsQuery = `${title} ${city || country || normalizedPlace}`.trim();
  const placeOnlyQuery = `${normalizedPlace} ${country}`.trim();
  for (const cq of Array.from(new Set([commonsQuery, placeOnlyQuery].filter(Boolean)))) {
    const commonsUrl = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
      cq
    )}&gsrlimit=6&prop=imageinfo&iiprop=url|extmetadata|mime&iiurlwidth=1280&format=json`;
    const commonsRes = await fetchJsonWithTimeout<CommonsSearchResponse>(commonsUrl);
    const pages = Object.values(commonsRes?.query?.pages || {});

    for (const page of pages) {
      const info = page.imageinfo?.[0];
      if (!info) continue;
      const mime = info.mime || "";
      if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mime)) continue;
      const imgUrl = info.thumburl || info.url || "";
      if (!isValidImageUrl(imgUrl)) continue;
      if (/logo|icon|map|flag|diagram|coat_of_arms|plan|engraving|piranesi|sketch/i.test(page.title)) {
        continue;
      }
      if (!hasRelevantTokenOverlap(page.title, queryTokens)) continue;

      const isExact =
        hasRelevantTokenOverlap(page.title, tokenize(title)) ||
        hasRelevantTokenOverlap(page.title, tokenize(normalizedPlace));
      if (!isExact) continue;

      const artist = stripHtml(info.extmetadata?.Artist?.value || "Wikimedia Contributor").slice(
        0,
        80
      );
      const license = stripHtml(info.extmetadata?.LicenseShortName?.value || "CC License");

      media.push({
        url: imgUrl,
        thumbnailUrl: imgUrl,
        title: page.title.replace(/^File:/, "").replace(/\.[a-z]+$/i, ""),
        source: "Wikimedia Commons",
        attribution: artist,
        license,
        sourceUrl: info.descriptionurl || "https://commons.wikimedia.org",
        isExactMatch: isExact,
      });
    }
    if (media.length >= 4) break;
  }

  return { media, summary };
}

async function fetchUnsplashPhotos(query: string): Promise<VerifiedMediaItem[]> {
  if (!config.unsplashAccessKey) return [];
  const url = `https://api.unsplash.com/search/photos?query=${encodeURIComponent(
    query
  )}&per_page=4&orientation=landscape`;
  const data = await fetchJsonWithTimeout<{
    results?: Array<{
      alt_description?: string;
      urls?: { regular?: string; small?: string };
      user?: { name?: string; links?: { html?: string } };
      links?: { html?: string };
    }>;
  }>(url, {
    headers: { Authorization: `Client-ID ${config.unsplashAccessKey}` },
  });

  const out: VerifiedMediaItem[] = [];
  for (const item of data?.results || []) {
    if (!isValidImageUrl(item.urls?.regular)) continue;
    out.push({
      url: item.urls!.regular!,
      thumbnailUrl: item.urls?.small || item.urls!.regular!,
      title: item.alt_description || query,
      source: "Unsplash",
      attribution: item.user?.name ? `Photo by ${item.user.name} on Unsplash` : "Unsplash",
      license: "Unsplash License",
      sourceUrl: item.links?.html || item.user?.links?.html || "https://unsplash.com",
      isExactMatch: true,
    });
  }
  return out;
}

async function fetchPexelsPhotos(query: string): Promise<VerifiedMediaItem[]> {
  if (!config.pexelsApiKey) return [];
  const url = `https://api.pexels.com/v1/search?query=${encodeURIComponent(
    query
  )}&per_page=4&orientation=landscape`;
  const data = await fetchJsonWithTimeout<{
    photos?: Array<{
      alt?: string;
      photographer?: string;
      url?: string;
      src?: { large?: string; medium?: string };
    }>;
  }>(url, {
    headers: { Authorization: config.pexelsApiKey },
  });

  const out: VerifiedMediaItem[] = [];
  for (const item of data?.photos || []) {
    if (!isValidImageUrl(item.src?.large)) continue;
    out.push({
      url: item.src!.large!,
      thumbnailUrl: item.src?.medium || item.src!.large!,
      title: item.alt || query,
      source: "Pexels",
      attribution: item.photographer ? `Photo by ${item.photographer} on Pexels` : "Pexels",
      license: "Pexels License",
      sourceUrl: item.url || "https://www.pexels.com",
      isExactMatch: true,
    });
  }
  return out;
}

async function fetchGooglePlacesPhotos(
  query: string
): Promise<VerifiedMediaItem[]> {
  if (!config.googlePlacesApiKey) return [];
  const searchUrl = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(
    query
  )}&key=${encodeURIComponent(config.googlePlacesApiKey)}`;
  const res = await fetchJsonWithTimeout<{
    results?: Array<{
      name?: string;
      place_id?: string;
      photos?: Array<{ photo_reference?: string; html_attributions?: string[] }>;
    }>;
  }>(searchUrl);

  const first = res?.results?.[0];
  if (!first?.photos?.length) return [];

  const out: VerifiedMediaItem[] = [];
  for (const photo of first.photos.slice(0, 3)) {
    if (!photo.photo_reference) continue;
    try {
      // Follow redirect on server so API key is never leaked to client URLs
      const photoEndpoint = `https://maps.googleapis.com/maps/api/place/photo?maxwidth=1200&photo_reference=${encodeURIComponent(
        photo.photo_reference
      )}&key=${encodeURIComponent(config.googlePlacesApiKey)}`;
      const redirectRes = await fetch(photoEndpoint, {
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      const cdnUrl = redirectRes.headers.get("location");
      if (cdnUrl && isValidImageUrl(cdnUrl) && !cdnUrl.includes(config.googlePlacesApiKey)) {
        out.push({
          url: cdnUrl,
          thumbnailUrl: cdnUrl,
          title: first.name || query,
          source: "Google Places",
          attribution: stripHtml(photo.html_attributions?.[0] || "Google Places Contributor"),
          license: "Google Places Attribution",
          sourceUrl: first.place_id
            ? `https://www.google.com/maps/place/?q=place_id:${first.place_id}`
            : "https://maps.google.com",
          isExactMatch: true,
        });
      }
    } catch {
      // Skip unresolved photo redirect
    }
  }
  return out;
}

export async function getOrEnrichExperience(
  experienceId: string,
  forceRefresh = false
): Promise<ExperienceEnrichmentResult | null> {
  const memHit = !forceRefresh ? memoryCache.get(experienceId) : undefined;
  if (memHit && memHit.expiresAt > Date.now()) {
    return memHit.data;
  }

  const existingPromise = !forceRefresh ? inFlightRequests.get(experienceId) : undefined;
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<ExperienceEnrichmentResult | null> => {
    const exp = await Experience.findById(experienceId);
    if (!exp) return null;

    const syncedAt = exp.enrichmentSyncedAt ? new Date(exp.enrichmentSyncedAt).getTime() : 0;
    const isDbCacheFresh =
      !forceRefresh &&
      syncedAt > 0 &&
      Date.now() - syncedAt < CACHE_TTL_MS &&
      exp.locationMeta &&
      exp.verifiedMedia.length > 0;

    if (isDbCacheFresh && exp.locationMeta) {
      const cached: ExperienceEnrichmentResult = {
        location: {
          verified: Boolean(exp.locationMeta.verified),
          lat: exp.locationMeta.lat ?? undefined,
          lon: exp.locationMeta.lon ?? undefined,
          displayName: exp.locationMeta.displayName || exp.place,
          city: exp.locationMeta.city || "",
          state: exp.locationMeta.state || "",
          country: exp.locationMeta.country || "",
          elevationMeters: exp.locationMeta.elevationMeters ?? undefined,
          provider: exp.locationMeta.provider || "",
          osmUrl: exp.locationMeta.osmUrl || "",
          googleMapsUrl: exp.locationMeta.googleMapsUrl || "",
          directionsUrl: exp.locationMeta.directionsUrl || "",
          resolvedAt: exp.locationMeta.resolvedAt || undefined,
        },
        media: (exp.verifiedMedia || []).map((m) => ({
          url: m.url,
          thumbnailUrl: m.thumbnailUrl || m.url,
          title: m.title || exp.title,
          source: m.source,
          attribution: m.attribution || "",
          license: m.license || "",
          sourceUrl: m.sourceUrl || "",
          isExactMatch: m.isExactMatch ?? true,
        })),
        nearby: (exp.nearbyPlaces || []).map((n) => ({
          name: n.name,
          category: n.category,
          subType: n.subType || "",
          lat: n.lat,
          lon: n.lon,
          distanceMeters: n.distanceMeters || 0,
          source: n.source || "OpenStreetMap",
          sourceUrl: n.sourceUrl || "",
        })),
        model3d: {
          available: Boolean(exp.model3dUrl && isValidImageUrl(exp.model3dUrl)),
          url: exp.model3dUrl || "",
          attribution: exp.model3dAttribution || "",
        },
        summary: null,
        syncedAt: new Date(syncedAt).toISOString(),
      };
      memoryCache.set(experienceId, { expiresAt: Date.now() + CACHE_TTL_MS, data: cached });
      return cached;
    }

    // 1. Resolve real geographic coordinates & elevation
    const location = await resolveRealLocation(exp.title, exp.place);

    // 2. Fetch nearby attractions, dining, facilities if coordinates verified
    const nearby =
      location.verified && typeof location.lat === "number" && typeof location.lon === "number"
        ? await fetchNearbyPlaces(location.lat, location.lon)
        : [];

    // 3. Gather verified photographs (Database primary + Google Places / Wikipedia / Commons / Unsplash / Pexels)
    const mediaMap = new Map<string, VerifiedMediaItem>();
    const addMedia = (item: VerifiedMediaItem) => {
      if (!isValidImageUrl(item.url)) return;
      const key = item.url.split("?")[0] || item.url;
      if (!mediaMap.has(key)) {
        mediaMap.set(key, item);
      }
    };

    if (isValidImageUrl(exp.pic)) {
      addMedia({
        url: exp.pic,
        thumbnailUrl: exp.pic,
        title: exp.title,
        source: "Listing Database",
        attribution: "Provided by experience host",
        license: "Host Listing Asset",
        sourceUrl: "",
        isExactMatch: true,
      });
    }

    for (const gUrl of exp.gallery || []) {
      if (isValidImageUrl(gUrl)) {
        addMedia({
          url: gUrl,
          thumbnailUrl: gUrl,
          title: exp.title,
          source: "Listing Gallery",
          attribution: "Provided by experience host",
          license: "Host Listing Asset",
          sourceUrl: "",
          isExactMatch: true,
        });
      }
    }

    const searchQuery = `${exp.title} ${location.city || exp.place} ${location.country}`.trim();

    const [googlePhotos, wikiRes, unsplashPhotos, pexelsPhotos] = await Promise.all([
      fetchGooglePlacesPhotos(searchQuery),
      fetchWikipediaSummaryAndImage(exp.title, exp.place, location.city, location.country),
      fetchUnsplashPhotos(searchQuery),
      fetchPexelsPhotos(searchQuery),
    ]);

    for (const p of [...googlePhotos, ...wikiRes.media, ...unsplashPhotos, ...pexelsPhotos]) {
      addMedia(p);
      if (mediaMap.size >= 8) break;
    }

    const verifiedMedia = Array.from(mediaMap.values()).slice(0, 8);
    const now = new Date();

    exp.set("locationMeta", location);
    exp.set("verifiedMedia", verifiedMedia);
    exp.set("nearbyPlaces", nearby);
    exp.enrichmentSyncedAt = now;
    await exp.save();

    const result: ExperienceEnrichmentResult = {
      location,
      media: verifiedMedia,
      nearby,
      model3d: {
        available: Boolean(exp.model3dUrl && isValidImageUrl(exp.model3dUrl)),
        url: exp.model3dUrl || "",
        attribution: exp.model3dAttribution || "",
      },
      summary: wikiRes.summary,
      syncedAt: now.toISOString(),
    };

    memoryCache.set(experienceId, { expiresAt: Date.now() + CACHE_TTL_MS, data: result });
    return result;
  })();

  inFlightRequests.set(experienceId, task);
  try {
    return await task;
  } finally {
    inFlightRequests.delete(experienceId);
  }
}

export function invalidateExperienceEnrichmentCache(experienceId: string): void {
  memoryCache.delete(experienceId);
}
