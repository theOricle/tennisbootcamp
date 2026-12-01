/**
 * A club we know by name (owner, 2026-10-12), so a block's location note
 * that names it shows the club with its map link. Since the owner's word of
 * 2026-11-30 no group trains at a club by default: a place comes only from
 * a block the coach opens (src/content/locations.ts placeForCohort).
 *
 * Only what the owner gave is held: the club's name and its area. No street
 * address, hours or court counts until the owner provides them; the map link
 * is a Google Maps search for the club's name, never an invented address.
 */
export type TrainingLocation = {
  /** Stable id: ProgramGroup.locationId and the catalog's ?location= value. */
  id: string;
  /** The club as players say it: "Newtonbrook Tennis Club". */
  name: string;
  /** Neighbourhood and city, for a second line: "North York, Toronto". */
  area: string;
  /** Structured data only (PostalAddress, no streetAddress): "North York". */
  locality: string;
  /** Structured data only: the province code, "ON". */
  region: string;
  /** Structured data only: the country code, "CA". */
  country: string;
  /** A Google Maps search link for the club (mapsSearchUrl). */
  mapsUrl: string;
};
