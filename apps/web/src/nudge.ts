/** How long an opponent must have been waiting before a nudge is offered. */
export const NUDGE_AFTER_MS = 1000 * 60 * 60 * 6;

/** True when the opponent's last action is old enough for a nudge. */
export function nudgeWindowOpen(updatedAt: string, now = Date.now()): boolean {
  const lastAction = Date.parse(updatedAt);
  return Number.isFinite(lastAction) && now - lastAction >= NUDGE_AFTER_MS;
}
