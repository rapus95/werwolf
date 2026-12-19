import { loadBuiltinProgram } from '../dsl/compiler.ts';
import type { CompiledProgram, PhaseTime, SeerMode } from '../dsl/ir.ts';
import { createEvaluationCache, evaluateWithCache, type EvaluationCache } from '../engine/cache.ts';
import { formatEmitsSummary } from '../engine/datalog.ts';
import { detectGameOutcome } from '../engine/outcome.ts';
import { areRolelessSeatsDisabled, computePhasePrompts, nextPhaseTime } from '../engine/scheduler.ts';
import type { EvaluationResult, GroundFact, ScheduledPrompt } from '../engine/types.ts';
import type { PersistedConfig } from '../storage/idb.ts';
import {
  detectCausalConflicts,
  findAssignBlockStart,
  getTimeTravelContext,
  roleOwnsPromptOrDrug,
} from './timeline.ts';

export type AppTab = 'circle' | 'log' | 'dsl';
export type SetupStep = 'deck' | 'seats';
export type DmView = 'deck' | 'seats' | 'play';

export type AuditEntryKind =
  | 'undo'
  | 'rebase'
  | 'fork'
  | 'delete'
  | 'edit_completed'
  | 'seat_swap'
  | 'seat_reorder'
  | 'seat_layout'
  | 'room_rotate'
  | 'deck_change'
  | 'new_round';

export type AuditEntry = {
  readonly id: string;
  readonly ts: number;
  readonly kind: AuditEntryKind;
  readonly summary: string;
  readonly before?: unknown;
  readonly after?: unknown;
};

export type DeckCheckState = {
  readonly active: boolean;
  readonly checkedCounts: Readonly<Record<string, number>>;
};

export type PendingRoleReassign = {
  readonly step: 'confirm' | 'pick_new_holder';
  readonly seatId: string;
  readonly prevAssignFactId: string | null;
  readonly prevRoles: readonly string[];
  readonly currentPromptKey: string;
  readonly currentAssignRoles: readonly string[];
  readonly preservedTargets: readonly string[];
  readonly allowedNewHolderIds: readonly string[];
};

export type SeatGroup = {
  readonly id: string;
  readonly seatIds: readonly string[];
  readonly x: number;
  readonly y: number;
  readonly rotation: number;
};

export type RoomLayout = {
  readonly groups: readonly SeatGroup[];
  readonly customPositioned?: boolean;
  readonly roomRotation?: number;
};

export type DeckSlot = {
  readonly id: string;
  readonly roles: readonly string[];
  readonly count: number;
};

export type StoreState = {
  readonly log: readonly GroundFact[];
  readonly auditLog: readonly AuditEntry[];
  readonly customHouseRules: string;
  readonly setupDeck: readonly DeckSlot[];
  readonly deckCheck: DeckCheckState;
  readonly wakeOrder: readonly string[];
  readonly callDeadRoles: boolean;
  readonly wakeOverlayEnabled: boolean;
  readonly sinkInactiveRoles: boolean;
  readonly seerMode: SeerMode;
  readonly setupStep: SetupStep;
  readonly activeView: DmView;
  readonly roomLayout: RoomLayout;
  readonly layoutUndoStack: readonly RoomLayout[];
  readonly selectedGroupId: string | null;
  readonly ir: CompiledProgram;
  readonly cache: EvaluationCache;
  readonly evaluation: EvaluationResult;
  readonly scheduledPrompts: readonly ScheduledPrompt[];
  readonly activePromptKey: string | null;
  readonly selectedTargetIds: readonly string[];
  readonly selectedLynchIds: readonly string[];
  readonly inspectedPlayerId: string | null;
  readonly inspectMode: boolean;
  readonly infoRoleId: string | null;
  readonly timeTravelFactId: string | null;
  readonly pendingRoleReassign: PendingRoleReassign | null;
  readonly undoPreApplyPromptKey: string | null;
  readonly selectedSetupPlayerId: string | null;
  readonly activeTab: AppTab;
  readonly lastNotice: string | null;
};

const EMPTY_DECK_CHECK: DeckCheckState = { active: false, checkedCounts: {} };

function nowTs(): number {
  return Date.now();
}

function normalizeDeg(degrees: number): number {
  return ((Math.round(degrees) % 360) + 360) % 360;
}

