import type { Contact } from "./storage";

/**
 * A short, stable slice of a player's public key. The full public key is a
 * canonical JWK, so the last characters of the raw JSON are not distinctive.
 * The key material (`x`) is unique per player, and its final four characters
 * are enough to tell duplicate local display names apart.
 */
export function shortPlayerId(pubkey: string): string {
  try {
    const jwk = JSON.parse(pubkey) as JsonWebKey;
    const material =
      typeof jwk.x === "string" && jwk.x.length >= 4
        ? jwk.x
        : typeof jwk.y === "string" && jwk.y.length >= 4
          ? jwk.y
          : pubkey;
    return material.slice(-4);
  } catch {
    return pubkey.slice(-4);
  }
}

export function displayNameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/**
 * Returns the normalized display names that occur more than once among the
 * local contacts. Only those names need a player-ID suffix for disambiguation.
 */
export function duplicateDisplayNameKeys(
  contacts: Array<Pick<Contact, "name">>,
): Set<string> {
  const counts = new Map<string, number>();
  for (const contact of contacts) {
    const key = displayNameKey(contact.name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const duplicates = new Set<string>();
  for (const [key, count] of counts) {
    if (count > 1) {
      duplicates.add(key);
    }
  }
  return duplicates;
}
