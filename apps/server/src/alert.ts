import { readFileSync } from "node:fs";

/**
 * Adaptive alert levels ("DEFCON").
 *
 * The relay degrades by refusing to mint *new* resources, never by refusing to
 * read or play existing games. Heuristics may raise the level to 2 on their own;
 * levels 3-5 are manual only, set by writing an integer to the watched file
 * (`ALERT_LEVEL_FILE`, default `<db dir>/alert-level`). Removing the file or
 * writing `auto` returns control to the heuristics.
 */

export type AlertLevel = 0 | 1 | 2 | 3 | 4 | 5;
export type AutoAlertLevel = 0 | 1 | 2;

export interface AlertThresholds {
  maxOpenGames: number;
  maxOpenGamesHard: number;
  maxPendingOneSided: number;
  maxSseConnections: number;
  /** New session rows per minute that count as sustained growth. */
  sessionGrowthPerMinute: number;
  /** Consecutive ticks of growth before the signal counts. */
  sessionGrowthTicks: number;
  /** Distinct pubkeys one address may authenticate in a single tick. */
  distinctAuthPubkeysPerIp: number;
  /** Per-IP auth requests allowed per minute at level 0-2. */
  authRateLimitPerMinute: number;
  /** Consecutive safe ticks required before stepping down one level. */
  downgradeTicks: number;
}

export interface AlertSignals {
  openGames: number;
  pendingOneSided: number;
  sseConnections: number;
  sessionCount: number;
  sessionGrowth: number;
  maxDistinctAuthPubkeysPerIp: number;
}

export interface AlertProgress {
  level: AutoAlertLevel;
  safeTicks: number;
  growthTicks: number;
}

export const INITIAL_ALERT_PROGRESS: AlertProgress = {
  level: 0,
  safeTicks: 0,
  growthTicks: 0,
};

function ratio(value: number, limit: number): number {
  return limit > 0 ? value / limit : 0;
}

/** The level the current pressure signals justify, capped at 2. */
export function targetAutoLevel(
  signals: Pick<
    AlertSignals,
    "openGames" | "pendingOneSided" | "sseConnections" | "maxDistinctAuthPubkeysPerIp"
  >,
  thresholds: AlertThresholds,
  sustainedGrowth: boolean,
): AutoAlertLevel {
  if (
    ratio(signals.openGames, thresholds.maxOpenGames) >= 0.85 ||
    ratio(signals.sseConnections, thresholds.maxSseConnections) >= 0.9 ||
    sustainedGrowth ||
    signals.maxDistinctAuthPubkeysPerIp > thresholds.distinctAuthPubkeysPerIp
  ) {
    return 2;
  }
  if (
    ratio(signals.openGames, thresholds.maxOpenGames) >= 0.6 ||
    ratio(signals.pendingOneSided, thresholds.maxPendingOneSided) >= 0.6
  ) {
    return 1;
  }
  return 0;
}

/**
 * Advances the automatic level. Escalation is immediate; downgrades step down
 * one level at a time after `downgradeTicks` consecutive safe ticks.
 */
export function computeAlertProgress(
  signals: AlertSignals,
  thresholds: AlertThresholds,
  previous: AlertProgress,
): AlertProgress {
  const growthTicks =
    signals.sessionGrowth > thresholds.sessionGrowthPerMinute
      ? previous.growthTicks + 1
      : 0;
  const target = targetAutoLevel(
    signals,
    thresholds,
    growthTicks >= thresholds.sessionGrowthTicks,
  );

  if (target > previous.level) {
    return { level: target, safeTicks: 0, growthTicks };
  }
  if (target === previous.level) {
    return { level: previous.level, safeTicks: 0, growthTicks };
  }

  const safeTicks = previous.safeTicks + 1;
  if (safeTicks >= thresholds.downgradeTicks) {
    return {
      level: (previous.level - 1) as AutoAlertLevel,
      safeTicks: 0,
      growthTicks,
    };
  }
  return { level: previous.level, safeTicks, growthTicks };
}

/**
 * Reads the watched override file. An integer 0-5 pins the level; `auto`, an
 * empty/missing file, or malformed contents return control to the heuristics.
 */