export function rotatePointAroundCenter(
  x: number,
  y: number,
  degrees: number,
  cx = 270,
  cy = 270,
): { readonly x: number; readonly y: number } {
  const norm = normalizeDeg(degrees);
  if (norm === 0) return { x, y };
  const rad = (norm * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = x - cx;
  const dy = y - cy;
  return {
    x: Math.round(cx + dx * cos - dy * sin),
    y: Math.round(cy + dx * sin + dy * cos),
  };
}

function makeAuditEntry(
  kind: AuditEntryKind,
  summary: string,
  before?: unknown,
  after?: unknown,
): AuditEntry {
  const ts = nowTs();
  return {
    id: `aud_${ts.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    ts,
    kind,
    summary,
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
  };
}

function appendAudit(
  auditLog: readonly AuditEntry[],
  kind: AuditEntryKind,
  summary: string,
  before?: unknown,
  after?: unknown,
): readonly AuditEntry[] {
  return [...auditLog, makeAuditEntry(kind, summary, before, after)];
}

function appendCoalescedRoomRotateAudit(
  auditLog: readonly AuditEntry[],
  prevDeg: number,
  nextDeg: number,
): readonly AuditEntry[] {
  const ts = nowTs();
  const last = auditLog[auditLog.length - 1];
  if (last && last.kind === 'room_rotate' && ts - last.ts <= 1500) {
    const startDeg =
      last.before && typeof (last.before as { readonly deg?: number }).deg === 'number'
        ? (last.before as { readonly deg: number }).deg
        : prevDeg;
    const updated: AuditEntry = {
      ...last,
      ts,
      summary: `Raum gedreht: ${startDeg}° → ${nextDeg}°`,
      before: { deg: startDeg },
      after: { deg: nextDeg },
    };
    return [...auditLog.slice(0, -1), updated];
  }
  return appendAudit(
    auditLog,
    'room_rotate',
    `Raum gedreht: ${prevDeg}° → ${nextDeg}°`,
    { deg: prevDeg },
    { deg: nextDeg },
  );
}

export function computeGameDurationMs(log: readonly GroundFact[]): number | null {
  const timestamped = log.filter((f): f is GroundFact & { readonly ts: number } => typeof f.ts === 'number');
  if (timestamped.length < 2) return null;
  const firstPhase = timestamped.find((f) => f.kind === 'PhaseReached');
  const startTs = firstPhase ? firstPhase.ts : timestamped[0]!.ts;
  const endTs = timestamped[timestamped.length - 1]!.ts;
  return Math.max(0, endTs - startTs);
}

export function computeCircleSeatPos(
  index: number,
  count: number,
): { readonly x: number; readonly y: number } {
  const cx = 270;
  const cy = 270;
  const r = 200;
  const angle = -Math.PI / 2 + (2 * Math.PI * index) / Math.max(count, 1);
  return {
    x: Math.round(cx + r * Math.cos(angle)),
    y: Math.round(cy + r * Math.sin(angle)),
  };
}

export function getSeatNodeRadius(playerCount: number): number {
  return playerCount <= 8 ? 35 : playerCount <= 12 ? 30 : 26;
}

export function getSeatStep(nodeR: number): number {
  return nodeR * 2 + 8;
}

export function getGroupBoxDimensions(
  seatCount: number,
  nodeR: number,
): { readonly width: number; readonly height: number } {
  const step = getSeatStep(nodeR);
  return {
    width: (Math.max(seatCount, 1) - 1) * step + nodeR * 2 + 24,
    height: nodeR * 2 + 26,
  };
}

export function computeGroupSeatWorldPositions(
  groups: readonly SeatGroup[],
  playerCount: number,
  roomRotationDeg = 0,
): Readonly<
  Record<
    string,
    {
      readonly x: number;
      readonly y: number;
      readonly groupId: string;
      readonly indexInGroup: number;
    }
  >
> {
  const nodeR = getSeatNodeRadius(playerCount);
  const step = getSeatStep(nodeR);
  const normRoomRot = normalizeDeg(roomRotationDeg);
  const result: Record<
    string,
    {
      readonly x: number;
      readonly y: number;
      readonly groupId: string;
      readonly indexInGroup: number;
    }
  > = {};

  for (const g of groups) {
    const n = g.seatIds.length;
    const rad = (g.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    g.seatIds.forEach((seatId, idx) => {
      const localX = (idx - (n - 1) / 2) * step;
      const baseX = Math.round(g.x + localX * cos);
      const baseY = Math.round(g.y + localX * sin);
      const finalPt =
        normRoomRot === 0
          ? { x: baseX, y: baseY }
          : rotatePointAroundCenter(baseX, baseY, normRoomRot);
      result[seatId] = {
        x: finalPt.x,
        y: finalPt.y,
        groupId: g.id,
        indexInGroup: idx,
      };
    });
  }
  return result;
}

function makeGroupId(): string {
  return `grp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function syncRoomLayout(
  layout: RoomLayout,
  players: readonly { readonly playerId: string }[],
): RoomLayout {
  const validIds = new Set(players.map((p) => p.playerId));
  const seen = new Set<string>();
  const cleanedGroups: SeatGroup[] = [];

  for (const g of layout.groups) {
    const nextIds: string[] = [];
    for (const id of g.seatIds) {
      if (validIds.has(id) && !seen.has(id)) {
        seen.add(id);
        nextIds.push(id);
      }
    }
    if (nextIds.length > 0) {
      cleanedGroups.push({
        ...g,
        seatIds: nextIds,
        rotation: nextIds.length === 1 ? 0 : g.rotation,
      });
    }
  }

  const roomRot = layout.roomRotation ? { roomRotation: normalizeDeg(layout.roomRotation) } : {};

  if (!layout.customPositioned && cleanedGroups.every((g) => g.seatIds.length === 1)) {
    return {
      groups: players.map((p, idx) => ({
        id: `grp_${p.playerId}`,
        seatIds: [p.playerId],
        ...computeCircleSeatPos(idx, players.length),
        rotation: 0,
      })),
      customPositioned: false,
      ...roomRot,
    };
  }

  const missing = players.filter((p) => !seen.has(p.playerId));
  if (missing.length === 0) {
    return {
      groups: cleanedGroups,
      customPositioned: layout.customPositioned,
      ...roomRot,
    };
  }

  const added: SeatGroup[] = missing.map((p) => {
    const idx = players.findIndex((pl) => pl.playerId === p.playerId);
    const pos = computeCircleSeatPos(idx, Math.max(players.length, 6));
    return {
      id: `grp_${p.playerId}`,
      seatIds: [p.playerId],
      x: pos.x,
      y: pos.y,
      rotation: 0,
    };
  });

  return {
    groups: [...cleanedGroups, ...added],
    customPositioned: layout.customPositioned,
    ...roomRot,
  };
}

export function getPlayerDisplayName(
  players: readonly { readonly playerId: string; readonly name: string }[],
  playerId: string,
): string {
  const idx = players.findIndex((p) => p.playerId === playerId);
  if (idx < 0) return playerId;
  const trimmed = players[idx]!.name.trim();
  return trimmed.length > 0 ? trimmed : `#${idx + 1}`;
}

function nextSeq(log: readonly GroundFact[]): number {
  let max = 0;
  for (const f of log) {
    if (f.seq > max) max = f.seq;
  }
  return max + 1;
}

function makeFactId(seq: number): string {
  return `f_${seq}_${Math.random().toString(36).slice(2, 6)}`;
}

function makeSlotId(roles: readonly string[]): string {
  return `slot_${roles.join('+')}_${Math.random().toString(36).slice(2, 6)}`;
}

function isNightActiveOrRevealRole(ir: CompiledProgram, roleId: string): boolean {
  const roleDef = ir.roles[roleId];
  if (!roleDef) return false;
  if (ir.wakeOrder.active.includes(roleId) || ir.wakeOrder.revealOnly.includes(roleId)) {
    return true;
  }
  return roleDef.prompts.some((p) => p.at.phase === 'night');
}

function canonicalOrderRank(ir: CompiledProgram, roleId: string): number {
  const activeIdx = ir.wakeOrder.active.indexOf(roleId);
  if (activeIdx >= 0) return activeIdx;
  const revIdx = ir.wakeOrder.revealOnly.indexOf(roleId);
  if (revIdx >= 0) return 1000 + revIdx;
  const roleDef = ir.roles[roleId];
  if (!roleDef) return 9999;
  const orders = roleDef.prompts
    .filter((p) => p.at.phase === 'night')
    .map((p) => p.at.order);
  return orders.length > 0 ? 500 + Math.min(...orders) : 2000;
}

function buildDefaultCatalogDeck(ir: CompiledProgram): DeckSlot[] {
  return Object.keys(ir.roles)
    .sort((a, b) => canonicalOrderRank(ir, a) - canonicalOrderRank(ir, b) || a.localeCompare(b))
    .map((roleId) => ({
      id: `slot_${roleId}`,
      roles: [roleId],
      count: 0,
    }));
}

function ensureAllBaseRolesInDeck(
  ir: CompiledProgram,
  deck: readonly DeckSlot[],
): DeckSlot[] {
  const existingBase = new Set(
    deck.filter((s) => s.roles.length === 1).map((s) => s.roles[0]!),
  );
  const missing = Object.keys(ir.roles)
    .filter((rId) => !existingBase.has(rId))
    .sort((a, b) => canonicalOrderRank(ir, a) - canonicalOrderRank(ir, b) || a.localeCompare(b))
    .map((roleId) => ({
      id: `slot_${roleId}`,
      roles: [roleId],
      count: 0,
    }));
  return [...deck, ...missing];
}

function slotOrderRank(ir: CompiledProgram, slot: DeckSlot): number {
  return Math.min(...slot.roles.map((r) => canonicalOrderRank(ir, r)));
}

function deriveWakeOrderFromDeck(
  ir: CompiledProgram,
  deck: readonly DeckSlot[],
): readonly string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const slot of deck) {
    if (slot.count <= 0) continue;
    for (const rId of slot.roles) {
      if (isNightActiveOrRevealRole(ir, rId) && !seen.has(rId)) {
        seen.add(rId);
        order.push(rId);
      }
    }
  }
  return order;
}

export function getActivePrompt(state: StoreState): ScheduledPrompt | null {
  if (state.evaluation.reactivePrompts.length > 0) {
    return state.evaluation.reactivePrompts[0]!;
  }
  if (state.scheduledPrompts.length === 0) return null;
  if (state.activePromptKey) {
    const match = state.scheduledPrompts.find(
      (p) => `${p.promptId}:${p.actorId}` === state.activePromptKey,
    );
    if (match) return match;
  }
  const firstOpen = state.scheduledPrompts.find((p) => !p.completed);
  return firstOpen ?? state.scheduledPrompts[0]!;
}

export function recomputeStore(state: StoreState): StoreState {
  const evaluation = evaluateWithCache(state.log, state.ir, state.cache);
  const gameOutcome = detectGameOutcome(state.ir, evaluation);
  const scheduledPrompts = gameOutcome
    ? []
    : computePhasePrompts(state.log, state.ir, evaluation, {
        callDeadRoles: state.callDeadRoles,
        wakeOrder: state.wakeOrder,
        setupDeck: state.setupDeck,
      });

  const roomLayout = syncRoomLayout(state.roomLayout, evaluation.players);
  const selectedGroupExists =
    state.selectedGroupId !== null &&
    roomLayout.groups.some((g) => g.id === state.selectedGroupId && g.seatIds.length >= 2);

  let activePromptKey: string | null = gameOutcome ? null : state.activePromptKey;
  if (!gameOutcome) {
    const stillExists = scheduledPrompts.some(
      (p) => `${p.promptId}:${p.actorId}` === activePromptKey,
    );
    if (!stillExists) {
      const firstOpen = scheduledPrompts.find((p) => !p.completed) ?? scheduledPrompts[0];
      activePromptKey = firstOpen ? `${firstOpen.promptId}:${firstOpen.actorId}` : null;
    }
  }

  return {
    ...state,
    evaluation,
    roomLayout,
    selectedGroupId: selectedGroupExists ? state.selectedGroupId : null,
    scheduledPrompts,
    activePromptKey,
  };
}

function migratePersistedRoomLayout(raw: unknown): RoomLayout {
  if (raw && typeof raw === 'object' && 'groups' in raw && Array.isArray((raw as RoomLayout).groups)) {
    const r = raw as RoomLayout;
    return {
      groups: r.groups,
      customPositioned: Boolean(r.customPositioned),
      ...(typeof r.roomRotation === 'number' && Number.isFinite(r.roomRotation)
        ? { roomRotation: normalizeDeg(r.roomRotation) }
        : {}),
    };
  }
  return { groups: [], customPositioned: false };
}

export function normalizeLegacyLog(log: readonly GroundFact[]): readonly GroundFact[] {
  const out: GroundFact[] = [];
  for (const fact of log) {
    if ('at' in fact) {
      const stageStr = fact.at.stage as string;
      if (fact.kind === 'PhaseReached' && stageStr === 'Junkie') {
        continue;
      }
      if (stageStr === 'Junkie') {
        out.push({ ...fact, at: { day: fact.at.day, stage: 'Night' } });
        continue;
      }
      if (stageStr === 'PostVote') {
        out.push({ ...fact, at: { day: fact.at.day, stage: 'Nightfall' } });
        continue;
      }
    }
    out.push(fact);
  }
  return out;
}

export function createInitialStore(
  initialLog: readonly GroundFact[] = [],
  customHouseRules = '',
  configOrDeck?: readonly DeckSlot[] | PersistedConfig,
  initialAuditLog: readonly AuditEntry[] = [],
): StoreState {
  const normalizedLog = normalizeLegacyLog(initialLog);
  const config: PersistedConfig = Array.isArray(configOrDeck)
    ? { setupDeck: configOrDeck }
    : ((configOrDeck as PersistedConfig | undefined) ?? {});
  const seerMode: SeerMode = config.seerMode ?? 'drugged_reveal';
  const ir = loadBuiltinProgram(customHouseRules, seerMode);
  const cache = createEvaluationCache();

  const rawDeck = config.setupDeck ?? [];
  const validDeck = rawDeck.filter(
    (slot) => slot.roles.length > 0 && slot.roles.every((r) => Boolean(ir.roles[r])),
  );
  const fullDeck = ensureAllBaseRolesInDeck(
    ir,
    validDeck.length > 0 ? validDeck : buildDefaultCatalogDeck(ir),
  );
  const wakeOrder = deriveWakeOrderFromDeck(ir, fullDeck);
  const evaluation = evaluateWithCache(normalizedLog, ir, cache);
  const hasStarted = evaluation.currentPhase.day > 0;
  const restoredView: DmView =
    config.activeView ?? (hasStarted ? 'play' : (config.setupStep ?? 'seats'));
  const restoredRoomLayout = syncRoomLayout(
    migratePersistedRoomLayout(config.roomLayout),
    evaluation.players,
  );

  const base: StoreState = {
    log: normalizedLog,
    auditLog: [...initialAuditLog],
    customHouseRules,
    setupDeck: fullDeck,
    deckCheck: EMPTY_DECK_CHECK,
    wakeOrder,
    callDeadRoles: config.callDeadRoles ?? true,
    wakeOverlayEnabled: config.wakeOverlayEnabled ?? false,
    sinkInactiveRoles: config.sinkInactiveRoles ?? false,
    seerMode,
    setupStep: restoredView === 'deck' ? 'deck' : 'seats',
    activeView: restoredView,
    roomLayout: restoredRoomLayout,
    layoutUndoStack: [],
    selectedGroupId: null,
    ir,
    cache,
    evaluation,
    scheduledPrompts: [],
    activePromptKey: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    inspectedPlayerId: null,
    inspectMode: false,
    infoRoleId: null,
    timeTravelFactId: null,
    pendingRoleReassign: null,
    undoPreApplyPromptKey: null,
    selectedSetupPlayerId: null,
    activeTab: 'circle',
    lastNotice: null,
  };
  return recomputeStore(base);
}

export function setDmView(state: StoreState, view: DmView): StoreState {
  if (view === 'play' && state.evaluation.currentPhase.day === 0) {
    return startGame(state);
  }
  return {
    ...state,
    activeView: view,
    setupStep: view === 'deck' ? 'deck' : view === 'seats' ? 'seats' : state.setupStep,
    selectedGroupId: view === 'seats' ? state.selectedGroupId : null,
    inspectedPlayerId: view === 'play' ? state.inspectedPlayerId : null,
    inspectMode: view === 'play' ? state.inspectMode : false,
    timeTravelFactId: view === 'play' ? state.timeTravelFactId : null,
    pendingRoleReassign: null,
    undoPreApplyPromptKey: view === 'play' ? state.undoPreApplyPromptKey : null,
    infoRoleId: null,
  };
}

export function toggleInspectMode(state: StoreState): StoreState {
  const next = !state.inspectMode;
  return {
    ...state,
    inspectMode: next,
    lastNotice: next
      ? 'Prüf-Modus: Tippen auf einen Platz öffnet Details & Rollen.'
      : 'Auswahl-Modus aktiv.',
  };
}

export function setInfoRoleId(state: StoreState, roleId: string | null): StoreState {
  return {
    ...state,
    infoRoleId: state.infoRoleId === roleId ? null : roleId,
  };
}

export function setSeerMode(state: StoreState, seerMode: SeerMode): StoreState {
  if (state.seerMode === seerMode) return state;
  const ir = loadBuiltinProgram(state.customHouseRules, seerMode);
  const modeLabel =
    seerMode === 'aura'
      ? 'Seher-Modus: Nur Aura'
      : seerMode === 'reveal'
        ? 'Seher-Modus: Immer Rollen-Reveal'
        : 'Seher-Modus: Drogen = Rollen-Reveal';
  return recomputeStore({
    ...state,
    seerMode,
    ir,
    lastNotice: modeLabel,
  });
}

export function clearTargetSelection(state: StoreState): StoreState {
  return {
    ...state,
    selectedTargetIds: [],
    undoPreApplyPromptKey: null,
  };
}

export function setSetupStep(state: StoreState, step: SetupStep): StoreState {
  return setDmView(state, step);
}

export function addRoleFromCatalog(state: StoreState, roleId: string): StoreState {
  const existing = state.setupDeck.find(
    (slot) => slot.roles.length === 1 && slot.roles[0] === roleId,
  );
  if (existing) {
    return incrementDeckSlot(state, existing.id);
  }
  const newSlot: DeckSlot = { id: `slot_${roleId}`, roles: [roleId], count: 1 };
  const newRank = canonicalOrderRank(state.ir, roleId);
  const insertIdx = state.setupDeck.findIndex((s) => slotOrderRank(state.ir, s) > newRank);
  const nextDeck =
    insertIdx < 0
      ? [...state.setupDeck, newSlot]
      : [...state.setupDeck.slice(0, insertIdx), newSlot, ...state.setupDeck.slice(insertIdx)];
  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);
  return recomputeStore({
    ...state,
    setupDeck: nextDeck,
    wakeOrder,
    lastNotice: `${roleId} zum Deck hinzugefügt.`,
  });
}

export function incrementDeckSlot(state: StoreState, slotId: string): StoreState {
  const nextDeck = state.setupDeck.map((s) =>
    s.id === slotId ? { ...s, count: s.count + 1 } : s,
  );
  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);
  return recomputeStore({
    ...state,
    setupDeck: nextDeck,
    wakeOrder,
    lastNotice: 'Kartenanzahl erhöht.',
  });
}

export function decrementDeckSlot(state: StoreState, slotId: string): StoreState {
  const nextDeck = state.setupDeck
    .map((s) => (s.id === slotId ? { ...s, count: Math.max(0, s.count - 1) } : s))
    .filter((s) => s.roles.length === 1 || s.count > 0);
  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);
  return recomputeStore({
    ...state,
    setupDeck: nextDeck,
    wakeOrder,
    lastNotice: 'Karte reduziert.',
  });
}

export function mergeDeckSlots(
  state: StoreState,
  sourceSlotId: string,
  targetSlotId: string,
): StoreState {
  if (sourceSlotId === targetSlotId) return state;
  const source = state.setupDeck.find((s) => s.id === sourceSlotId);
  const target = state.setupDeck.find((s) => s.id === targetSlotId);
  if (!source || !target) return state;

  const extra = source.roles.filter((r) => !target.roles.includes(r));
  if (extra.length === 0) return state;
  const mergedRoles = [...target.roles, ...extra];

  let nextDeck: DeckSlot[];
  if (target.roles.length === 1) {
    const comboSlot: DeckSlot = {
      id: makeSlotId(mergedRoles),
      roles: mergedRoles,
      count: Math.max(1, target.count),
    };
    const targetIdx = state.setupDeck.findIndex((s) => s.id === targetSlotId);
    const updated = state.setupDeck.map((s) => {
      if (s.id === targetSlotId) return { ...s, count: 0 };
      if (s.id === sourceSlotId && s.count > 0) return { ...s, count: s.count - 1 };
      return s;
    });
    nextDeck = [
      ...updated.slice(0, targetIdx),
      comboSlot,
      ...updated.slice(targetIdx),
    ].filter((s) => s.roles.length === 1 || s.count > 0);
  } else {
    nextDeck = state.setupDeck
      .map((s) => {
        if (s.id === targetSlotId) {
          return { ...s, roles: mergedRoles, count: Math.max(1, s.count) };
        }
        if (s.id === sourceSlotId && s.count > 0) {
          return { ...s, count: s.count - 1 };
        }
        return s;
      })
      .filter((s) => s.roles.length === 1 || s.count > 0);
  }

  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);
  return recomputeStore({
    ...state,
    setupDeck: nextDeck,
    wakeOrder,
    lastNotice: `Kombi-Rolle: ${mergedRoles.join(' + ')}`,
  });
}

export function mergeCatalogRoleIntoSlot(
  state: StoreState,
  roleId: string,
  slotId: string,
): StoreState {
  const source = state.setupDeck.find((s) => s.roles.length === 1 && s.roles[0] === roleId);
  if (source) {
    return mergeDeckSlots(state, source.id, slotId);
  }
  const nextDeck = state.setupDeck.map((slot) => {
    if (slot.id !== slotId || slot.roles.includes(roleId)) return slot;
    return { ...slot, roles: [...slot.roles, roleId], count: Math.max(1, slot.count) };
  });
  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);
  return recomputeStore({
    ...state,
    setupDeck: nextDeck,
    wakeOrder,
    lastNotice: `${roleId} mit Kombi-Karte zusammengeführt.`,
  });
}

export function reorderDeckSlot(
  state: StoreState,
  fromSlotId: string,
  toSlotId: string,
  position: 'before' | 'after' = 'before',
): StoreState {
  if (fromSlotId === toSlotId) return state;
  const fromIdx = state.setupDeck.findIndex((s) => s.id === fromSlotId);
  if (fromIdx < 0) return state;

  const nextDeck = [...state.setupDeck];
  const [moved] = nextDeck.splice(fromIdx, 1);
  const toIdx = nextDeck.findIndex((s) => s.id === toSlotId);
  if (toIdx < 0) return state;

  const insertAt = position === 'after' ? toIdx + 1 : toIdx;
  nextDeck.splice(insertAt, 0, moved!);

  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);
  return recomputeStore({
    ...state,
    setupDeck: nextDeck,
    wakeOrder,
    lastNotice: 'Reihenfolge im Deck verschoben.',
  });
}

