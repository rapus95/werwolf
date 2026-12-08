import { loadBuiltinProgram } from '../dsl/compiler.ts';
import type { CompiledProgram, PhaseTime } from '../dsl/ir.ts';
import { createEvaluationCache, evaluateWithCache, type EvaluationCache } from '../engine/cache.ts';
import { formatEmitsSummary } from '../engine/datalog.ts';
import { computePhasePrompts, nextPhaseTime } from '../engine/scheduler.ts';
import type { EvaluationResult, GroundFact, ScheduledPrompt } from '../engine/types.ts';
import type { PersistedConfig } from '../storage/idb.ts';

export type AppTab = 'circle' | 'log' | 'dsl';
export type SetupStep = 'deck' | 'seats';
export type DmView = 'deck' | 'seats' | 'play';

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
};

export type DeckSlot = {
  readonly id: string;
  readonly roles: readonly string[];
  readonly count: number;
};

export type StoreState = {
  readonly log: readonly GroundFact[];
  readonly customHouseRules: string;
  readonly setupDeck: readonly DeckSlot[];
  readonly wakeOrder: readonly string[];
  readonly callDeadRoles: boolean;
  readonly sinkInactiveRoles: boolean;
  readonly setupStep: SetupStep;
  readonly activeView: DmView;
  readonly roomLayout: RoomLayout;
  readonly selectedGroupId: string | null;
  readonly ir: CompiledProgram;
  readonly cache: EvaluationCache;
  readonly evaluation: EvaluationResult;
  readonly scheduledPrompts: readonly ScheduledPrompt[];
  readonly activePromptKey: string | null;
  readonly selectedTargetIds: readonly string[];
  readonly selectedLynchIds: readonly string[];
  readonly inspectedPlayerId: string | null;
  readonly selectedSetupPlayerId: string | null;
  readonly activeTab: AppTab;
  readonly lastNotice: string | null;
};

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
      result[seatId] = {
        x: Math.round(g.x + localX * cos),
        y: Math.round(g.y + localX * sin),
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

  if (!layout.customPositioned && cleanedGroups.every((g) => g.seatIds.length === 1)) {
    return {
      groups: players.map((p, idx) => ({
        id: `grp_${p.playerId}`,
        seatIds: [p.playerId],
        ...computeCircleSeatPos(idx, players.length),
        rotation: 0,
      })),
      customPositioned: false,
    };
  }

  const missing = players.filter((p) => !seen.has(p.playerId));
  if (missing.length === 0) {
    return cleanedGroups.length === layout.groups.length
      ? { groups: cleanedGroups, customPositioned: layout.customPositioned }
      : { groups: cleanedGroups, customPositioned: layout.customPositioned };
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
  const scheduledPrompts = computePhasePrompts(state.log, state.ir, evaluation, {
    callDeadRoles: state.callDeadRoles,
    wakeOrder: state.wakeOrder,
    setupDeck: state.setupDeck,
  });

  const roomLayout = syncRoomLayout(state.roomLayout, evaluation.players);
  const selectedGroupExists =
    state.selectedGroupId !== null &&
    roomLayout.groups.some((g) => g.id === state.selectedGroupId && g.seatIds.length >= 2);

  let activePromptKey = state.activePromptKey;
  const stillExists = scheduledPrompts.some(
    (p) => `${p.promptId}:${p.actorId}` === activePromptKey,
  );
  if (!stillExists) {
    const firstOpen = scheduledPrompts.find((p) => !p.completed) ?? scheduledPrompts[0];
    activePromptKey = firstOpen ? `${firstOpen.promptId}:${firstOpen.actorId}` : null;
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
    };
  }
  return { groups: [], customPositioned: false };
}

