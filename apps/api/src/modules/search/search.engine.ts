import type { SearchQuery } from "./search.validators.js";

export type SearchHit = {
  id: string;
  name: string;
  bio: string | null;
  yearsExperience: number;
  languages: string[];
  consultationFeePaise: number;
  onlineFeePaise: number | null;
  offersOnline: boolean;
  bookingMode: "INSTANT" | "REQUEST";
  rating: { average: number; count: number } | null; // null = no published reviews (never fabricated)
  clinic: { id: string; name: string; locality: string; city: string; pincode: string; addressLine: string; latitude: number | null; longitude: number | null };
  distanceKm: number | null;
  /** With a requested date: whether a genuinely open slot exists that day (null when no date was requested). */
  hasOpenSlotOnRequestedDate: boolean | null;
};
export type SearchPage = { hits: SearchHit[]; total: number };

/**
 * Search boundary. The Postgres implementation (FTS + PostGIS/Haversine) can be replaced by an OpenSearch
 * implementation without touching controllers or services. Implementations MUST only return publicly
 * bookable doctors: verified, active, and located at an independent or verified-organization clinic.
 */
export interface DoctorSearchEngine {
  search(query: SearchQuery): Promise<SearchPage>;
}