export function moveDeckSlot(
  state: StoreState,
  slotId: string,
  delta: -1 | 1,
): StoreState {
  const idx = state.setupDeck.findIndex((s) => s.id === slotId);
  const targetIdx = idx + delta;
  if (idx < 0 || targetIdx < 0 || targetIdx >= state.setupDeck.length) return state;
  return reorderDeckSlot(state, slotId, state.setupDeck[targetIdx]!.id);
}

export function moveWakeOrderRole(
  state: StoreState,
  roleId: string,
  delta: -1 | 1,
): StoreState {
  const slot = state.setupDeck.find((s) => s.roles.includes(roleId));
  if (!slot) return state;
  return moveDeckSlot(state, slot.id, delta);
}

export function toggleCallDeadRoles(state: StoreState): StoreState {
  return recomputeStore({
    ...state,
    callDeadRoles: !state.callDeadRoles,
    lastNotice: !state.callDeadRoles
      ? 'Tote Rollen werden weiter zum Schein aufgerufen.'
      : 'Tote Rollen werden nachts übersprungen.',
  });
}

export function toggleWakeOverlay(state: StoreState): StoreState {
  const next = !state.wakeOverlayEnabled;
  return {
    ...state,
    wakeOverlayEnabled: next,
    lastNotice: next
      ? 'Aufwach-Overlay aktiviert (zeigt jede wachende Rolle groß).'
      : 'Aufwach-Overlay deaktiviert.',
  };
}

export function enterDeckCheckMode(state: StoreState): StoreState {
  if (state.evaluation.currentPhase.day > 0) return state;
  return {
    ...state,
    deckCheck: { active: true, checkedCounts: {} },
    lastNotice: 'Karten-Check aktiv — jede Handkarte einmal antippen.',
  };
}

export function cancelDeckCheckMode(state: StoreState): StoreState {
  if (!state.deckCheck.active) return state;
  return {
    ...state,
    deckCheck: EMPTY_DECK_CHECK,
    lastNotice: 'Karten-Check abgebrochen.',
  };
}

export function adjustDeckCheckCount(
  state: StoreState,
  slotId: string,
  delta: 1 | -1,
): StoreState {
  if (!state.deckCheck.active) return state;
  const cur = state.deckCheck.checkedCounts[slotId] ?? 0;
  const nextVal = Math.max(0, cur + delta);
  if (nextVal === cur) return state;
  return {
    ...state,
    deckCheck: {
      active: true,
      checkedCounts: {
        ...state.deckCheck.checkedCounts,
        [slotId]: nextVal,
      },
    },
  };
}

export function applyDeckCheckCounts(state: StoreState): StoreState {
  if (!state.deckCheck.active) return state;
  const prevTotal = state.setupDeck.reduce((sum, s) => sum + s.count, 0);
  const nextDeck = state.setupDeck
    .map((s) => ({ ...s, count: Math.max(0, state.deckCheck.checkedCounts[s.id] ?? 0) }))
    .filter((s) => s.roles.length === 1 || s.count > 0);
  const nextTotal = nextDeck.reduce((sum, s) => sum + s.count, 0);
  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);
  return recomputeStore({
    ...state,
    setupDeck: nextDeck,
    wakeOrder,
    deckCheck: EMPTY_DECK_CHECK,
    auditLog: appendAudit(
      state.auditLog,
      'deck_change',
      `Karten-Check übernommen (${prevTotal} → ${nextTotal} Karten)`,
      { count: prevTotal },
      { count: nextTotal },
    ),
    lastNotice: 'Karten-Check übernommen.',
  });
}

export function startGameFromDeck(state: StoreState): StoreState {
  if (state.evaluation.currentPhase.day > 0) {
    return setDmView(state, 'play');
  }
  if (state.deckCheck.active) {
    const totalChecked = Object.values(state.deckCheck.checkedCounts).reduce((a, b) => a + b, 0);
    if (totalChecked === 0) return state;
    const applied = applyDeckCheckCounts(state);
    return startGame(applied);
  }
  return startGame(state);
}

export function toggleSinkInactive(state: StoreState): StoreState {
  return {
    ...state,
    sinkInactiveRoles: !state.sinkInactiveRoles,
    lastNotice: !state.sinkInactiveRoles
      ? 'Nicht gewählte Rollen (0×) werden nach unten sortiert.'
      : 'Alle Rollen werden in ihrer festen Reihenfolge angezeigt.',
  };
}

export function clearDeck(state: StoreState): StoreState {
  const prevTotal = state.setupDeck.reduce((sum, s) => sum + s.count, 0);
  const cleared = buildDefaultCatalogDeck(state.ir);
  return recomputeStore({
    ...state,
    setupDeck: cleared,
    deckCheck: EMPTY_DECK_CHECK,
    wakeOrder: [],
    auditLog:
      prevTotal > 0
        ? appendAudit(state.auditLog, 'deck_change', `Deck geleert (${prevTotal} → 0 Karten)`, {
            count: prevTotal,
          })
        : state.auditLog,
    lastNotice: 'Kartendeck geleert (alle Rollen auf 0×).',
  });
}

export function loadFreiburgDeckPreset(state: StoreState): StoreState {
  const prevTotal = state.setupDeck.reduce((sum, s) => sum + s.count, 0);
  const preset: DeckSlot[] = [
    { id: 'slot_Drogendealer', roles: ['Drogendealer'], count: 1 },
    { id: 'slot_gerber_amor', roles: ['Gerber', 'Amor'], count: 1 },
    { id: 'slot_Guard', roles: ['Guard'], count: 1 },
    { id: 'slot_Dorfmatratze', roles: ['Dorfmatratze'], count: 1 },
    { id: 'slot_Zuhälter', roles: ['Zuhälter'], count: 1 },
    { id: 'slot_Vampir', roles: ['Vampir'], count: 2 },
    { id: 'slot_Werwolf', roles: ['Werwolf'], count: 2 },
    { id: 'slot_WeißerWolf', roles: ['WeißerWolf'], count: 1 },
    { id: 'slot_Hexe', roles: ['Hexe'], count: 1 },
    { id: 'slot_Seher', roles: ['Seher'], count: 1 },
    { id: 'slot_Inquisitor', roles: ['Inquisitor'], count: 1 },
  ];
  const fullDeck = ensureAllBaseRolesInDeck(state.ir, preset);
  const wakeOrder = deriveWakeOrderFromDeck(state.ir, fullDeck);
  const nextTotal = fullDeck.reduce((sum, s) => sum + s.count, 0);
  return recomputeStore({
    ...state,
    setupDeck: fullDeck,
    deckCheck: EMPTY_DECK_CHECK,
    wakeOrder,
    auditLog: appendAudit(
      state.auditLog,
      'deck_change',
      `Freiburg-Deck geladen (${prevTotal} → ${nextTotal} Karten)`,
      { count: prevTotal },
      { count: nextTotal },
    ),
    lastNotice: 'Freiburg-Kartendeck geladen (inkl. Gerber+Amor Kombi).',
  });
}

export function getPassiveFillSlot(state: StoreState): DeckSlot | null {
  const singlePassive = state.setupDeck.filter(
    (s) => s.roles.length === 1 && !isNightActiveOrRevealRole(state.ir, s.roles[0]!),
  );
  if (singlePassive.length === 0) return null;
  return (
    singlePassive.find((s) => s.roles[0] === 'Dorfbewohner') ?? singlePassive[0]!
  );
}

export function fillRemainingSeatsWithPassiveRole(state: StoreState): StoreState {
  if (state.evaluation.currentPhase.day > 0) return state;
  const totalDeckCards = state.setupDeck.reduce((sum, s) => sum + s.count, 0);
  const missing = state.evaluation.players.length - totalDeckCards;
  if (missing <= 0) return state;

  const slot = getPassiveFillSlot(state);
  if (!slot) return state;

  const nextDeck = state.setupDeck.map((s) =>
    s.id === slot.id ? { ...s, count: s.count + missing } : s,
  );
  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);
  return recomputeStore({
    ...state,
    setupDeck: nextDeck,
    wakeOrder,
    lastNotice: `+${missing}× ${slot.roles[0]} hinzugefügt.`,
  });
}

export function addPlayer(state: StoreState, rawName: string): StoreState {
  const name = rawName.trim();
  if (!name) return state;

  let playerId = name;
  let suffix = 2;
  while (state.evaluation.players.some((p) => p.playerId === playerId)) {
    playerId = `${name}_${suffix}`;
    suffix += 1;
  }

  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'PlayerAdded',
    playerId,
    name,
    seatIndex: state.evaluation.players.length,
  };

  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    selectedSetupPlayerId: playerId,
    lastNotice: `Spieler "${name}" hinzugefügt.`,
  });
}

export function canRemoveSeatInGame(state: StoreState, playerId: string): boolean {
  if (state.evaluation.currentPhase.day === 0) return true;
  const player = state.evaluation.players.find((p) => p.playerId === playerId);
  if (!player || player.roles.length > 0) return false;
  return !state.log.some((f) => {
    if (f.kind === 'RoleAssigned' || f.kind === 'RoleRemoved') return f.playerId === playerId;
    if (f.kind === 'ActionLogged') {
      return f.actorId === playerId || f.targetIds.includes(playerId);
    }
    if (f.kind === 'Lynched' || f.kind === 'DMOverride') return f.targetId === playerId;
    return false;
  });
}

export function removePlayer(state: StoreState, playerId: string): StoreState {
  if (!canRemoveSeatInGame(state, playerId)) return state;
  const label = getPlayerDisplayName(state.evaluation.players, playerId);
  const filtered: GroundFact[] = [];
  for (const f of state.log) {
    if ((f.kind === 'PlayerAdded' || f.kind === 'PlayerRenamed') && f.playerId === playerId) {
      continue;
    }
    if ((f.kind === 'RoleAssigned' || f.kind === 'RoleRemoved') && f.playerId === playerId) {
      continue;
    }
    if (f.kind === 'SeatsReordered') {
      filtered.push({ ...f, order: f.order.filter((id) => id !== playerId) });
      continue;
    }
    filtered.push(f);
  }
  return recomputeStore({
    ...state,
    log: filtered,
    auditLog: appendAudit(state.auditLog, 'seat_layout', `Platz entfernt: ${label}`, { playerId }),
    selectedSetupPlayerId:
      state.selectedSetupPlayerId === playerId ? null : state.selectedSetupPlayerId,
    inspectedPlayerId: state.inspectedPlayerId === playerId ? null : state.inspectedPlayerId,
    lastNotice: 'Platz entfernt.',
  });
}

export function addSeat(state: StoreState): StoreState {
  let idx = 1;
  while (state.evaluation.players.some((p) => p.playerId === `seat_${idx}`)) {
    idx += 1;
  }
  const playerId = `seat_${idx}`;
  const seatCountBefore = state.evaluation.players.length;
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'PlayerAdded',
    playerId,
    name: '',
    seatIndex: seatCountBefore,
  };

  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    selectedSetupPlayerId: playerId,
    lastNotice: `Platz #${seatCountBefore + 1} hinzugefügt.`,
  });
}

export function removeLastSeat(state: StoreState): StoreState {
  if (state.evaluation.currentPhase.day > 0) return state;
  const players = state.evaluation.players;
  if (players.length === 0) return state;
  const last = players[players.length - 1]!;
  return {
    ...removePlayer(state, last.playerId),
    lastNotice: `Platz #${players.length} entfernt.`,
  };
}

export function matchSeatsToDeckCount(state: StoreState): StoreState {
  if (state.evaluation.currentPhase.day > 0) return state;
  const target = state.setupDeck.reduce((sum, s) => sum + s.count, 0);
  if (target <= 0) return state;
  let cur = state;
  while (cur.evaluation.players.length < target) {
    cur = addSeat(cur);
  }
  while (cur.evaluation.players.length > target) {
    cur = removeLastSeat(cur);
  }
  return {
    ...cur,
    lastNotice: `${target} Plätze an Deckgröße angepasst.`,
  };
}

export function renamePlayer(state: StoreState, playerId: string, rawName: string): StoreState {
  const player = state.evaluation.players.find((p) => p.playerId === playerId);
  if (!player) return state;
  const name = rawName.trim();
  if (player.name === name) return state;

  const last = state.log[state.log.length - 1];
  let nextLog: GroundFact[];
  if (last && last.kind === 'PlayerRenamed' && last.playerId === playerId) {
    nextLog = [...state.log.slice(0, -1), { ...last, ts: nowTs(), name }];
  } else {
    const seq = nextSeq(state.log);
    nextLog = [
      ...state.log,
      {
        id: makeFactId(seq),
        seq,
        ts: nowTs(),
        kind: 'PlayerRenamed',
        playerId,
        name,
      },
    ];
  }

  const nextState = recomputeStore({
    ...state,
    log: nextLog,
  });
  const display = getPlayerDisplayName(nextState.evaluation.players, playerId);
  return {
    ...nextState,
    lastNotice: name ? `Platz umbenannt in "${display}".` : `Name von ${display} entfernt.`,
  };
}

function clampCoord(val: number, min: number, max: number): number {
  return Math.round(Math.max(min, Math.min(max, val)));
}

function pushLayoutHistory(state: StoreState): readonly RoomLayout[] {
  return [...state.layoutUndoStack, state.roomLayout].slice(-25);
}

