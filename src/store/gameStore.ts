import { loadBuiltinProgram } from '../dsl/compiler.ts';
import type { CompiledProgram, PhaseTime } from '../dsl/ir.ts';
import { createEvaluationCache, evaluateWithCache, type EvaluationCache } from '../engine/cache.ts';
import { computePhasePrompts, nextPhaseTime } from '../engine/scheduler.ts';
import type { EvaluationResult, GroundFact, ScheduledPrompt } from '../engine/types.ts';

export type AppTab = 'circle' | 'log' | 'dsl';

export type StoreState = {
  readonly log: readonly GroundFact[];
  readonly customHouseRules: string;
  readonly ir: CompiledProgram;
  readonly cache: EvaluationCache;
  readonly evaluation: EvaluationResult;
  readonly scheduledPrompts: readonly ScheduledPrompt[];
  readonly activePromptKey: string | null;
  readonly selectedTargetIds: readonly string[];
  readonly inspectedPlayerId: string | null;
  readonly selectedSetupPlayerId: string | null;
  readonly activeTab: AppTab;
  readonly lastNotice: string | null;
};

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
  const scheduledPrompts = computePhasePrompts(state.log, state.ir, evaluation);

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
    scheduledPrompts,
    activePromptKey,
  };
}

export function createInitialStore(
  initialLog: readonly GroundFact[] = [],
  customHouseRules = '',
): StoreState {
  const ir = loadBuiltinProgram(customHouseRules);
  const cache = createEvaluationCache();
  const base: StoreState = {
    log: initialLog,
    customHouseRules,
    ir,
    cache,
    evaluation: evaluateWithCache(initialLog, ir, cache),
    scheduledPrompts: [],
    activePromptKey: null,
    selectedTargetIds: [],
    inspectedPlayerId: null,
    selectedSetupPlayerId: null,
    activeTab: 'circle',
    lastNotice: null,
  };
  return recomputeStore(base);
}

export function addPlayer(state: StoreState, rawName: string): StoreState {
  const name = rawName.trim();
  if (!name) return state;

  // Unique playerId from name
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
    if (f.kind === 'PlayerAdded' && f.playerId === playerId) return false;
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
  const preset: readonly [string, readonly string[]][] = [
    ['Paulina', ['Dorfbewohner']],
    ['Sina', ['Dorfmatratze']],
    ['Zoe', ['Zuhaelter']],
    ['Vanessa', ['Vampir']],
    ['Lukas', ['Werwolf']],
    ['Sabrina', ['Hexe']],
    ['Ben', ['Beschuetzer']],
    ['Esther', ['Seher']],
    ['Jonas', ['Jaeger']],
  ];

  const facts: GroundFact[] = [];
  let seq = 1;
  preset.forEach(([name], idx) => {
    facts.push({
      id: `preset_${seq}`,
      seq: seq++,
      kind: 'PlayerAdded',
      playerId: name,
      name,
      seatIndex: idx,
    });
  });

  for (const [name, roles] of preset) {
    for (const roleId of roles) {
      facts.push({
        id: `preset_${seq}`,
        seq: seq++,
        kind: 'RoleAssigned',
        playerId: name,
        roleId,
      });
    }
  }

  return recomputeStore({
    ...state,
    log: facts,
    selectedSetupPlayerId: 'Paulina',
    inspectedPlayerId: null,
    selectedTargetIds: [],
    activePromptKey: null,
    lastNotice: 'Freiburger Beispielrunde (9 Personen) geladen.',
  });
}

export function resetGame(state: StoreState): StoreState {
  return recomputeStore({
    ...state,
    log: [],
    selectedTargetIds: [],
    inspectedPlayerId: null,
    selectedSetupPlayerId: null,
    activePromptKey: null,
    lastNotice: 'Runde zurückgesetzt.',
  });
}

export function startGame(state: StoreState): StoreState {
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
    selectedTargetIds: [],
    activePromptKey: null,
    lastNotice: 'Nacht 1 gestartet.',
  });
}

export function advancePhase(state: StoreState): StoreState {
  if (state.evaluation.reactivePrompts.length > 0) {
    return {
      ...state,
      lastNotice: 'Bitte zuerst den reaktiven Prompt (z. B. Jäger-Schuss) auflösen oder überspringen.',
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

  const targets = state.selectedTargetIds;
  if (targets.length < prompt.prompt.select.min) {
    return {
      ...state,
      lastNotice: `Mindestens ${prompt.prompt.select.min} Ziel(e) wählen.`,
    };
  }

  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    kind: 'ActionLogged',
    at: state.evaluation.currentPhase,
    promptId: prompt.promptId,
    actorId: prompt.actorId,
    effectType: prompt.prompt.emit,
    targetIds: [...targets],
    skipped: targets.length === 0,
  };

  const nextState = recomputeStore({
    ...state,
    log: [...state.log, fact],
    selectedTargetIds: [],
    lastNotice: `${prompt.prompt.emit} geloggt.`,
  });

  // Move selection to next uncompleted prompt in current phase
  const nextOpen = nextState.scheduledPrompts.find((p) => !p.completed);
  return {
    ...nextState,
    activePromptKey: nextOpen ? `${nextOpen.promptId}:${nextOpen.actorId}` : nextState.activePromptKey,
  };
}

export function skipCurrentPrompt(state: StoreState): StoreState {
  const prompt = getActivePrompt(state);
  if (!prompt) return state;

  const seq = nextSeq(state.log);
  const fact: GroundFact = {
    id: makeFactId(seq),
    seq,
    kind: 'ActionLogged',
    at: state.evaluation.currentPhase,
    promptId: prompt.promptId,
    actorId: prompt.actorId,
    effectType: prompt.prompt.emit,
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
    activePromptKey: nextOpen ? `${nextOpen.promptId}:${nextOpen.actorId}` : nextState.activePromptKey,
  };
}

export function logLynchVote(state: StoreState, targetId: string | null): StoreState {
  const seq = nextSeq(state.log);
  const at = state.evaluation.currentPhase;
  const factsToAdd: GroundFact[] = [];

  if (targetId) {
    factsToAdd.push({
      id: makeFactId(seq),
      seq,
      kind: 'Lynched',
      at,
      targetId,
    });
  }

  // Advance automatically to PostVote so delayed triggers (e.g. Vampir) fire cleanly
  const postSeq = seq + factsToAdd.length;
  factsToAdd.push({
    id: makeFactId(postSeq),
    seq: postSeq,
    kind: 'PhaseReached',
    at: { day: at.day, stage: 'PostVote' },
  });

  return recomputeStore({
    ...state,
    log: [...state.log, ...factsToAdd],
    selectedTargetIds: [],
    lastNotice: targetId
      ? `${targetId} gehängt → PostVote ${at.day}`
      : `Niemand gehängt → PostVote ${at.day}`,
  });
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
  return recomputeStore({
    ...state,
    log: state.log.slice(0, -1),
    selectedTargetIds: [],
    lastNotice: 'Letzte Eingabe rückgängig gemacht.',
  });
}

export function deleteFactById(state: StoreState, factId: string): StoreState {
  return recomputeStore({
    ...state,
    log: state.log.filter((f) => f.id !== factId),
    selectedTargetIds: [],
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
