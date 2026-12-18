import type { PhaseTime, SeerMode } from '../dsl/ir.ts';
import { detectGameOutcome, type GameOutcome } from '../engine/outcome.ts';
import type {
  GroundFact,
  PhaseReport,
  ScheduledPrompt,
} from '../engine/types.ts';
import type { PersistedConfig } from '../storage/idb.ts';
import {
  computeGameDurationMs,
  type AuditEntry,
  type DeckSlot,
  type DmView,
  type RoomLayout,
  type StoreState,
} from './gameStore.ts';

export type DebugEnvironment = {
  readonly userAgent?: string;
  readonly viewport?: { readonly width: number; readonly height: number };
  readonly url?: string;
};

export type DebugPlayerSummary = {
  readonly playerId: string;
  readonly name: string;
  readonly seatIndex: number;
  readonly alive: boolean;
  readonly roles: readonly string[];
  readonly diedAt?: PhaseTime;
  readonly deathCause?: string;
  readonly inHouseId: string;
  readonly bittenPending?: boolean;
  readonly loversWith: readonly string[];
  readonly tags: readonly string[];
  readonly buffs: readonly string[];
};

export type DebugReport = {
  readonly schema: 'werwolf-dm-bugreport/v1';
  readonly exportedAt: string;
  readonly appVersion: string;
  readonly feedback: string;
  readonly environment?: DebugEnvironment;
  readonly config: {
    readonly setupDeck: readonly DeckSlot[];
    readonly wakeOrder: readonly string[];
    readonly callDeadRoles: boolean;
    readonly wakeOverlayEnabled?: boolean;
    readonly sinkInactiveRoles: boolean;
    readonly seerMode: SeerMode;
    readonly activeView: DmView;
    readonly roomLayout: RoomLayout;
    readonly customHouseRules: string;
  };
  readonly durationMs?: number | null;
  readonly log: readonly GroundFact[];
  readonly auditLog?: readonly AuditEntry[];
  readonly snapshot: {
    readonly currentPhase: PhaseTime;
    readonly gameOutcome: GameOutcome | null;
    readonly players: readonly DebugPlayerSummary[];
    readonly reactivePrompts: readonly ScheduledPrompt[];
    readonly scheduledPrompts: readonly ScheduledPrompt[];
    readonly latestReport?: PhaseReport;
    readonly phaseReportsCount: number;
    readonly irDiagnostics: {
      readonly errors: readonly unknown[];
      readonly ambiguities: readonly unknown[];
    };
  };
};

export type ParsedImportPayload = {
  readonly facts: readonly GroundFact[];
  readonly customHouseRules?: string;
  readonly config?: PersistedConfig;
  readonly auditLog?: readonly AuditEntry[];
};

export function getAppVersion(): string {
  return typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
}