export function undoLayoutChange(state: StoreState): StoreState {
  if (state.layoutUndoStack.length === 0) return state;
  const prev = state.layoutUndoStack[state.layoutUndoStack.length - 1]!;
  const synced = syncRoomLayout(prev, state.evaluation.players);
  return {
    ...state,
    roomLayout: synced,
    layoutUndoStack: state.layoutUndoStack.slice(0, -1),
    auditLog: appendAudit(state.auditLog, 'seat_layout', 'Sitzplan-Änderung rückgängig gemacht'),
    selectedGroupId: null,
    lastNotice: 'Sitzplan-Änderung rückgängig gemacht.',
  };
}

export function joinSeatGroup(
  state: StoreState,
  playerId: string,
  targetGroupId: string,
  insertIndex?: number,
): StoreState {
  const players = state.evaluation.players;
  if (!players.some((p) => p.playerId === playerId)) return state;
  const targetExists = state.roomLayout.groups.some((g) => g.id === targetGroupId);
  if (!targetExists) return state;

  const worldBefore = computeGroupSeatWorldPositions(state.roomLayout.groups, players.length);
  const nextGroups: SeatGroup[] = [];

  for (const g of state.roomLayout.groups) {
    const remaining = g.seatIds.filter((id) => id !== playerId);
    if (g.id === targetGroupId) {
      const idx =
        insertIndex === undefined
          ? remaining.length
          : Math.max(0, Math.min(remaining.length, insertIndex));
      const inserted = [...remaining.slice(0, idx), playerId, ...remaining.slice(idx)];
      nextGroups.push({
        ...g,
        seatIds: inserted,
        rotation: inserted.length === 1 ? 0 : g.rotation,
      });
    } else if (remaining.length > 0) {
      if (remaining.length === 1 && g.seatIds.length >= 2) {
        const loneId = remaining[0]!;
        const w = worldBefore[loneId];
        nextGroups.push({
          ...g,
          seatIds: remaining,
          x: w ? clampCoord(w.x, 44, 496) : g.x,
          y: w ? clampCoord(w.y, 44, 496) : g.y,
          rotation: 0,
        });
      } else {
        nextGroups.push({ ...g, seatIds: remaining });
      }
    }
  }

  const targetAfter = nextGroups.find((g) => g.id === targetGroupId)!;
  const pLabel = getPlayerDisplayName(players, playerId);
  return {
    ...state,
    layoutUndoStack: pushLayoutHistory(state),
    roomLayout: {
      ...state.roomLayout,
      groups: nextGroups,
      customPositioned: true,
    },
    auditLog: appendAudit(
      state.auditLog,
      'seat_layout',
      `${pLabel} auf Sofa (${targetAfter.seatIds.length} Plätze) gesetzt`,
      { groups: state.roomLayout.groups },
      { groups: nextGroups },
    ),
    selectedGroupId: targetAfter.seatIds.length >= 2 ? targetGroupId : null,
    selectedSetupPlayerId: playerId,
    lastNotice: `${pLabel} auf Sofa (${targetAfter.seatIds.length} Plätze) gesetzt.`,
  };
}

export function moveSeatToFreeSpace(
  state: StoreState,
  playerId: string,
  x: number,
  y: number,
): StoreState {
  const players = state.evaluation.players;
  if (!players.some((p) => p.playerId === playerId)) return state;
  const cx = clampCoord(x, 44, 496);
  const cy = clampCoord(y, 44, 496);
  const worldBefore = computeGroupSeatWorldPositions(state.roomLayout.groups, players.length);
  const sourceGroup = state.roomLayout.groups.find((g) => g.seatIds.includes(playerId));

  if (sourceGroup && sourceGroup.seatIds.length === 1) {
    const pLabel = getPlayerDisplayName(players, playerId);
    const nextGroups = state.roomLayout.groups.map((g) =>
      g.id === sourceGroup.id ? { ...g, x: cx, y: cy, rotation: 0 } : g,
    );
    return {
      ...state,
      layoutUndoStack: pushLayoutHistory(state),
      roomLayout: { ...state.roomLayout, groups: nextGroups, customPositioned: true },
      auditLog: appendAudit(
        state.auditLog,
        'seat_layout',
        `${pLabel} verschoben → (${cx}, ${cy})`,
        { playerId, x: sourceGroup.x, y: sourceGroup.y },
        { playerId, x: cx, y: cy },
      ),
      selectedGroupId: null,
      selectedSetupPlayerId: playerId,
    };
  }

  const nextGroups: SeatGroup[] = [];
  for (const g of state.roomLayout.groups) {
    const remaining = g.seatIds.filter((id) => id !== playerId);
    if (remaining.length > 0) {
      if (remaining.length === 1 && g.seatIds.length >= 2) {
        const loneId = remaining[0]!;
        const w = worldBefore[loneId];
        nextGroups.push({
          ...g,
          seatIds: remaining,
          x: w ? clampCoord(w.x, 44, 496) : g.x,
          y: w ? clampCoord(w.y, 44, 496) : g.y,
          rotation: 0,
        });
      } else {
        nextGroups.push({ ...g, seatIds: remaining });
      }
    }
  }

  nextGroups.push({
    id: makeGroupId(),
    seatIds: [playerId],
    x: cx,
    y: cy,
    rotation: 0,
  });

  const pLabel = getPlayerDisplayName(players, playerId);
  const selStillMulti =
    state.selectedGroupId !== null &&
    nextGroups.some((g) => g.id === state.selectedGroupId && g.seatIds.length >= 2);

  return {
    ...state,
    layoutUndoStack: pushLayoutHistory(state),
    roomLayout: { ...state.roomLayout, groups: nextGroups, customPositioned: true },
    auditLog: appendAudit(
      state.auditLog,
      'seat_layout',
      `${pLabel} vom Sofa gelöst → (${cx}, ${cy})`,
      { playerId },
      { playerId, x: cx, y: cy },
    ),
    selectedGroupId: selStillMulti ? state.selectedGroupId : null,
    selectedSetupPlayerId: playerId,
    lastNotice: `${pLabel} vom Sofa gelöst (Stuhl).`,
  };
}

export function moveSeatGroup(
  state: StoreState,
  groupId: string,
  x: number,
  y: number,
): StoreState {
  const cx = clampCoord(x, 44, 496);
  const cy = clampCoord(y, 44, 496);
  const grp = state.roomLayout.groups.find((g) => g.id === groupId);
  const n = grp?.seatIds.length ?? 0;
  return {
    ...state,
    layoutUndoStack: pushLayoutHistory(state),
    roomLayout: {
      ...state.roomLayout,
      groups: state.roomLayout.groups.map((g) =>
        g.id === groupId ? { ...g, x: cx, y: cy } : g,
      ),
      customPositioned: true,
    },
    auditLog: appendAudit(
      state.auditLog,
      'seat_layout',
      `Sofa (${n} Plätze) verschoben → (${cx}, ${cy})`,
      grp ? { groupId, x: grp.x, y: grp.y } : { groupId },
      { groupId, x: cx, y: cy },
    ),
  };
}

export function setSeatGroupRotation(
  state: StoreState,
  groupId: string,
  degrees: number,
): StoreState {
  const norm = ((Math.round(degrees) % 360) + 360) % 360;
  const grp = state.roomLayout.groups.find((g) => g.id === groupId);
  const n = grp?.seatIds.length ?? 0;
  return {
    ...state,
    layoutUndoStack: pushLayoutHistory(state),
    roomLayout: {
      ...state.roomLayout,
      groups: state.roomLayout.groups.map((g) =>
        g.id === groupId ? { ...g, rotation: norm } : g,
      ),
      customPositioned: true,
    },
    auditLog: appendAudit(
      state.auditLog,
      'seat_layout',
      `Sofa (${n} Plätze) gedreht → ${norm}°`,
      grp ? { groupId, rotation: grp.rotation } : { groupId },
      { groupId, rotation: norm },
    ),
    selectedGroupId: groupId,
  };
}

export function rotateSeatGroup(
  state: StoreState,
  groupId: string,
  deltaDeg = 45,
): StoreState {
  const cur = state.roomLayout.groups.find((g) => g.id === groupId);
  if (!cur) return state;
  return setSeatGroupRotation(state, groupId, cur.rotation + deltaDeg);
}

export function ungroupSeatGroup(state: StoreState, groupId: string): StoreState {
  const target = state.roomLayout.groups.find((g) => g.id === groupId);
  if (!target || target.seatIds.length < 2) return state;

  const world = computeGroupSeatWorldPositions(
    state.roomLayout.groups,
    state.evaluation.players.length,
  );
  const splitGroups: SeatGroup[] = target.seatIds.map((seatId) => {
    const pos = world[seatId] ?? { x: target.x, y: target.y };
    return {
      id: `grp_${seatId}`,
      seatIds: [seatId],
      x: clampCoord(pos.x, 44, 496),
      y: clampCoord(pos.y, 44, 496),
      rotation: 0,
    };
  });

  const nextGroups = state.roomLayout.groups.flatMap((g) =>
    g.id === groupId ? splitGroups : [g],
  );

  return {
    ...state,
    layoutUndoStack: pushLayoutHistory(state),
    roomLayout: { ...state.roomLayout, groups: nextGroups, customPositioned: true },
    auditLog: appendAudit(
      state.auditLog,
      'seat_layout',
      `Sofa (${target.seatIds.length} Plätze) in Stühle aufgelöst`,
      { seatIds: target.seatIds },
    ),
    selectedGroupId: null,
    lastNotice: 'Sofa in einzelne Stühle aufgelöst.',
  };
}

export function selectSeatGroup(state: StoreState, groupId: string | null): StoreState {
  return {
    ...state,
    selectedGroupId: groupId,
    selectedSetupPlayerId: groupId ? null : state.selectedSetupPlayerId,
  };
}

export function setRoomRotation(state: StoreState, degrees: number): StoreState {
  const prev = state.roomLayout.roomRotation ?? 0;
  const norm = normalizeDeg(degrees);
  if (prev === norm) return state;
  return {
    ...state,
    layoutUndoStack: pushLayoutHistory(state),
    roomLayout: {
      ...state.roomLayout,
      roomRotation: norm,
    },
    auditLog: appendCoalescedRoomRotateAudit(state.auditLog, prev, norm),
  };
}

export function rotateRoom(state: StoreState, deltaDeg: number): StoreState {
  return setRoomRotation(state, (state.roomLayout.roomRotation ?? 0) + deltaDeg);
}

export function resetSeatsToCircle(state: StoreState): StoreState {
  const players = state.evaluation.players;
  const groups: SeatGroup[] = players.map((p, idx) => ({
    id: `grp_${p.playerId}`,
    seatIds: [p.playerId],
    ...computeCircleSeatPos(idx, players.length),
    rotation: 0,
  }));
  return {
    ...state,
    layoutUndoStack: pushLayoutHistory(state),
    roomLayout: { groups, customPositioned: false, roomRotation: 0 },
    auditLog: appendAudit(state.auditLog, 'seat_layout', 'Plätze als Kreis zurückgesetzt'),
    selectedGroupId: null,
    lastNotice: 'Plätze wieder als Kreis angeordnet.',
  };
}

export function reorderSeats(state: StoreState, orderedIds: readonly string[]): StoreState {
  const prevOrder = state.evaluation.players.map((p) => p.playerId);
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'SeatsReordered',
    order: [...orderedIds],
  };
  const labelOf = (id: string) => getPlayerDisplayName(state.evaluation.players, id);
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    auditLog: appendAudit(
      state.auditLog,
      'seat_reorder',
      `Sitzordnung geändert: ${orderedIds.map(labelOf).join(' → ')}`,
      { order: prevOrder },
      { order: [...orderedIds] },
    ),
    lastNotice: 'Sitzordnung aktualisiert.',
  });
}

export function swapSeatsHot(state: StoreState, idA: string, idB: string): StoreState {
  if (idA === idB) return state;
  const players = state.evaluation.players;
  const current = players.map((p) => p.playerId);
  const idxA = current.indexOf(idA);
  const idxB = current.indexOf(idB);
  if (idxA < 0 || idxB < 0) return state;

  const swappedGroups: SeatGroup[] = state.roomLayout.groups.map((g) => {
    const hasA = g.seatIds.includes(idA);
    const hasB = g.seatIds.includes(idB);
    if (!hasA && !hasB) return g;
    return {
      ...g,
      seatIds: g.seatIds.map((sid) => (sid === idA ? idB : sid === idB ? idA : sid)),
    };
  });

  const nextOrder = [...current];
  nextOrder[idxA] = idB;
  nextOrder[idxB] = idA;
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'SeatsReordered',
    order: nextOrder,
  };
  const labelA = getPlayerDisplayName(players, idA);
  const labelB = getPlayerDisplayName(players, idB);

  return recomputeStore({
    ...state,
    layoutUndoStack: pushLayoutHistory(state),
    roomLayout: {
      ...state.roomLayout,
      groups: swappedGroups,
    },
    log: [...state.log, fact],
    auditLog: appendAudit(
      state.auditLog,
      'seat_swap',
      `Plätze getauscht: ${labelA} ⇄ ${labelB}`,
      { a: idA, b: idB, orderBefore: current },
      { a: idB, b: idA, orderAfter: nextOrder },
    ),
    lastNotice: `Plätze getauscht: ${labelA} ⇄ ${labelB}`,
  });
}

export function swapTwoSeats(state: StoreState, idA: string, idB: string): StoreState {
  if (idA === idB) return state;
  const current = state.evaluation.players.map((p) => p.playerId);
  const idxA = current.indexOf(idA);
  const idxB = current.indexOf(idB);
  if (idxA < 0 || idxB < 0) return state;
  const next = [...current];
  next[idxA] = idB;
  next[idxB] = idA;
  return reorderSeats(state, next);
}

