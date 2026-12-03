import { markGameReviewed, type GameMeta } from "./api";
import type { CachedGame } from "./storage";

/**
 * A finished game can be filed locally (resultAcknowledgedAt) before the relay
 * records the review, for example when the background review request is lost.
 * Without the relay marker, the game looks unreviewed to a fresh device and is
 * loaded again after its local copy is deleted. Re-send the missing review
 * markers in the background so the relay eventually matches the device.
 */
export function syncAcknowledgedReviews(
  metas: GameMeta[],
  cachedGames: CachedGame[],
): void {
  if (cachedGames.length === 0) {
    return;
  }

  const cachedById = new Map(cachedGames.map((game) => [game.meta.id, game]));
  for (const meta of metas) {
    if (!meta.closedAt || meta.reviewedAt) {
      continue;
    }
    const cached = cachedById.get(meta.id);
    if (cached?.resultAcknowledgedAt) {
      void markGameReviewed(meta.id).catch(() => {});
    }
  }
}
