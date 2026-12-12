import type { GameOffers } from "./api";
import type { CachedGame } from "./storage";

export function gameResult(summary: CachedGame): string {
  if (summary.meta.closedAt && summary.state.status === "active") {
    return "Archived duplicate";
  }
  if (summary.state.status === "forfeit") {
    return summary.state.forfeitBy === summary.myIndex
      ? `${summary.peerName} won by forfeit`
      : "You won by forfeit";
  }
  if (summary.state.status === "won") {
    return summary.state.turn === summary.myIndex ? "You won" : `${summary.peerName} won`;
  }
  if (summary.state.status === "draw") {
    return "Draw";
  }
  return summary.state.turn === summary.myIndex ? "Your turn" : `Waiting for ${summary.peerName}`;
}

export function isActiveGame(summary: CachedGame): boolean {
  return summary.state.status === "active" && !summary.meta.closedAt;
}

export function gameEndedAt(summary: CachedGame): number {
  const endedAt = summary.meta.closedAt ?? summary.meta.updatedAt;
  const time = Date.parse(endedAt);
  return Number.isNaN(time) ? 0 : time;
}

export function compareGamesByEndedDesc(a: CachedGame, b: CachedGame): number {
  return gameEndedAt(b) - gameEndedAt(a);
}

function lastMoveAt(summary: CachedGame): number {
  const time = Date.parse(summary.meta.updatedAt);
  return Number.isNaN(time) ? 0 : time;
}

export function compareActiveGames(a: CachedGame, b: CachedGame): number {
  const aWaiting = a.state.turn === a.myIndex;
  const bWaiting = b.state.turn === b.myIndex;
  if (aWaiting !== bWaiting) {
    return aWaiting ? -1 : 1;
  }
  return lastMoveAt(b) - lastMoveAt(a);
}

export function gameStatus(
  summary: CachedGame,
  offers: GameOffers | null,
  myPubkey: string,
): string {
  const rematch = offers?.rematch ?? null;
  const match = offers?.match ?? null;
  const active = isActiveGame(summary);

  if (active && match?.status === "requested" && match.gameId === summary.meta.id) {
    return summary.state.turn === summary.myIndex
      ? "Match requested · make a move to accept"
      : "Match requested · waiting for opponent";
  }
  if (active && rematch?.status === "requested" && rematch.newGameId === summary.meta.id) {
    return summary.state.turn === summary.myIndex
      ? "Rematch requested · make a move to accept"
      : "Rematch requested · waiting for opponent";
  }
  if (match?.status === "declined" && match.gameId === summary.meta.id) {
    return match.declinedBy === match.requestedBy ? "Match cancelled" : "Match declined";
  }
  if (rematch?.status === "declined" && rematch.newGameId === summary.meta.id) {
    return rematch.declinedBy === rematch.requestedBy ? "Rematch cancelled" : "Rematch declined";
  }

  const result = gameResult(summary);
  if (rematch?.status === "requested") {
    return rematch.requestedBy === myPubkey
      ? `${result} · Rematch requested`
      : `${result} · Rematch wanted`;
  }
  if (rematch?.status === "declined") {
    return `${result} · Rematch declined`;
  }
  return result;
}