export function reorderSeatPosition(
  state: StoreState,
  fromPlayerId: string,
  toPlayerId: string,
  position: 'before' | 'after' = 'before',
): StoreState {
  if (fromPlayerId === toPlayerId) return state;
  const current = state.evaluation.players.map((p) => p.playerId);
  const fromIdx = current.indexOf(fromPlayerId);
  if (fromIdx < 0) return state;

  const next = [...current];
  const [moved] = next.splice(fromIdx, 1);
  const toIdx = next.indexOf(toPlayerId);
  if (toIdx < 0) return state;

  const insertAt = position === 'after' ? toIdx + 1 : toIdx;
  next.splice(insertAt, 0, moved!);
  return reorderSeats(state, next);
}

export function clearSeats(state: StoreState): StoreState {
  if (state.evaluation.currentPhase.day > 0) return state;
  return recomputeStore({
    ...state,
    log: [],
    setupStep: 'seats',
    activeView: 'seats',
    roomLayout: { groups: [], customPositioned: false },
    layoutUndoStack: [],
    selectedGroupId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    inspectedPlayerId: null,
    inspectMode: false,
    infoRoleId: null,
    selectedSetupPlayerId: null,
    activePromptKey: null,
    lastNotice: 'Sitzplätze geleert.',
  });
}

export function assignRole(state: StoreState, playerId: string, roleId: string): StoreState {
  const player = state.evaluation.players.find((p) => p.playerId === playerId);
  if (!player || player.roles.includes(roleId)) return state;
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'RoleAssigned',
    playerId,
    roleId,
  };
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    lastNotice: `${roleId} → ${player.name}`,
  });
}

export function assignSlotToPlayer(
  state: StoreState,
  playerId: string,
  slotId: string,
): StoreState {
  const slot = state.setupDeck.find((s) => s.id === slotId);
  const player = state.evaluation.players.find((p) => p.playerId === playerId);
  if (!slot || !player) return state;

  let seq = nextSeq(state.log);
  const newFacts: GroundFact[] = [];
  for (const rId of slot.roles) {
    if (!player.roles.includes(rId)) {
      newFacts.push({
        id: makeFactId(seq),
        seq: seq++,
        ts: nowTs(),
        kind: 'RoleAssigned',
        playerId,
        roleId: rId,
      });
    }
  }
  if (newFacts.length === 0) return state;

  return recomputeStore({
    ...state,
    log: [...state.log, ...newFacts],
    lastNotice: `${slot.roles.join(' + ')} → ${player.name}`,
  });
}

export function removeRole(state: StoreState, playerId: string, roleId: string): StoreState {
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'RoleRemoved',
    playerId,
    roleId,
  };
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
  });
}

export function loadFreiburgExamplePreset(state: StoreState): StoreState {
  const names = [
    'Dealer',
    'Paulina',
    'Tom',
    'Sina',
    'Zoe',
    'Vanessa',
    'Lukas',
    'Sabrina',
    'Esther',
    'Inq',
  ];

  const facts: GroundFact[] = names.map((name, idx) => ({
    id: `preset_${idx + 1}`,
    seq: idx + 1,
    kind: 'PlayerAdded',
    playerId: name,
    name,
    seatIndex: idx,
  }));

  const currentTotalCards = state.setupDeck.reduce((sum, s) => sum + s.count, 0);
  let nextDeck = state.setupDeck;
  if (currentTotalCards === 0) {
    const presetDeck: DeckSlot[] = [
      { id: 'slot_Drogendealer', roles: ['Drogendealer'], count: 1 },
      { id: 'slot_gerber_amor', roles: ['Gerber', 'Amor'], count: 1 },
      { id: 'slot_Guard', roles: ['Guard'], count: 1 },
      { id: 'slot_Dorfmatratze', roles: ['Dorfmatratze'], count: 1 },
      { id: 'slot_Zuhälter', roles: ['Zuhälter'], count: 1 },
      { id: 'slot_Vampir', roles: ['Vampir'], count: 1 },
      { id: 'slot_Werwolf', roles: ['Werwolf'], count: 1 },
      { id: 'slot_Hexe', roles: ['Hexe'], count: 1 },
      { id: 'slot_Seher', roles: ['Seher'], count: 1 },
      { id: 'slot_Inquisitor', roles: ['Inquisitor'], count: 1 },
    ];
    nextDeck = ensureAllBaseRolesInDeck(state.ir, presetDeck);
  }
  const wakeOrder = deriveWakeOrderFromDeck(state.ir, nextDeck);

  return recomputeStore({
    ...state,
    log: facts,
    setupDeck: nextDeck,
    wakeOrder,
    setupStep: 'seats',
    selectedSetupPlayerId: null,
    inspectedPlayerId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    activePromptKey: null,
    lastNotice:
      currentTotalCards === 0
        ? '10 Beispiel-Namen + 10er Freiburg-Deck geladen.'
        : '10 Beispiel-Namen geladen (Rollen-Deck beibehalten).',
  });
}

export function startNewRoundKeepTable(state: StoreState): StoreState {
  const ts = nowTs();
  const seatFacts: GroundFact[] = state.evaluation.players.map((p, idx) => ({
    id: `f_${idx + 1}`,
    seq: idx + 1,
    ts,
    kind: 'PlayerAdded',
    playerId: p.playerId,
    name: p.name,
    seatIndex: idx,
  }));

  const prevDuration = computeGameDurationMs(state.log);
  return recomputeStore({
    ...state,
    log: seatFacts,
    auditLog:
      state.evaluation.currentPhase.day > 0
        ? appendAudit(
            state.auditLog,
            'new_round',
            `Neue Runde gestartet (bisherige Runde: ${state.evaluation.currentPhase.day} Tag(e)${prevDuration !== null ? `, ${Math.round(prevDuration / 60000)}m` : ''})`,
          )
        : state.auditLog,
    deckCheck: EMPTY_DECK_CHECK,
    setupStep: 'deck',
    activeView: 'deck',
    selectedGroupId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    inspectedPlayerId: null,
    inspectMode: false,
    infoRoleId: null,
    timeTravelFactId: null,
    pendingRoleReassign: null,
    undoPreApplyPromptKey: null,
    selectedSetupPlayerId: null,
    activePromptKey: null,
    lastNotice: 'Neue Runde vorbereitet — Sitzplan & Deck behalten.',
  });
}

export function resetGame(state: StoreState): StoreState {
  return recomputeStore({
    ...state,
    log: [],
    auditLog: [],
    deckCheck: EMPTY_DECK_CHECK,
    setupStep: 'seats',
    activeView: 'seats',
    roomLayout: { groups: [], customPositioned: false, roomRotation: 0 },
    layoutUndoStack: [],
    selectedGroupId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    inspectedPlayerId: null,
    inspectMode: false,
    infoRoleId: null,
    timeTravelFactId: null,
    pendingRoleReassign: null,
    undoPreApplyPromptKey: null,
    selectedSetupPlayerId: null,
    activePromptKey: null,
    lastNotice: 'Runde zurückgesetzt.',
  });
}

export function startGame(state: StoreState): StoreState {
  if (state.evaluation.currentPhase.day > 0) {
    return setDmView(state, 'play');
  }
  if (state.evaluation.players.length < 2) return state;
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'PhaseReached',
    at: { day: 1, stage: 'Night' },
  };
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    deckCheck: EMPTY_DECK_CHECK,
    activeView: 'play',
    selectedGroupId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    timeTravelFactId: null,
    pendingRoleReassign: null,
    undoPreApplyPromptKey: null,
    activePromptKey: null,
    lastNotice: 'Nacht 1 gestartet.',
  });
}

export function advancePhase(
  state: StoreState,
  options?: { readonly skipToVote?: boolean },
): StoreState {
  if (state.evaluation.reactivePrompts.length > 0) {
    return {
      ...state,
      lastNotice: 'Bitte zuerst den reaktiven Prompt auflösen oder überspringen.',
    };
  }
  if (detectGameOutcome(state.ir, state.evaluation) !== null) {
    return {
      ...state,
      lastNotice: 'Runde ist bereits beendet.',
    };
  }
  const current = state.evaluation.currentPhase;
  if (current.stage === 'Dawn' && options?.skipToVote) {
    const seq1 = nextSeq(state.log);
    const ts = nowTs();
    const dayFact: GroundFact = {
      id: makeFactId(seq1),
      seq: seq1,
      ts,
      kind: 'PhaseReached',
      at: { day: current.day, stage: 'Day' },
    };
    const voteFact: GroundFact = {
      id: makeFactId(seq1 + 1),
      seq: seq1 + 1,
      ts,
      kind: 'PhaseReached',
      at: { day: current.day, stage: 'Vote' },
    };
    return recomputeStore({
      ...state,
      log: [...state.log, dayFact, voteFact],
      selectedTargetIds: [],
      selectedLynchIds: [],
      timeTravelFactId: null,
      pendingRoleReassign: null,
      undoPreApplyPromptKey: null,
      activePromptKey: null,
      infoRoleId: null,
      lastNotice: `Direkt zur Abstimmung ${current.day}.`,
    });
  }

  const next: PhaseTime = nextPhaseTime(current);
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'PhaseReached',
    at: next,
  };
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    selectedTargetIds: [],
    selectedLynchIds: [],
    timeTravelFactId: null,
    pendingRoleReassign: null,
    undoPreApplyPromptKey: null,
    activePromptKey: null,
    infoRoleId: null,
    lastNotice: `Phase gewechselt: ${next.stage} ${next.day}`,
  });
}

export function selectPrompt(state: StoreState, promptKey: string): StoreState {
  const prompt = state.scheduledPrompts.find(
    (p) => `${p.promptId}:${p.actorId}` === promptKey,
  );
  return {
    ...state,
    activePromptKey: promptKey,
    timeTravelFactId: null,
    undoPreApplyPromptKey: null,
    selectedTargetIds:
      prompt?.completed && prompt.loggedTargetIds ? [...prompt.loggedTargetIds] : [],
    infoRoleId: null,
  };
}

export function toggleTargetSelection(
  state: StoreState,
  targetId: string,
  maxTargets: number,
): StoreState {
  if (maxTargets <= 0) return state;
  const cur = state.selectedTargetIds;
  if (cur.includes(targetId)) {
    return {
      ...state,
      selectedTargetIds: cur.filter((id) => id !== targetId),
    };
  }
  if (maxTargets === 1) {
    return {
      ...state,
      selectedTargetIds: [targetId],
    };
  }
  if (cur.length >= maxTargets) {
    return {
      ...state,
      selectedTargetIds: [...cur.slice(1), targetId],
    };
  }
  return {
    ...state,
    selectedTargetIds: [...cur, targetId],
  };
}