export function createInitialStore(
  initialLog: readonly GroundFact[] = [],
  customHouseRules = '',
  configOrDeck?: readonly DeckSlot[] | PersistedConfig,
): StoreState {
  const ir = loadBuiltinProgram(customHouseRules);
  const cache = createEvaluationCache();
  const config: PersistedConfig = Array.isArray(configOrDeck)
    ? { setupDeck: configOrDeck }
    : ((configOrDeck as PersistedConfig | undefined) ?? {});

  const rawDeck = config.setupDeck ?? [];
  const validDeck = rawDeck.filter(
    (slot) => slot.roles.length > 0 && slot.roles.every((r) => Boolean(ir.roles[r])),
  );
  const fullDeck = ensureAllBaseRolesInDeck(
    ir,
    validDeck.length > 0 ? validDeck : buildDefaultCatalogDeck(ir),
  );
  const wakeOrder = deriveWakeOrderFromDeck(ir, fullDeck);
  const evaluation = evaluateWithCache(initialLog, ir, cache);
  const hasStarted = evaluation.currentPhase.day > 0;
  const restoredView: DmView =
    config.activeView ?? (hasStarted ? 'play' : (config.setupStep ?? 'seats'));
  const restoredRoomLayout = syncRoomLayout(
    migratePersistedRoomLayout(config.roomLayout),
    evaluation.players,
  );

  const base: StoreState = {
    log: initialLog,
    customHouseRules,
    setupDeck: fullDeck,
    wakeOrder,
    callDeadRoles: config.callDeadRoles ?? true,
    sinkInactiveRoles: config.sinkInactiveRoles ?? false,
    setupStep: restoredView === 'deck' ? 'deck' : 'seats',
    activeView: restoredView,
    roomLayout: restoredRoomLayout,
    selectedGroupId: null,
    ir,
    cache,
    evaluation,
    scheduledPrompts: [],
    activePromptKey: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    inspectedPlayerId: null,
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
  const cleared = buildDefaultCatalogDeck(state.ir);
  return recomputeStore({
    ...state,
    setupDeck: cleared,
    wakeOrder: [],
    lastNotice: 'Kartendeck geleert (alle Rollen auf 0×).',
  });
}

export function loadFreiburgDeckPreset(state: StoreState): StoreState {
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
  return recomputeStore({
    ...state,
    setupDeck: fullDeck,
    wakeOrder,
    lastNotice: 'Freiburg-Kartendeck geladen (inkl. Gerber+Amor Kombi).',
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

export function removePlayer(state: StoreState, playerId: string): StoreState {
  const filtered = state.log.filter((f) => {
    if ((f.kind === 'PlayerAdded' || f.kind === 'PlayerRenamed') && f.playerId === playerId) {
      return false;
    }
    if ((f.kind === 'RoleAssigned' || f.kind === 'RoleRemoved') && f.playerId === playerId) {
      return false;
    }
    return true;
  });
  return recomputeStore({
    ...state,
    log: filtered,
    selectedSetupPlayerId:
      state.selectedSetupPlayerId === playerId ? null : state.selectedSetupPlayerId,
    inspectedPlayerId: state.inspectedPlayerId === playerId ? null : state.inspectedPlayerId,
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
    nextLog = [...state.log.slice(0, -1), { ...last, name }];
  } else {
    const seq = nextSeq(state.log);
    nextLog = [
      ...state.log,
      {
        id: makeFactId(seq),
        seq,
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
    roomLayout: {
      groups: nextGroups,
      customPositioned: true,
    },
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
    const nextGroups = state.roomLayout.groups.map((g) =>
      g.id === sourceGroup.id ? { ...g, x: cx, y: cy, rotation: 0 } : g,
    );
    return {
      ...state,
      roomLayout: { groups: nextGroups, customPositioned: true },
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
    roomLayout: { groups: nextGroups, customPositioned: true },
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
  return {
    ...state,
    roomLayout: {
      groups: state.roomLayout.groups.map((g) =>
        g.id === groupId ? { ...g, x: cx, y: cy } : g,
      ),
      customPositioned: true,
    },
  };
}

export function setSeatGroupRotation(
  state: StoreState,
  groupId: string,
  degrees: number,
): StoreState {
  const norm = ((Math.round(degrees) % 360) + 360) % 360;
  return {
    ...state,
    roomLayout: {
      groups: state.roomLayout.groups.map((g) =>
        g.id === groupId ? { ...g, rotation: norm } : g,
      ),
      customPositioned: true,
    },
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
    roomLayout: { groups: nextGroups, customPositioned: true },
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
    roomLayout: { groups, customPositioned: false },
    selectedGroupId: null,
    lastNotice: 'Plätze wieder als Kreis angeordnet.',
  };
}

export function reorderSeats(state: StoreState, orderedIds: readonly string[]): StoreState {
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    kind: 'SeatsReordered',
    order: [...orderedIds],
  };
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    lastNotice: 'Sitzordnung aktualisiert.',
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
    selectedGroupId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    inspectedPlayerId: null,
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

export function resetGame(state: StoreState): StoreState {
  return recomputeStore({
    ...state,
    log: [],
    setupStep: 'seats',
    activeView: 'seats',
    roomLayout: { groups: [], customPositioned: false },
    selectedGroupId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    inspectedPlayerId: null,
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
    kind: 'PhaseReached',
    at: { day: 1, stage: 'Night' },
  };
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    activeView: 'play',
    selectedGroupId: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    activePromptKey: null,
    lastNotice: 'Nacht 1 gestartet.',
  });
}

export function advancePhase(state: StoreState): StoreState {
  if (state.evaluation.reactivePrompts.length > 0) {
    return {
      ...state,
      lastNotice: 'Bitte zuerst den reaktiven Prompt auflösen oder überspringen.',
    };
  }
  const next: PhaseTime = nextPhaseTime(state.evaluation.currentPhase);
  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    kind: 'PhaseReached',
    at: next,
  };
  return recomputeStore({
    ...state,
    log: [...state.log, fact],
    selectedTargetIds: [],
    selectedLynchIds: [],
    activePromptKey: null,
    lastNotice: `Phase gewechselt: ${next.stage} ${next.day}`,
  });
}

export function selectPrompt(state: StoreState, promptKey: string): StoreState {
  return {
    ...state,
    activePromptKey: promptKey,
    selectedTargetIds: [],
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

  if (prompt.isRoleAssign && prompt.assignRoles) {
    const targets = state.selectedTargetIds;
    if (targets.length < prompt.prompt.select.min) {
      return {
        ...state,
        lastNotice: `Bitte ${prompt.prompt.select.min} Platz/Plätze für ${prompt.assignRoles.join(' + ')} wählen.`,
      };
    }

    let seq = nextSeq(state.log);
    const newFacts: GroundFact[] = [];
    for (const playerId of targets) {
      const player = state.evaluation.players.find((p) => p.playerId === playerId);
      for (const roleId of prompt.assignRoles) {
        if (!player || !player.roles.includes(roleId)) {
          newFacts.push({
            id: makeFactId(seq),
            seq: seq++,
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
      kind: 'ActionLogged',
      at: state.evaluation.currentPhase,
      promptId: prompt.promptId,
      actorId: '__assign__',
      emits: [],
      effectType: 'RoleAssign',
      targetIds: [...targets],
      skipped: false,
    });

    const slotLabel = prompt.assignRoles.join(' + ');
    const targetLabels = targets.map((id) => getPlayerDisplayName(state.evaluation.players, id));
    const nextState = recomputeStore({
      ...state,
      log: [...state.log, ...newFacts],
      selectedTargetIds: [],
      lastNotice: `${slotLabel} → ${targetLabels.join(', ')}`,
    });

    const nextOpen = nextState.scheduledPrompts.find((p) => !p.completed);
    return {
      ...nextState,
      activePromptKey: nextOpen
        ? `${nextOpen.promptId}:${nextOpen.actorId}`
        : nextState.activePromptKey,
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

  const seq = nextSeq(state.log);
  const effectLabel = formatEmitsSummary(prompt.prompt.emits);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    kind: 'ActionLogged',
    at: state.evaluation.currentPhase,
    promptId: prompt.promptId,
    actorId: prompt.actorId,
    emits: prompt.prompt.emits,
    effectType: effectLabel,
    targetIds: [...targets],
    skipped: isEphemeral || targets.length === 0,
  };

  const nextState = recomputeStore({
    ...state,
    log: [...state.log, fact],
    selectedTargetIds: [],
    lastNotice: prompt.isDeadBluff
      ? `${prompt.roleId} (Schein-Aufruf) weiter.`
      : prompt.isRevealOnly
        ? `${prompt.roleId} gemerkt.`
        : `${effectLabel} geloggt.`,
  });

  const nextOpen = nextState.scheduledPrompts.find((p) => !p.completed);
  return {
    ...nextState,
    activePromptKey: nextOpen
      ? `${nextOpen.promptId}:${nextOpen.actorId}`
      : nextState.activePromptKey,
  };
}

export function commitSpatialDrop(
  state: StoreState,
  targetId: string,
  commitImmediately: boolean,
): StoreState {
  const prompt = getActivePrompt(state);
  if (!prompt || !prompt.allowedTargetIds.includes(targetId)) return state;
  if (commitImmediately) {
    const withSel: StoreState = { ...state, selectedTargetIds: [targetId] };
    return commitCurrentPrompt(withSel);
  }
  return toggleTargetSelection(state, targetId, prompt.prompt.select.max);
}

export function skipCurrentPrompt(state: StoreState): StoreState {
  const prompt = getActivePrompt(state);
  if (!prompt) return state;

  const seq = nextSeq(state.log);
  const effectLabel = formatEmitsSummary(prompt.prompt.emits);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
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
    lastNotice: `${prompt.prompt.label} übersprungen.`,
  });

  const nextOpen = nextState.scheduledPrompts.find((p) => !p.completed);
  return {
    ...nextState,
    activePromptKey: nextOpen
      ? `${nextOpen.promptId}:${nextOpen.actorId}`
      : nextState.activePromptKey,
  };
}

export function toggleLynchTarget(state: StoreState, targetId: string): StoreState {
  const cur = state.selectedLynchIds;
  if (cur.includes(targetId)) {
    return { ...state, selectedLynchIds: cur.filter((id) => id !== targetId) };
  }
  return { ...state, selectedLynchIds: [targetId] };
}

export function commitLynchVotes(state: StoreState, explicitTargets?: readonly string[]): StoreState {
  const targets = explicitTargets ?? state.selectedLynchIds;
  let seq = nextSeq(state.log);
  const at = state.evaluation.currentPhase;
  const factsToAdd: GroundFact[] = [];

  for (const tId of targets) {
    factsToAdd.push({
      id: makeFactId(seq),
      seq: seq++,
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
    const phaseSeq = nextSeq(withLynchLog);
    const phaseFact: GroundFact = {
      id: makeFactId(phaseSeq),
      seq: phaseSeq,
      kind: 'PhaseReached',
      at: { day: at.day, stage: 'PostVote' },
    };
    return recomputeStore({
      ...afterLynch,
      log: [...withLynchLog, phaseFact],
      selectedTargetIds: [],
      selectedLynchIds: [],
      lastNotice:
        targets.length > 0
          ? `${targets.join(', ')} gehängt → PostVote ${at.day}`
          : `Niemand gehängt → PostVote ${at.day}`,
    });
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

export function undoLastFact(state: StoreState): StoreState {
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
  return recomputeStore({
    ...state,
    log: state.log.slice(0, cutIdx),
    activePromptKey: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    lastNotice: 'Letzte Eingabe rückgängig gemacht.',
  });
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

  return recomputeStore({
    ...state,
    log: state.log.filter((_, i) => !removeIndices.has(i)),
    activePromptKey: null,
    selectedTargetIds: [],
    selectedLynchIds: [],
    lastNotice: 'Protokoll-Eintrag entfernt & Spielzustand neu berechnet.',
  });
}

export function updateHouseRules(state: StoreState, source: string): StoreState {
  const ir = loadBuiltinProgram(source);
  const cache = createEvaluationCache();
  return recomputeStore({
    ...state,
    customHouseRules: source,
    ir,
    cache,
    lastNotice:
      ir.errors.length === 0 && ir.ambiguities.length === 0
        ? 'Hausregeln kompiliert (0 Fehler, 0 Konflikte).'
        : `Hausregeln: ${ir.errors.length} Fehler, ${ir.ambiguities.length} Konflikte.`,
  });
}