export function buildDebugReport(
  state: StoreState,
  feedback: string,
  options?: {
    readonly appVersion?: string;
    readonly exportedAt?: string;
    readonly environment?: DebugEnvironment;
  },
): DebugReport {
  const players: DebugPlayerSummary[] = state.evaluation.players.map((p) => ({
    playerId: p.playerId,
    name: p.name,
    seatIndex: p.seatIndex,
    alive: p.alive,
    roles: [...p.roles],
    ...(p.diedAt ? { diedAt: p.diedAt } : {}),
    ...(p.deathCause ? { deathCause: p.deathCause } : {}),
    inHouseId: p.inHouseId,
    ...(p.bittenPending ? { bittenPending: true } : {}),
    loversWith: [...p.loversWith],
    tags: [...p.tags],
    buffs: [...p.buffs],
  }));

  return {
    schema: 'werwolf-dm-bugreport/v1',
    exportedAt: options?.exportedAt ?? new Date().toISOString(),
    appVersion: options?.appVersion ?? getAppVersion(),
    feedback: feedback.trim(),
    ...(options?.environment ? { environment: options.environment } : {}),
    config: {
      setupDeck: state.setupDeck.map((sl) => ({ ...sl, roles: [...sl.roles] })),
      wakeOrder: [...state.wakeOrder],
      callDeadRoles: state.callDeadRoles,
      wakeOverlayEnabled: state.wakeOverlayEnabled,
      sinkInactiveRoles: state.sinkInactiveRoles,
      seerMode: state.seerMode,
      activeView: state.activeView,
      roomLayout: state.roomLayout,
      customHouseRules: state.customHouseRules,
    },
    durationMs: computeGameDurationMs(state.log),
    log: [...state.log],
    auditLog: [...state.auditLog],
    snapshot: {
      currentPhase: state.evaluation.currentPhase,
      gameOutcome: detectGameOutcome(state.ir, state.evaluation),
      players,
      reactivePrompts: state.evaluation.reactivePrompts,
      scheduledPrompts: state.scheduledPrompts,
      ...(state.evaluation.latestReport ? { latestReport: state.evaluation.latestReport } : {}),
      phaseReportsCount: state.evaluation.phaseReports.length,
      irDiagnostics: {
        errors: [...state.ir.errors],
        ambiguities: [...state.ir.ambiguities],
      },
    },
  };
}

export function formatDebugReportFilename(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  return `werwolf-dm-bugreport-${y}-${m}-${d}-${hh}${mm}.json`;
}

function isValidFactArray(raw: unknown): raw is readonly GroundFact[] {
  return (
    Array.isArray(raw) &&
    raw.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as GroundFact).id === 'string' &&
        typeof (item as GroundFact).kind === 'string',
    )
  );
}

export function parseImportedLogOrReport(raw: unknown): ParsedImportPayload | null {
  if (isValidFactArray(raw)) {
    return { facts: raw };
  }

  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== 'werwolf-dm-bugreport/v1' || !isValidFactArray(obj.log)) {
    return null;
  }

  const rawCfg =
    obj.config && typeof obj.config === 'object'
      ? (obj.config as Record<string, unknown>)
      : undefined;

  const customHouseRules =
    rawCfg && typeof rawCfg.customHouseRules === 'string' ? rawCfg.customHouseRules : undefined;

  const config: PersistedConfig | undefined = rawCfg
    ? {
        ...(Array.isArray(rawCfg.setupDeck)
          ? { setupDeck: rawCfg.setupDeck as readonly DeckSlot[] }
          : {}),
        ...(typeof rawCfg.callDeadRoles === 'boolean'
          ? { callDeadRoles: rawCfg.callDeadRoles }
          : {}),
        ...(typeof rawCfg.wakeOverlayEnabled === 'boolean'
          ? { wakeOverlayEnabled: rawCfg.wakeOverlayEnabled }
          : {}),
        ...(typeof rawCfg.sinkInactiveRoles === 'boolean'
          ? { sinkInactiveRoles: rawCfg.sinkInactiveRoles }
          : {}),
        ...(rawCfg.seerMode === 'aura' ||
        rawCfg.seerMode === 'reveal' ||
        rawCfg.seerMode === 'drugged_reveal'
          ? { seerMode: rawCfg.seerMode }
          : {}),
        ...(rawCfg.activeView === 'seats' ||
        rawCfg.activeView === 'deck' ||
        rawCfg.activeView === 'play'
          ? { activeView: rawCfg.activeView }
          : {}),
        ...(rawCfg.roomLayout && typeof rawCfg.roomLayout === 'object'
          ? { roomLayout: rawCfg.roomLayout as RoomLayout }
          : {}),
      }
    : undefined;

  const auditLog = Array.isArray(obj.auditLog)
    ? (obj.auditLog as readonly AuditEntry[])
    : undefined;

  return {
    facts: obj.log,
    ...(customHouseRules !== undefined ? { customHouseRules } : {}),
    ...(config ? { config } : {}),
    ...(auditLog ? { auditLog } : {}),
  };
}