export function commitCurrentPrompt(state: StoreState): StoreState {
  const prompt = getActivePrompt(state);
  if (!prompt) return state;

  const { day, stage } = state.evaluation.currentPhase;

  if (prompt.isRoleAssign && prompt.assignRoles) {
    const targets = state.selectedTargetIds;
    if (targets.length < prompt.prompt.select.min) {
      return {
        ...state,
        lastNotice: `Bitte mindestens ${prompt.prompt.select.min} Platz für ${prompt.assignRoles.join(' + ')} wählen.`,
      };
    }

    const existingAssignIdx = state.log.findIndex(
      (f) =>
        f.kind === 'ActionLogged' &&
        f.at.day === day &&
        f.at.stage === stage &&
        f.promptId === prompt.promptId &&
        f.actorId === '__assign__',
    );

    let seq = nextSeq(state.log);
    const newFacts: GroundFact[] = [];
    for (const playerId of targets) {
      const player = state.evaluation.players.find((p) => p.playerId === playerId);
      const willAlreadyHaveOldRole =
        existingAssignIdx >= 0 &&
        (state.log[existingAssignIdx] as GroundFact & { kind: 'ActionLogged' }).targetIds.includes(
          playerId,
        );
      for (const roleId of prompt.assignRoles) {
        if (!player || !player.roles.includes(roleId) || willAlreadyHaveOldRole) {
          newFacts.push({
            id: makeFactId(seq),
            seq: seq++,
            ts: nowTs(),
            kind: 'RoleAssigned',
            playerId,
            roleId,
          });
        }
      }
    }

    newFacts.push({
      id: makeFactId(seq),
      seq: seq++,
      ts: nowTs(),
      kind: 'ActionLogged',
      at: state.evaluation.currentPhase,
      promptId: prompt.promptId,
      actorId: '__assign__',
      emits: [],
      effectType: 'RoleAssign',
      targetIds: [...targets],
      skipped: false,
    });

    let nextLog: GroundFact[];
    if (existingAssignIdx >= 0) {
      const oldFact = state.log[existingAssignIdx] as GroundFact & { kind: 'ActionLogged' };
      const oldTargets = new Set(oldFact.targetIds);
      const roleSet = new Set(prompt.assignRoles);
      let startIdx = existingAssignIdx;
      while (startIdx > 0) {
        const prev = state.log[startIdx - 1]!;
        if (
          prev.kind === 'RoleAssigned' &&
          oldTargets.has(prev.playerId) &&
          roleSet.has(prev.roleId)
        ) {
          startIdx -= 1;
        } else {
          break;
        }
      }
      nextLog = [
        ...state.log.slice(0, startIdx),
        ...newFacts,
        ...state.log.slice(existingAssignIdx + 1),
      ];
    } else {
      nextLog = [...state.log, ...newFacts];
    }

    const slotLabel = prompt.assignRoles.join(' + ');
    const targetLabels = targets.map((id) => getPlayerDisplayName(state.evaluation.players, id));
    const nextAudit =
      existingAssignIdx >= 0
        ? appendAudit(
            state.auditLog,
            'edit_completed',
            `Zuweisung ${slotLabel} korrigiert → ${targetLabels.join(', ')}`,
            (state.log[existingAssignIdx] as GroundFact & { kind: 'ActionLogged' }).targetIds,
            targets,
          )
        : state.auditLog;
    const nextState = recomputeStore({
      ...state,
      log: nextLog,
      auditLog: nextAudit,
      selectedTargetIds: [],
      undoPreApplyPromptKey: null,
      infoRoleId: null,
      lastNotice:
        existingAssignIdx >= 0
          ? `${slotLabel} korrigiert → ${targetLabels.join(', ')}`
          : `${slotLabel} → ${targetLabels.join(', ')}`,
    });

    const afterAssign = applyPassiveAssignAndAutoAdvance(nextState, existingAssignIdx >= 0);
    const nextOpen = afterAssign.scheduledPrompts.find((p) => !p.completed);
    return {
      ...afterAssign,
      activePromptKey: nextOpen
        ? `${nextOpen.promptId}:${nextOpen.actorId}`
        : afterAssign.activePromptKey,
    };
  }

  const isEphemeral = Boolean(prompt.isDeadBluff || prompt.isRevealOnly);
  const targets = isEphemeral ? [] : state.selectedTargetIds;
  if (!isEphemeral && targets.length < prompt.prompt.select.min) {
    return {
      ...state,
      lastNotice: `Mindestens ${prompt.prompt.select.min} Ziel(e) wählen.`,
    };
  }

  const isGroupPrompt = prompt.prompt.scope.kind === 'group';
  const existingActionIdx = state.log.findIndex(
    (f) =>
      f.kind === 'ActionLogged' &&
      f.at.day === day &&
      f.at.stage === stage &&
      f.promptId === prompt.promptId &&
      (isGroupPrompt || f.actorId === prompt.actorId),
  );

  const effectLabel = formatEmitsSummary(prompt.prompt.emits);
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'ActionLogged',
    at: state.evaluation.currentPhase,
    promptId: prompt.promptId,
    actorId: prompt.actorId,
    emits: prompt.prompt.emits,
    effectType: effectLabel,
    targetIds: [...targets],
    skipped: isEphemeral || targets.length === 0,
  };

  const nextLog =
    existingActionIdx >= 0
      ? [...state.log.slice(0, existingActionIdx), fact, ...state.log.slice(existingActionIdx + 1)]
      : [...state.log, fact];
  const nextAudit =
    existingActionIdx >= 0
      ? appendAudit(
          state.auditLog,
          'edit_completed',
          `${effectLabel} korrigiert (${state.evaluation.currentPhase.stage} ${state.evaluation.currentPhase.day})`,
          (state.log[existingActionIdx] as GroundFact & { kind: 'ActionLogged' }).targetIds,
          targets,
        )
      : state.auditLog;

  const nextState = recomputeStore({
    ...state,
    log: nextLog,
    auditLog: nextAudit,
    selectedTargetIds: [],
    undoPreApplyPromptKey: null,
    infoRoleId: null,
    lastNotice:
      existingActionIdx >= 0
        ? `${effectLabel} aktualisiert.`
        : prompt.isDeadBluff
          ? `${prompt.roleId} (Schein-Aufruf) weiter.`
          : prompt.isRevealOnly
            ? `${prompt.roleId} gemerkt.`
            : `${effectLabel} geloggt.`,
  });

  const afterAction = applyPassiveAssignAndAutoAdvance(nextState, existingActionIdx >= 0);
  const nextOpen = afterAction.scheduledPrompts.find((p) => !p.completed);
  return {
    ...afterAction,
    activePromptKey: nextOpen
      ? `${nextOpen.promptId}:${nextOpen.actorId}`
      : afterAction.activePromptKey,
  };
}

function autoAssignRemainingPassiveRole(state: StoreState): StoreState {
  const { day, stage } = state.evaluation.currentPhase;
  if (day !== 1 || stage !== 'Night') return state;
  if (state.scheduledPrompts.some((p) => p.isRoleAssign && !p.completed)) return state;

  const passiveSlots = state.setupDeck.filter(
    (slot) =>
      slot.count > 0 &&
      slot.roles.length > 0 &&
      slot.roles.every((r) => !isNightActiveOrRevealRole(state.ir, r)),
  );
  if (passiveSlots.length !== 1) return state;

  const passiveSlot = passiveSlots[0]!;
  const unassigned = state.evaluation.players.filter((p) => p.alive && p.roles.length === 0);
  if (unassigned.length === 0) return state;

  let seq = nextSeq(state.log);
  const newFacts: GroundFact[] = [];
  for (const p of unassigned) {
    for (const rId of passiveSlot.roles) {
      newFacts.push({
        id: makeFactId(seq),
        seq: seq++,
        ts: nowTs(),
        kind: 'RoleAssigned',
        playerId: p.playerId,
        roleId: rId,
      });
    }
  }
  newFacts.push({
    id: makeFactId(seq),
    seq: seq++,
    ts: nowTs(),
    kind: 'ActionLogged',
    at: state.evaluation.currentPhase,
    promptId: `auto_assign:${passiveSlot.id}`,
    actorId: '__assign__',
    emits: [],
    effectType: 'RoleAssign',
    targetIds: unassigned.map((p) => p.playerId),
    skipped: false,
  });

  const slotLabel = passiveSlot.roles.join(' + ');
  return recomputeStore({
    ...state,
    log: [...state.log, ...newFacts],
    lastNotice: `${state.lastNotice ? `${state.lastNotice} · ` : ''}${unassigned.length}× ${slotLabel} zugewiesen`,
  });
}

function applyPassiveAssignAndAutoAdvance(state: StoreState, isEdit: boolean): StoreState {
  if (isEdit) return state;
  const cur = autoAssignRemainingPassiveRole(state);
  const { day, stage } = cur.evaluation.currentPhase;
  if (
    stage === 'Night' &&
    cur.evaluation.reactivePrompts.length === 0 &&
    cur.scheduledPrompts.length > 0 &&
    cur.scheduledPrompts.every((p) => p.completed)
  ) {
    const seq = nextSeq(cur.log);
    const dawnFact: GroundFact = {
      id: makeFactId(seq),
      seq,
      ts: nowTs(),
      kind: 'PhaseReached',
      at: { day, stage: 'Dawn' },
    };
    return recomputeStore({
      ...cur,
      log: [...cur.log, dawnFact],
      selectedTargetIds: [],
      selectedLynchIds: [],
      undoPreApplyPromptKey: null,
      activePromptKey: null,
      infoRoleId: null,
      lastNotice: `${cur.lastNotice ? `${cur.lastNotice} · ` : ''}Morgengrauen ${day} ausgewertet.`,
    });
  }
  return cur;
}

export function clearCompletedPrompt(state: StoreState, promptKey: string): StoreState {
  const prompt = state.scheduledPrompts.find(
    (p) => `${p.promptId}:${p.actorId}` === promptKey,
  );
  if (!prompt || !prompt.completed) return state;
  const { day, stage } = state.evaluation.currentPhase;
  const isGroupPrompt = prompt.prompt.scope.kind === 'group';
  const match = state.log.find(
    (f) =>
      f.kind === 'ActionLogged' &&
      f.at.day === day &&
      f.at.stage === stage &&
      f.promptId === prompt.promptId &&
      (prompt.isRoleAssign
        ? f.actorId === '__assign__'
        : isGroupPrompt || f.actorId === prompt.actorId),
  );
  if (!match) return state;
  const deleted = deleteFactById(state, match.id);
  return {
    ...deleted,
    activePromptKey: promptKey,
    selectedTargetIds: [],
  };
}

export function commitSpatialDrop(
  state: StoreState,
  targetIds: string | readonly string[],
  commitImmediately: boolean,
): StoreState {
  const prompt = getActivePrompt(state);
  if (!prompt) return state;
  const ids = typeof targetIds === 'string' ? [targetIds] : targetIds;
  if (ids.length === 0 || ids.some((id) => !prompt.allowedTargetIds.includes(id))) {
    return state;
  }
  if (ids.length > 1) {
    const clamped = ids.slice(0, prompt.prompt.select.max);
    const nextSel: StoreState = {
      ...state,
      selectedTargetIds: clamped,
      undoPreApplyPromptKey: null,
    };
    if (commitImmediately && clamped.length >= prompt.prompt.select.max) {
      return commitCurrentPrompt(nextSel);
    }
    return nextSel;
  }
  const nextSel = toggleTargetSelection(state, ids[0]!, prompt.prompt.select.max);
  if (commitImmediately && nextSel.selectedTargetIds.length >= prompt.prompt.select.max) {
    return commitCurrentPrompt({ ...nextSel, undoPreApplyPromptKey: null });
  }
  return nextSel;
}

export function skipCurrentPrompt(state: StoreState): StoreState {
  const prompt = getActivePrompt(state);
  if (!prompt) return state;

  const seq = nextSeq(state.log);
  const effectLabel = formatEmitsSummary(prompt.prompt.emits);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'ActionLogged',
    at: state.evaluation.currentPhase,
    promptId: prompt.promptId,
    actorId: prompt.actorId,
    emits: prompt.prompt.emits,
    effectType: effectLabel,
    targetIds: [],
    skipped: true,
  };

  const nextState = recomputeStore({
    ...state,
    log: [...state.log, fact],
    selectedTargetIds: [],
    pendingRoleReassign: null,
    undoPreApplyPromptKey: null,
    lastNotice: `${prompt.prompt.label} übersprungen.`,
  });

  const afterSkip = applyPassiveAssignAndAutoAdvance(nextState, false);
  const nextOpen = afterSkip.scheduledPrompts.find((p) => !p.completed);
  return {
    ...afterSkip,
    activePromptKey: nextOpen
      ? `${nextOpen.promptId}:${nextOpen.actorId}`
      : afterSkip.activePromptKey,
  };
}

export function toggleLynchTarget(state: StoreState, targetId: string): StoreState {
  const cur = state.selectedLynchIds;
  if (cur.includes(targetId)) {
    return { ...state, selectedLynchIds: cur.filter((id) => id !== targetId) };
  }
  const tp = state.evaluation.players.find((p) => p.playerId === targetId);
  if (
    tp &&
    tp.roles.length === 0 &&
    areRolelessSeatsDisabled(state.ir, state.evaluation, state.setupDeck)
  ) {
    return state;
  }
  return { ...state, selectedLynchIds: [targetId] };
}

export function hasNightfallRoleInGame(state: StoreState): boolean {
  const nightfallRoleIds = new Set<string>();
  for (const role of Object.values(state.ir.roles)) {
    if (role.triggers.some((t) => t.kind === 'defer_effect' && t.stage === 'Nightfall')) {
      nightfallRoleIds.add(role.id);
    }
  }
  if (nightfallRoleIds.size === 0) return false;
  if (
    state.setupDeck.some(
      (slot) => slot.count > 0 && slot.roles.some((rId) => nightfallRoleIds.has(rId)),
    )
  ) {
    return true;
  }
  return state.evaluation.players.some((p) => p.roles.some((rId) => nightfallRoleIds.has(rId)));
}

export function commitLynchVotes(state: StoreState, explicitTargets?: readonly string[]): StoreState {
  const rawTargets = explicitTargets ?? state.selectedLynchIds;
  const rolelessDisabled = areRolelessSeatsDisabled(
    state.ir,
    state.evaluation,
    state.setupDeck,
  );
  const targets = rolelessDisabled
    ? rawTargets.filter((tId) => {
        const tp = state.evaluation.players.find((p) => p.playerId === tId);
        return !tp || tp.roles.length > 0;
      })
    : rawTargets;
  if (rawTargets.length > 0 && targets.length === 0) {
    return state;
  }
  let seq = nextSeq(state.log);
  const at = state.evaluation.currentPhase;
  const factsToAdd: GroundFact[] = [];

  for (const tId of targets) {
    factsToAdd.push({
      id: makeFactId(seq),
      seq: seq++,
      ts: nowTs(),
      kind: 'Lynched',
      at,
      targetId: tId,
    });
  }

  const withLynchLog = [...state.log, ...factsToAdd];
  const afterLynch = recomputeStore({
    ...state,
    log: withLynchLog,
    selectedTargetIds: [],
    selectedLynchIds: [],
  });

  const quota = Math.max(1, afterLynch.evaluation.voteQuota);
  const used = afterLynch.evaluation.lynchesUsedToday;
  const doneWithVote = targets.length === 0 || used >= quota;

  if (doneWithVote && afterLynch.evaluation.reactivePrompts.length === 0) {
    const targetNames = targets
      .map((id) => getPlayerDisplayName(afterLynch.evaluation.players, id))
      .join(', ');
    const outcomeAfterLynch = detectGameOutcome(afterLynch.ir, afterLynch.evaluation);
    const hasLivingBitten = afterLynch.evaluation.players.some(
      (p) => p.alive && p.bittenPending,
    );

    if (outcomeAfterLynch !== null && !hasLivingBitten) {
      return {
        ...afterLynch,
        lastNotice:
          targets.length > 0
            ? `${targetNames} gehängt — ${outcomeAfterLynch.label}`
            : outcomeAfterLynch.label,
      };
    }

    const phaseSeq = nextSeq(withLynchLog);
    const phaseFact: GroundFact = {
      id: makeFactId(phaseSeq),
      seq: phaseSeq,
      ts: nowTs(),
      kind: 'PhaseReached',
      at: { day: at.day, stage: 'Nightfall' },
    };
    const withNightfallLog = [...withLynchLog, phaseFact];
    const afterNightfall = recomputeStore({
      ...afterLynch,
      log: withNightfallLog,
      selectedTargetIds: [],
      selectedLynchIds: [],
      lastNotice:
        targets.length > 0
          ? `${targetNames} gehängt → Abenddämmerung ${at.day}`
          : `Niemand gehängt → Abenddämmerung ${at.day}`,
    });

    const outcomeAfterNightfall = detectGameOutcome(
      afterNightfall.ir,
      afterNightfall.evaluation,
    );
    const nightfallRep = afterNightfall.evaluation.phaseReports.find(
      (r) => r.at.day === at.day && r.at.stage === 'Nightfall',
    );
    const voteRep = afterNightfall.evaluation.phaseReports.find(
      (r) => r.at.day === at.day && r.at.stage === 'Vote',
    );
    const hasVoteWinAlert = Boolean(voteRep && voteRep.winAlerts.length > 0);
    const nightfallIsEmpty =
      !nightfallRep ||
      (nightfallRep.deaths.length === 0 &&
        nightfallRep.saved.length === 0 &&
        nightfallRep.emptyMisses.length === 0 &&
        nightfallRep.announcements.length === 0 &&
        nightfallRep.winAlerts.length === 0);
    const hasNightfallRole = hasNightfallRoleInGame(afterNightfall);

    if (
      outcomeAfterNightfall === null &&
      !hasNightfallRole &&
      nightfallIsEmpty &&
      !hasVoteWinAlert &&
      afterNightfall.evaluation.reactivePrompts.length === 0
    ) {
      const nextNightSeq = nextSeq(withNightfallLog);
      const nextNightFact: GroundFact = {
        id: makeFactId(nextNightSeq),
        seq: nextNightSeq,
        ts: nowTs(),
        kind: 'PhaseReached',
        at: { day: at.day + 1, stage: 'Night' },
      };
      return recomputeStore({
        ...afterNightfall,
        log: [...withNightfallLog, nextNightFact],
        selectedTargetIds: [],
        selectedLynchIds: [],
        lastNotice:
          targets.length > 0
            ? `${targetNames} gehängt → Nacht ${at.day + 1}`
            : `Niemand gehängt → Nacht ${at.day + 1}`,
      });
    }

    return afterNightfall;
  }

  return {
    ...afterLynch,
    lastNotice:
      afterLynch.evaluation.reactivePrompts.length > 0
        ? `Reaktive Aktion offen nach Abstimmung ${used}/${quota}.`
        : `Abstimmung ${used}/${quota} abgeschlossen — nächste Abstimmung offen.`,
  };
}