export function parseAlertLevelFile(contents: string | null | undefined): AlertLevel | null {
  const trimmed = contents?.trim().toLowerCase();
  if (!trimmed || trimmed === "auto") {
    return null;
  }
  if (!/^[0-5]$/.test(trimmed)) {
    return null;
  }
  return Number(trimmed) as AlertLevel;
}

export interface AlertLogger {
  info: (fields: Record<string, unknown>, message: string) => void;
  warn: (fields: Record<string, unknown>, message: string) => void;
}

export interface AlertControllerOptions {
  thresholds: AlertThresholds;
  filePath: string;
  log: AlertLogger;
  /** Injectable for tests. Returns file contents or null when absent. */
  readFile?: (path: string) => string | null;
}

/**
 * Holds the effective level. The file is polled on the relay's sweep tick, so
 * an operator updating it over SSH sees the change within a minute.
 */
export class AlertController {
  private readonly thresholds: AlertThresholds;
  private readonly filePath: string;
  private readonly log: AlertLogger;
  private readonly readFile: (path: string) => string | null;
  private auto: AlertProgress = { ...INITIAL_ALERT_PROGRESS };
  private manual: AlertLevel | null = null;
  private lastSessionCount: number | null = null;
  private lastEffective: AlertLevel = 0;

  constructor(options: AlertControllerOptions) {
    this.thresholds = options.thresholds;
    this.filePath = options.filePath;
    this.log = options.log;
    this.readFile = options.readFile ?? defaultReadFile;
  }

  level(): AlertLevel {
    return this.manual ?? this.auto.level;
  }

  autoLevel(): AutoAlertLevel {
    return this.auto.level;
  }

  manualLevel(): AlertLevel | null {
    return this.manual;
  }

  /** Poll the override file and recompute the automatic level. */
  tick(
    signals: Omit<AlertSignals, "sessionGrowth">,
  ): void {
    const contents = this.readFile(this.filePath);
    this.manual = parseAlertLevelFile(contents);

    const sessionGrowth =
      this.lastSessionCount === null
        ? 0
        : Math.max(0, signals.sessionCount - this.lastSessionCount);
    this.lastSessionCount = signals.sessionCount;

    const previousAuto = this.auto;
    this.auto = computeAlertProgress(
      { ...signals, sessionGrowth },
      this.thresholds,
      previousAuto,
    );

    if (this.auto.level !== previousAuto.level) {
      this.log.info(
        {
          from: previousAuto.level,
          to: this.auto.level,
          openGames: signals.openGames,
          maxOpenGames: this.thresholds.maxOpenGames,
          pendingOneSided: signals.pendingOneSided,
          maxPendingOneSided: this.thresholds.maxPendingOneSided,
          sseConnections: signals.sseConnections,
          sessionGrowth,
        },
        "Automatic alert level changed",
      );
    }

    const effective = this.level();
    if (effective !== this.lastEffective) {
      const fields = {
        from: this.lastEffective,
        to: effective,
        manual: this.manual,
        automatic: this.auto.level,
      };
      if (this.manual === null) {
        this.log.info(fields, "Alert level changed");
      } else {
        this.log.warn(fields, "Manual alert level override active");
      }
      this.lastEffective = effective;
    }
  }

  /** Extra proof-of-work hex digits for a creation tier at this level. */
  difficultyOffset(kind: "cold" | "established" | "stale"): number {
    if (this.level() < 1) {
      return 0;
    }
    if (kind === "cold") {
      return 3;
    }
    if (kind === "established") {
      return 2;
    }
    return 0;
  }

  /** Level 3+ reprices session minting, the actual Sybil choke point. */
  authPowRequired(): boolean {
    return this.level() >= 3;
  }

  /** Per-IP auth rate limit: configured normally, tightened to 15/min from level 3. */
  authRateLimit(): number {
    return this.level() >= 3
      ? Math.min(15, this.thresholds.authRateLimitPerMinute)
      : this.thresholds.authRateLimitPerMinute;
  }

  /**
   * Level 4 sheds new-pair invitations only; level 5 sheds every new game row.
   * Reusing an existing open game never reaches this check.
   */
  creationBlocked(decision: { chargeInvite: boolean }): boolean {
    const level = this.level();
    if (level >= 5) {
      return true;
    }
    if (level >= 4) {
      return decision.chargeInvite;
    }
    return false;
  }
}

function defaultReadFile(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}