export function applyDMOverride(
  state: StoreState,
  action: 'kill' | 'revive' | 'add_tag' | 'remove_tag',
  targetId: string,
  reason: string,
  tag?: string,
): StoreState {
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    ts: nowTs(),
    kind: 'DMOverride',
    at: state.evaluation.currentPhase,
    action,
    targetId,
    tag,
    reason: reason.trim() || 'Manueller Spielleiter-Eingriff',
  };
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    lastNotice: `DM-Override (${action}) für ${targetId} angewendet.`,
  });
}

export function selectOrAutoCommitTarget(state: StoreState, targetId: string): StoreState {
  if (state.timeTravelFactId) {
    const tt = getTimeTravelContext(state);
    if (!tt || !tt.editable || !tt.allowedTargetIds.includes(targetId)) return state;
    if (tt.fact.kind === 'Lynched') {
      return toggleLynchTarget(state, targetId);
    }
    return toggleTargetSelection(state, targetId, tt.maxTargets);
  }

  const prompt = getActivePrompt(state);
  if (!prompt || prompt.isDeadBluff || prompt.isRevealOnly) return state;
  if (!prompt.allowedTargetIds.includes(targetId)) return state;

  const isAura = prompt.prompt.hint.kind === 'aura_inspect';

  if (isAura) {
    if (
      !prompt.completed &&
      state.selectedTargetIds.length === 1 &&
      state.selectedTargetIds[0] === targetId &&
      state.undoPreApplyPromptKey === null
    ) {
      return commitCurrentPrompt({ ...state, undoPreApplyPromptKey: null });
    }
    return {
      ...state,
      selectedTargetIds: [targetId],
      undoPreApplyPromptKey: null,
    };
  }

  if (!prompt.completed) {
    if (
      prompt.prompt.select.max === 1 &&
      state.selectedTargetIds.length === 1 &&
      state.selectedTargetIds[0] === targetId
    ) {
      return {
        ...state,
        selectedTargetIds: [],
        undoPreApplyPromptKey: null,
      };
    }
    const nextSel = toggleTargetSelection(state, targetId, prompt.prompt.select.max);
    if (nextSel.selectedTargetIds.length >= prompt.prompt.select.max) {
      return commitCurrentPrompt({
        ...nextSel,
        undoPreApplyPromptKey: null,
      });
    }
    return {
      ...nextSel,
      undoPreApplyPromptKey: null,
    };
  }

  const nextSel = toggleTargetSelection(state, targetId, prompt.prompt.select.max);
  return {
    ...nextSel,
    undoPreApplyPromptKey: null,
  };
}

export function enterTimeTravel(state: StoreState, factId: string): StoreState {
  const fact = state.log.find((f) => f.id === factId);
  if (!fact) return state;
  const selectedTargetIds =
    fact.kind === 'ActionLogged' && !fact.skipped ? [...fact.targetIds] : [];
  const selectedLynchIds = fact.kind === 'Lynched' ? [fact.targetId] : [];
  return {
    ...state,
    timeTravelFactId: factId,
    pendingRoleReassign: null,
    selectedTargetIds,
    selectedLynchIds,
    inspectedPlayerId: null,
    infoRoleId: null,
    undoPreApplyPromptKey: null,
  };
}

export function exitTimeTravel(state: StoreState): StoreState {
  if (!state.timeTravelFactId) return state;
  return {
    ...state,
    timeTravelFactId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    undoPreApplyPromptKey: null,
  };
}

function rebaseAssignBlockAndMigrate(params: {
  readonly log: readonly GroundFact[];
  readonly ir: CompiledProgram;
  readonly blockStartIdx: number;
  readonly assignFactIdx: number;
  readonly assignRoles: readonly string[];
  readonly oldTargets: readonly string[];
  readonly newTargets: readonly string[];
}): { readonly nextLog: GroundFact[]; readonly migratedCount: number } {
  const { log, ir, blockStartIdx, assignFactIdx, assignRoles, oldTargets, newTargets } = params;
  const assignFact = log[assignFactIdx] as GroundFact & { kind: 'ActionLogged' };
  const removed = oldTargets.filter((id) => !newTargets.includes(id));
  const added = newTargets.filter((id) => !oldTargets.includes(id));
  const migratePair =
    removed.length === 1 && added.length === 1
      ? { fromId: removed[0]!, toId: added[0]! }
      : null;

  const ts = nowTs();
  let seq = nextSeq(log);
  const newFacts: GroundFact[] = [];
  for (const pId of newTargets) {
    for (const rId of assignRoles) {
      newFacts.push({
        id: makeFactId(seq),
        seq: seq++,
        ts,
        kind: 'RoleAssigned',
        playerId: pId,
        roleId: rId,
      });
    }
  }
  newFacts.push({
    id: makeFactId(seq),
    seq: seq++,
    ts,
    kind: 'ActionLogged',
    at: assignFact.at,
    promptId: assignFact.promptId,
    actorId: '__assign__',
    emits: [],
    effectType: 'RoleAssign',
    targetIds: [...newTargets],
    skipped: false,
  });

  let migratedCount = 0;
  const tail = log.slice(assignFactIdx + 1).map((f) => {
    if (
      migratePair &&
      f.kind === 'ActionLogged' &&
      f.actorId === migratePair.fromId &&
      assignRoles.some((r) => roleOwnsPromptOrDrug(r, f.promptId, ir))
    ) {
      migratedCount += 1;
      return { ...f, actorId: migratePair.toId };
    }
    return f;
  });

  return {
    nextLog: [...log.slice(0, blockStartIdx), ...newFacts, ...tail],
    migratedCount,
  };
}

export function openAssignConflict(state: StoreState, seatId: string): StoreState {
  const prompt = getActivePrompt(state);
  if (!prompt || !prompt.isRoleAssign || prompt.completed || !prompt.assignRoles) return state;
  if (state.selectedTargetIds.includes(seatId)) return state;
  const player = state.evaluation.players.find((p) => p.playerId === seatId);
  if (!player || !player.alive || player.roles.length === 0) return state;
  if (prompt.assignRoles.every((r) => player.roles.includes(r))) return state;

  let prevAssignFact: (GroundFact & { kind: 'ActionLogged' }) | null = null;
  for (let i = state.log.length - 1; i >= 0; i -= 1) {
    const f = state.log[i]!;
    if (
      f.kind === 'ActionLogged' &&
      f.at.day === 1 &&
      f.at.stage === 'Night' &&
      f.actorId === '__assign__' &&
      f.promptId.startsWith('assign:') &&
      f.targetIds.includes(seatId)
    ) {
      prevAssignFact = f;
      break;
    }
  }

  const prevSlotId = prevAssignFact ? prevAssignFact.promptId.replace(/^assign:/, '') : null;
  const prevSlot = prevSlotId ? state.setupDeck.find((s) => s.id === prevSlotId) : undefined;
  const prevRoles =
    prevSlot && prevSlot.roles.every((r) => player.roles.includes(r))
      ? [...prevSlot.roles]
      : [...player.roles];

  const excluded = new Set<string>([seatId, ...state.selectedTargetIds]);
  const emptyCandidates = state.evaluation.players
    .filter((p) => p.alive && p.roles.length === 0 && !excluded.has(p.playerId))
    .map((p) => p.playerId);
  const allowedNewHolderIds =
    emptyCandidates.length > 0
      ? emptyCandidates
      : state.evaluation.players
          .filter(
            (p) =>
              p.alive &&
              !excluded.has(p.playerId) &&
              !prevRoles.every((r) => p.roles.includes(r)),
          )
          .map((p) => p.playerId);

  return {
    ...state,
    pendingRoleReassign: {
      step: 'confirm',
      seatId,
      prevAssignFactId: prevAssignFact?.id ?? null,
      prevRoles,
      currentPromptKey: `${prompt.promptId}:${prompt.actorId}`,
      currentAssignRoles: [...prompt.assignRoles],
      preservedTargets: [...state.selectedTargetIds],
      allowedNewHolderIds,
    },
  };
}

export function cancelAssignConflict(state: StoreState): StoreState {
  if (!state.pendingRoleReassign) return state;
  return {
    ...state,
    pendingRoleReassign: null,
  };
}

export function confirmAssignConflictKeepBoth(state: StoreState): StoreState {
  const pending = state.pendingRoleReassign;
  if (!pending) return state;
  const cleared: StoreState = {
    ...state,
    pendingRoleReassign: null,
    activePromptKey: pending.currentPromptKey,
    selectedTargetIds: [...pending.preservedTargets],
  };
  const prompt = getActivePrompt(cleared);
  if (!prompt) return cleared;
  const nextSel = toggleTargetSelection(cleared, pending.seatId, prompt.prompt.select.max);
  if (nextSel.selectedTargetIds.length >= prompt.prompt.select.max) {
    return commitCurrentPrompt({ ...nextSel, undoPreApplyPromptKey: null });
  }
  return { ...nextSel, undoPreApplyPromptKey: null };
}

export function startAssignConflictReassign(state: StoreState): StoreState {
  const pending = state.pendingRoleReassign;
  if (!pending || pending.step !== 'confirm') return state;
  if (pending.allowedNewHolderIds.length === 0) {
    return {
      ...state,
      lastNotice: 'Kein freier Platz zum Umsetzen verfügbar.',
    };
  }
  return {
    ...state,
    pendingRoleReassign: {
      ...pending,
      step: 'pick_new_holder',
    },
  };
}

export function completeRoleReassign(state: StoreState, newHolderId: string): StoreState {
  const pending = state.pendingRoleReassign;
  if (!pending || pending.step !== 'pick_new_holder') return state;
  if (!pending.allowedNewHolderIds.includes(newHolderId)) return state;

  let nextLog: GroundFact[];
  let migratedCount = 0;

  const prevAssignIdx = pending.prevAssignFactId
    ? state.log.findIndex((f) => f.id === pending.prevAssignFactId)
    : -1;

  if (prevAssignIdx >= 0) {
    const prevFact = state.log[prevAssignIdx] as GroundFact & { kind: 'ActionLogged' };
    const blockStartIdx = findAssignBlockStart(state.log, prevAssignIdx);
    const oldTargets = prevFact.targetIds;
    const newTargets = oldTargets.map((id) => (id === pending.seatId ? newHolderId : id));
    const res = rebaseAssignBlockAndMigrate({
      log: state.log,
      ir: state.ir,
      blockStartIdx,
      assignFactIdx: prevAssignIdx,
      assignRoles: pending.prevRoles,
      oldTargets,
      newTargets,
    });
    nextLog = res.nextLog;
    migratedCount = res.migratedCount;
  } else {
    const prevRoleSet = new Set(pending.prevRoles);
    nextLog = state.log.map((f) => {
      if (f.kind === 'RoleAssigned' && f.playerId === pending.seatId && prevRoleSet.has(f.roleId)) {
        return { ...f, ts: nowTs(), playerId: newHolderId };
      }
      if (
        f.kind === 'ActionLogged' &&
        f.actorId === pending.seatId &&
        pending.prevRoles.some((r) => roleOwnsPromptOrDrug(r, f.promptId, state.ir))
      ) {
        migratedCount += 1;
        return { ...f, actorId: newHolderId };
      }
      return f;
    });
  }

  const prevLabel = pending.prevRoles.join(' + ');
  const oldName = getPlayerDisplayName(state.evaluation.players, pending.seatId);
  const newName = getPlayerDisplayName(state.evaluation.players, newHolderId);
  const auditSummary =
    migratedCount > 0
      ? `Rolle umgesetzt (${prevLabel}): ${oldName} → ${newName} (+${migratedCount} Folge-Aktion(en))`
      : `Rolle umgesetzt (${prevLabel}): ${oldName} → ${newName}`;

  const afterRebase = recomputeStore({
    ...state,
    log: nextLog,
    auditLog: appendAudit(
      state.auditLog,
      'rebase',
      auditSummary,
      { seatId: pending.seatId, prevRoles: pending.prevRoles },
      { newHolderId, migratedCount },
    ),
    pendingRoleReassign: null,
    activePromptKey: pending.currentPromptKey,
    selectedTargetIds: [...pending.preservedTargets],
    undoPreApplyPromptKey: null,
    infoRoleId: null,
  });

  const withSeatSelected = selectOrAutoCommitTarget(afterRebase, pending.seatId);
  const conflicts = detectCausalConflicts(
    withSeatSelected.log,
    withSeatSelected.ir,
    withSeatSelected.cache,
  );
  const curLabel = pending.currentAssignRoles.join(' + ');
  const moveNote =
    migratedCount > 0
      ? `${prevLabel}: ${oldName} → ${newName} (+${migratedCount} Aktion(en) verschoben)`
      : `${prevLabel}: ${oldName} → ${newName}`;
  return {
    ...withSeatSelected,
    lastNotice:
      conflicts.size > 0
        ? `${moveNote} · ${oldName} → ${curLabel} (${conflicts.size} Konflikt(e))`
        : `${moveNote} · ${oldName} → ${curLabel}`,
  };
}

export function rebaseTimeTravelFact(state: StoreState): StoreState {
  const tt = getTimeTravelContext(state);
  if (!tt || !tt.editable) return state;

  let nextLog: GroundFact[];
  let migratedCount = 0;
  let auditSummary = '';
  let auditBefore: unknown;
  let auditAfter: unknown;

  if (tt.fact.kind === 'Lynched') {
    if (state.selectedLynchIds.length !== 1) return state;
    const replacement: GroundFact = {
      ...tt.fact,
      ts: nowTs(),
      targetId: state.selectedLynchIds[0]!,
    };
    nextLog = [
      ...state.log.slice(0, tt.factIndex),
      replacement,
      ...state.log.slice(tt.factIndex + 1),
    ];
    auditSummary = `Rebase Abstimmung Tag ${tt.fact.at.day}: ${getPlayerDisplayName(state.evaluation.players, tt.fact.targetId)} → ${getPlayerDisplayName(state.evaluation.players, replacement.targetId)}`;
    auditBefore = { targetId: tt.fact.targetId };
    auditAfter = { targetId: replacement.targetId };
  } else if (tt.fact.kind === 'ActionLogged' && tt.fact.actorId === '__assign__' && tt.assignRoles) {
    if (state.selectedTargetIds.length < tt.minTargets) return state;
    const oldTargets = tt.fact.targetIds;
    const newTargets = state.selectedTargetIds;
    const res = rebaseAssignBlockAndMigrate({
      log: state.log,
      ir: state.ir,
      blockStartIdx: tt.blockStartIndex,
      assignFactIdx: tt.factIndex,
      assignRoles: tt.assignRoles,
      oldTargets,
      newTargets,
    });
    nextLog = res.nextLog;
    migratedCount = res.migratedCount;
    const roleLabel = tt.assignRoles.join(' + ');
    const oldNames = oldTargets.map((id) => getPlayerDisplayName(state.evaluation.players, id)).join(', ');
    const newNames = newTargets.map((id) => getPlayerDisplayName(state.evaluation.players, id)).join(', ');
    auditSummary =
      migratedCount > 0
        ? `Rebase Zuweisung ${roleLabel}: ${oldNames} → ${newNames} (${migratedCount} Folge-Aktion(en) mitverschoben)`
        : `Rebase Zuweisung ${roleLabel}: ${oldNames} → ${newNames}`;
    auditBefore = { targets: oldTargets };
    auditAfter = { targets: newTargets, migratedCount };
  } else if (tt.fact.kind === 'ActionLogged') {
    if (state.selectedTargetIds.length < tt.minTargets) return state;
    const replacement: GroundFact = {
      ...tt.fact,
      ts: nowTs(),
      targetIds: [...state.selectedTargetIds],
      skipped: false,
    };
    nextLog = [
      ...state.log.slice(0, tt.factIndex),
      replacement,
      ...state.log.slice(tt.factIndex + 1),
    ];
    const oldNames = tt.fact.targetIds
      .map((id) => getPlayerDisplayName(state.evaluation.players, id))
      .join(', ');
    const newNames = replacement.targetIds
      .map((id) => getPlayerDisplayName(state.evaluation.players, id))
      .join(', ');
    auditSummary = `Rebase ${tt.title}: ${oldNames || '⏭'} → ${newNames}`;
    auditBefore = { targetIds: tt.fact.targetIds };
    auditAfter = { targetIds: replacement.targetIds };
  } else {
    return state;
  }

  const rebased = recomputeStore({
    ...state,
    log: nextLog,
    auditLog: appendAudit(state.auditLog, 'rebase', auditSummary, auditBefore, auditAfter),
    timeTravelFactId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    undoPreApplyPromptKey: null,
    infoRoleId: null,
  });
  const conflicts = detectCausalConflicts(rebased.log, rebased.ir, rebased.cache);
  return {
    ...rebased,
    lastNotice:
      conflicts.size > 0
        ? migratedCount > 0
          ? `Rebase (+${migratedCount} Aktion(en) verschoben) — ${conflicts.size} Konflikt(e).`
          : `Rebase angewendet — ${conflicts.size} Folge-Konflikt(e) markiert.`
        : migratedCount > 0
          ? `Rebase angewendet (${migratedCount} Folge-Aktion(en) mitverschoben).`
          : 'Änderung rückwirkend angewendet (Rebase).',
  };
}

export function rebaseTimeTravelActor(state: StoreState, newActorId: string): StoreState {
  const tt = getTimeTravelContext(state);
  if (!tt || tt.fact.kind !== 'ActionLogged' || tt.fact.actorId.startsWith('__')) return state;
  if (tt.fact.actorId === newActorId) return exitTimeTravel(state);
  if (!state.evaluation.players.some((p) => p.playerId === newActorId)) return state;

  const replacement: GroundFact = {
    ...tt.fact,
    ts: nowTs(),
    actorId: newActorId,
  };
  const nextLog = [
    ...state.log.slice(0, tt.factIndex),
    replacement,
    ...state.log.slice(tt.factIndex + 1),
  ];
  const oldName = getPlayerDisplayName(state.evaluation.players, tt.fact.actorId);
  const newName = getPlayerDisplayName(state.evaluation.players, newActorId);
  const rebased = recomputeStore({
    ...state,
    log: nextLog,
    auditLog: appendAudit(
      state.auditLog,
      'rebase',
      `Rebase Akteur (${tt.title}): ${oldName} → ${newName}`,
      { actorId: tt.fact.actorId },
      { actorId: newActorId },
    ),
    timeTravelFactId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    undoPreApplyPromptKey: null,
    infoRoleId: null,
  });
  const conflicts = detectCausalConflicts(rebased.log, rebased.ir, rebased.cache);
  return {
    ...rebased,
    lastNotice:
      conflicts.size > 0
        ? `Akteur geändert (${oldName} → ${newName}) — ${conflicts.size} Konflikt(e).`
        : `Akteur geändert: ${oldName} → ${newName}`,
  };
}

export function forkFromTimeTravel(state: StoreState): StoreState {
  const tt = getTimeTravelContext(state);
  if (!tt) return state;
  const keepNight1Start =
    tt.fact.kind === 'PhaseReached' && tt.fact.at.day === 1 && tt.fact.at.stage === 'Night';
  const cutEnd = keepNight1Start ? tt.factIndex + 1 : tt.blockStartIndex;
  const truncated = state.log.slice(cutEnd);
  return recomputeStore({
    ...state,
    log: state.log.slice(0, cutEnd),
    auditLog: appendAudit(
      state.auditLog,
      'fork',
      `Timeline ab „${tt.title}“ neu gestartet (${truncated.length} Einträge verworfen)`,
      { truncatedCount: truncated.length, fromFactId: tt.fact.id },
    ),
    timeTravelFactId: null,
    activePromptKey: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    undoPreApplyPromptKey: null,
    infoRoleId: null,
    lastNotice: 'Timeline ab diesem Punkt neu gestartet.',
  });
}

export function deleteTimeTravelFact(state: StoreState): StoreState {
  if (!state.timeTravelFactId) return state;
  const next = deleteFactById(state, state.timeTravelFactId);
  return {
    ...next,
    timeTravelFactId: null,
    undoPreApplyPromptKey: null,
  };
}

export function undoLastFact(state: StoreState): StoreState {
  if (state.pendingRoleReassign) {
    return {
      ...state,
      pendingRoleReassign: null,
      lastNotice: 'Umsetzen abgebrochen.',
    };
  }
  if (state.timeTravelFactId) {
    return {
      ...exitTimeTravel(state),
      lastNotice: 'Zurück zum aktuellen Spielstand.',
    };
  }
  if (state.undoPreApplyPromptKey !== null && state.selectedTargetIds.length > 0) {
    return {
      ...state,
      selectedTargetIds: [],
      undoPreApplyPromptKey: null,
      lastNotice: 'Auswahl geleert.',
    };
  }
  if (state.log.length === 0) return state;
  let cutIdx = state.log.length - 1;
  const last = state.log[cutIdx]!;
  if (last.kind === 'ActionLogged' && last.actorId === '__assign__') {
    const assignedTargets = new Set(last.targetIds);
    while (cutIdx > 0) {
      const prev = state.log[cutIdx - 1]!;
      if (prev.kind === 'RoleAssigned' && assignedTargets.has(prev.playerId)) {
        cutIdx -= 1;
      } else {
        break;
      }
    }
  }

  let preApplyKey: string | null = null;
  let restoredTargets: string[] = [];
  if (last.kind === 'ActionLogged' && !last.skipped && last.targetIds.length > 0) {
    preApplyKey = `${last.promptId}:${last.actorId}`;
    restoredTargets = [...last.targetIds];
  }

  const removed = state.log.slice(cutIdx);
  const undoLabel =
    last.kind === 'ActionLogged'
      ? `Undo: ${last.effectType}`
      : last.kind === 'PhaseReached'
        ? `Undo: Phase ${last.at.stage} ${last.at.day}`
        : `Undo: ${last.kind}`;

  const next = recomputeStore({
    ...state,
    log: state.log.slice(0, cutIdx),
    auditLog: appendAudit(state.auditLog, 'undo', undoLabel, removed),
    activePromptKey: preApplyKey,
    selectedTargetIds: restoredTargets,
    selectedLynchIds: [],
    undoPreApplyPromptKey: preApplyKey,
    infoRoleId: null,
    lastNotice: preApplyKey
      ? 'Schritt geöffnet — erneut ↩ Undo leert Auswahl.'
      : 'Letzte Eingabe rückgängig gemacht.',
  });

  if (
    preApplyKey &&
    next.evaluation.reactivePrompts.length === 0 &&
    !next.scheduledPrompts.some((p) => `${p.promptId}:${p.actorId}` === preApplyKey)
  ) {
    return {
      ...next,
      selectedTargetIds: [],
      undoPreApplyPromptKey: null,
    };
  }

  return next;
}

export function isFactDeletableInLog(fact: GroundFact): boolean {
  return (
    fact.kind === 'ActionLogged' ||
    fact.kind === 'Lynched' ||
    fact.kind === 'DMOverride' ||
    fact.kind === 'RoleAssigned' ||
    fact.kind === 'RoleRemoved'
  );
}

export function deleteFactById(state: StoreState, factId: string): StoreState {
  const idx = state.log.findIndex((f) => f.id === factId);
  if (idx < 0) return state;
  const target = state.log[idx]!;
  if (!isFactDeletableInLog(target)) {
    return {
      ...state,
      lastNotice: 'Struktur-Einträge (Plätze/Phasen) bitte im Sitzplan oder über ↩ Undo ändern.',
    };
  }

  const removeIndices = new Set<number>([idx]);
  if (target.kind === 'ActionLogged' && target.actorId === '__assign__') {
    const assignedTargets = new Set(target.targetIds);
    for (let i = idx - 1; i >= 0; i -= 1) {
      const prev = state.log[i]!;
      if (prev.kind === 'RoleAssigned' && assignedTargets.has(prev.playerId)) {
        removeIndices.add(i);
      } else {
        break;
      }
    }
  }

  const deletedFacts = state.log.filter((_, i) => removeIndices.has(i));
  return recomputeStore({
    ...state,
    log: state.log.filter((_, i) => !removeIndices.has(i)),
    auditLog: appendAudit(
      state.auditLog,
      'delete',
      `Log-Eintrag gelöscht: ${target.kind}${target.kind === 'ActionLogged' ? ` (${target.effectType})` : ''}`,
      deletedFacts,
    ),
    activePromptKey: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    lastNotice: 'Protokoll-Eintrag entfernt & Spielzustand neu berechnet.',
  });
}

export function updateHouseRules(state: StoreState, source: string): StoreState {
  const ir = loadBuiltinProgram(source, state.seerMode);
  return recomputeStore({
    ...state,
    customHouseRules: source,
    ir,
    lastNotice:
      ir.errors.length === 0 && ir.ambiguities.length === 0
        ? 'Hausregeln kompiliert (0 Fehler, 0 Konflikte).'
        : `Hausregeln: ${ir.errors.length} Fehler, ${ir.ambiguities.length} Konflikte.`,
  });
}
