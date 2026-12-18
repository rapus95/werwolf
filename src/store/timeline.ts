import type { CompiledProgram, PhaseTime, PromptDef, WhereExpr } from '../dsl/ir.ts';
import { evaluateWithCache } from '../engine/cache.ts';
import { evaluateLog } from '../engine/evaluator.ts';
import { computePhasePrompts } from '../engine/scheduler.ts';
import type { EvaluationResult, GroundFact, ScheduledPrompt } from '../engine/types.ts';
import {
  getPlayerDisplayName,
  isFactDeletableInLog,
  type StoreState,
} from './gameStore.ts';

export type TimelineNodeKind = 'phase' | 'assign' | 'action' | 'lynch' | 'override' | 'open';

export type TimelineNode = {
  readonly id: string;
  readonly kind: TimelineNodeKind;
  readonly factId?: string;
  readonly promptKey?: string;
  readonly icon: string;
  readonly shortLabel: string;
  readonly title: string;
  readonly status: 'done' | 'active' | 'future';
  readonly isTimeTravelSelected: boolean;
  readonly isAfterTimeTravel: boolean;
  readonly hasConflict: boolean;
  readonly badge?: string;
};

export type TimeTravelContext = {
  readonly fact: GroundFact;
  readonly factIndex: number;
  readonly blockStartIndex: number;
  readonly evalBefore: EvaluationResult;
  readonly evalAfter: EvaluationResult;
  readonly editable: boolean;
  readonly deletable: boolean;
  readonly hasConflict: boolean;
  readonly allowedTargetIds: readonly string[];
  readonly minTargets: number;
  readonly maxTargets: number;
  readonly title: string;
  readonly icon: string;
  readonly roleId?: string;
  readonly assignRoles?: readonly string[];
  readonly editHint: string;
  readonly conflictDetail?: string;
  readonly suggestedActorId?: string;
};

const STAGE_ICON: Readonly<Record<string, string>> = {
  Night: '🌙',
  Dawn: '🌅',
  Day: '☀️',
  Vote: '⚖️',
  Nightfall: '🌆',
};

const STAGE_NAME: Readonly<Record<string, string>> = {
  Night: 'Nacht',
  Dawn: 'Morgengrauen',
  Day: 'Tag',
  Vote: 'Abstimmung',
  Nightfall: 'Abenddämmerung',
};

export function findAssignBlockStart(log: readonly GroundFact[], assignIdx: number): number {
  const fact = log[assignIdx];
  if (!fact || fact.kind !== 'ActionLogged' || fact.actorId !== '__assign__') {
    return assignIdx;
  }
  const assignedTargets = new Set(fact.targetIds);
  let start = assignIdx;
  while (start > 0) {
    const prev = log[start - 1]!;
    if (prev.kind === 'RoleAssigned' && assignedTargets.has(prev.playerId)) {
      start -= 1;
    } else {
      break;
    }
  }
  return start;
}

function getPromptMetaForFact(
  logPrefix: readonly GroundFact[],
  evalBefore: EvaluationResult,
  fact: GroundFact,
  state: {
    readonly ir: CompiledProgram;
    readonly callDeadRoles: boolean;
    readonly wakeOrder: readonly string[];
    readonly setupDeck: readonly { readonly id: string; readonly roles: readonly string[]; readonly count: number }[];
  },
): { readonly scheduled: ScheduledPrompt | null; readonly promptDef: PromptDef | null } {
  if (fact.kind !== 'ActionLogged') {
    return { scheduled: null, promptDef: null };
  }
  const reactiveMatch = evalBefore.reactivePrompts.find(
    (p) => p.promptId === fact.promptId && p.actorId === fact.actorId,
  );
  if (reactiveMatch) {
    return { scheduled: reactiveMatch, promptDef: reactiveMatch.prompt };
  }
  const scheduled = computePhasePrompts(logPrefix, state.ir, evalBefore, {
    callDeadRoles: state.callDeadRoles,
    wakeOrder: state.wakeOrder,
    setupDeck: state.setupDeck,
  });
  const match = scheduled.find((p) => {
    if (p.promptId !== fact.promptId) return false;
    if (fact.actorId === '__assign__' || fact.actorId === '__dead__' || fact.actorId === '__reveal__') {
      return p.actorId === fact.actorId;
    }
    if (p.prompt.scope.kind === 'group') return true;
    return p.actorId === fact.actorId;
  });
  if (match) {
    return { scheduled: match, promptDef: match.prompt };
  }
  for (const role of Object.values(state.ir.roles)) {
    const def = role.prompts.find((pr) => pr.id === fact.promptId);
    if (def) return { scheduled: null, promptDef: def };
  }
  return { scheduled: null, promptDef: null };
}

function isGroupPromptInProgram(ir: CompiledProgram, promptId: string): boolean {
  for (const role of Object.values(ir.roles)) {
    const pr = role.prompts.find((p) => p.id === promptId);
    if (pr) return pr.scope.kind === 'group';
  }
  return false;
}

export function roleOwnsPromptOrDrug(
  roleId: string,
  promptId: string,
  ir: CompiledProgram,
): boolean {
  if (promptId === `on_drug:${roleId}` || promptId.startsWith(`on_drug:${roleId}:`)) {
    return true;
  }
  return Boolean(ir.roles[roleId]?.prompts.some((p) => p.id === promptId));
}

function whereForbidsSelf(expr: WhereExpr | undefined): boolean {
  if (!expr) return false;
  if (expr.kind === 'not' && expr.inner.kind === 'atom' && expr.inner.name === 'self') {
    return true;
  }
  if (expr.kind === 'and') {
    return whereForbidsSelf(expr.left) || whereForbidsSelf(expr.right);
  }
  return false;
}

function findPromptDefById(ir: CompiledProgram, promptId: string): PromptDef | null {
  for (const role of Object.values(ir.roles)) {
    const pr = role.prompts.find((p) => p.id === promptId);
    if (pr) return pr;
  }
  return null;
}

export function detectCausalConflicts(
  log: readonly GroundFact[],
  ir: CompiledProgram,
  cache?: Parameters<typeof evaluateWithCache>[2],
): ReadonlySet<string> {
  const conflicts = new Set<string>();
  const firstPhaseIdx = log.findIndex((f) => f.kind === 'PhaseReached');
  if (firstPhaseIdx < 0) return conflicts;

  for (let i = firstPhaseIdx; i < log.length; i += 1) {
    const fact = log[i]!;
    if (fact.kind === 'ActionLogged') {
      if (fact.actorId.startsWith('__') || fact.skipped) continue;
      const prefix = log.slice(0, i);
      const evalBefore = cache ? evaluateWithCache(prefix, ir, cache) : evaluateLog(prefix, ir);
      const actor = evalBefore.players.find((p) => p.playerId === fact.actorId);
      const isGroup = isGroupPromptInProgram(ir, fact.promptId);

      if (isGroup) {
        const anyLivingHolder = evalBefore.players.some(
          (p) => p.alive && p.roles.some((r) => roleOwnsPromptOrDrug(r, fact.promptId, ir)),
        );
        if (!anyLivingHolder) {
          conflicts.add(fact.id);
          continue;
        }
      } else {
        if (!actor || !actor.alive) {
          conflicts.add(fact.id);
          continue;
        }
        if (fact.promptId.startsWith('on_drug:') && actor.druggedDay !== fact.at.day) {
          conflicts.add(fact.id);
          continue;
        }
        if (!actor.roles.some((r) => roleOwnsPromptOrDrug(r, fact.promptId, ir))) {
          conflicts.add(fact.id);
          continue;
        }
      }

      if (fact.targetIds.length > 0) {
        for (const tId of fact.targetIds) {
          const target = evalBefore.players.find((p) => p.playerId === tId);
          if (!target || !target.alive) {
            conflicts.add(fact.id);
            break;
          }
        }
        if (!isGroup && !conflicts.has(fact.id) && fact.targetIds.includes(fact.actorId)) {
          const pDef = findPromptDefById(ir, fact.promptId);
          if (whereForbidsSelf(pDef?.select.where)) {
            conflicts.add(fact.id);
          }
        }
      }
    } else if (fact.kind === 'Lynched') {
      const prefix = log.slice(0, i);
      const evalBefore = cache ? evaluateWithCache(prefix, ir, cache) : evaluateLog(prefix, ir);
      const target = evalBefore.players.find((p) => p.playerId === fact.targetId);
      if (!target || !target.alive) {
        conflicts.add(fact.id);
      }
    }
  }
  return conflicts;
}

function formatTargetCompact(
  players: readonly { readonly playerId: string; readonly name: string }[],
  targetIds: readonly string[],
  skipped?: boolean,
  sep = ',',
): string {
  if (skipped || targetIds.length === 0) return '⏭';
  return targetIds
    .map((id) => {
      const idx = players.findIndex((p) => p.playerId === id);
      return idx >= 0 ? `#${idx + 1}` : getPlayerDisplayName(players, id).slice(0, 3);
    })
    .join(sep);
}

function getRoleIconForAction(
  ir: CompiledProgram,
  players: readonly { readonly playerId: string; readonly roles: readonly string[] }[],
  fact: GroundFact & { kind: 'ActionLogged' },
  setupDeck: readonly { readonly id: string; readonly roles: readonly string[] }[],
): { readonly icon: string; readonly title: string } {
  if (fact.actorId === '__assign__') {
    const slotId = fact.promptId.replace(/^(auto_)?assign:/, '');
    const slot = setupDeck.find((s) => s.id === slotId);
    const firstRole = slot?.roles[0];
    const icon = (firstRole ? ir.roles[firstRole]?.icon : undefined) ?? '🎭';
    const label = slot ? slot.roles.join(' + ') : slotId;
    return { icon, title: `Assign: ${label}` };
  }
  if (fact.actorId === '__dead__') {
    const rId = fact.promptId.replace(/^bluff_/, '');
    return { icon: ir.roles[rId]?.icon ?? '🎭', title: `${rId} (tot — Schein)` };
  }
  if (fact.actorId === '__reveal__') {
    const rId = fact.promptId.replace(/^reveal_/, '');
    return { icon: ir.roles[rId]?.icon ?? '👁️', title: `${rId} (N1)` };
  }
  if (fact.promptId.startsWith('on_drug:')) {
    const parts = fact.promptId.split(':');
    const rId = parts[1] ?? '';
    return { icon: ir.roles[rId]?.icon ?? '💊', title: `${rId} (Drogen)` };
  }
  const actor = players.find((p) => p.playerId === fact.actorId);
  for (const rId of actor?.roles ?? []) {
    const role = ir.roles[rId];
    const pr = role?.prompts.find((p) => p.id === fact.promptId);
    if (pr) return { icon: role!.icon, title: `${role!.name}: ${pr.label}` };
  }
  for (const role of Object.values(ir.roles)) {
    const pr = role.prompts.find((p) => p.id === fact.promptId);
    if (pr) return { icon: role.icon, title: `${role.name}: ${pr.label}` };
  }
  return { icon: '•', title: fact.effectType || fact.promptId };
}

export function buildTimelineNodes(state: StoreState): readonly TimelineNode[] {
  const { log, ir, evaluation, setupDeck, scheduledPrompts, activePromptKey, timeTravelFactId } =
    state;
  const players = evaluation.players;
  const firstPhaseIdx = log.findIndex((f) => f.kind === 'PhaseReached');
  if (firstPhaseIdx < 0) return [];

  const conflicts = detectCausalConflicts(log, ir, state.cache);
  const ttIndex = timeTravelFactId ? log.findIndex((f) => f.id === timeTravelFactId) : -1;
  const nodes: TimelineNode[] = [];

  for (let i = firstPhaseIdx; i < log.length; i += 1) {
    const f = log[i]!;
    const isSelected = timeTravelFactId === f.id;
    const isAfterTT = ttIndex >= 0 && i > ttIndex;

    if (f.kind === 'PhaseReached') {
      const nextFact = log[i + 1];
      if (
        f.at.stage === 'Nightfall' &&
        nextFact?.kind === 'PhaseReached' &&
        nextFact.at.stage === 'Night' &&
        nextFact.at.day === f.at.day + 1
      ) {
        continue;
      }
      const pIcon = STAGE_ICON[f.at.stage] ?? '•';
      const pName = STAGE_NAME[f.at.stage] ?? f.at.stage;
      nodes.push({
        id: f.id,
        kind: 'phase',
        factId: f.id,
        icon: pIcon,
        shortLabel: `${f.at.day}`,
        title: `${pName} ${f.at.day}`,
        status: 'done',
        isTimeTravelSelected: isSelected,
        isAfterTimeTravel: isAfterTT,
        hasConflict: false,
      });
    } else if (f.kind === 'ActionLogged') {
      const meta = getRoleIconForAction(ir, players, f, setupDeck);
      const isTargetMove = f.emits.some((e) => e.kind === 'move' && e.subject === 'target');
      const targetCompact = formatTargetCompact(
        players,
        f.targetIds,
        f.skipped,
        isTargetMove ? '→' : ',',
      );
      const targetNames = f.skipped
        ? 'übersprungen'
        : f.targetIds
            .map((id) => getPlayerDisplayName(players, id))
            .join(isTargetMove ? ' → ' : ', ');
      const badge =
        f.actorId === '__assign__'
          ? '+'
          : f.actorId === '__dead__'
            ? '💀'
            : f.promptId.startsWith('on_drug:')
              ? '💊'
              : undefined;
      nodes.push({
        id: f.id,
        kind: f.actorId === '__assign__' ? 'assign' : 'action',
        factId: f.id,
        promptKey: `${f.promptId}:${f.actorId}`,
        icon: meta.icon,
        shortLabel: targetCompact,
        title: `${meta.title} → ${targetNames}`,
        status: 'done',
        isTimeTravelSelected: isSelected,
        isAfterTimeTravel: isAfterTT,
        hasConflict: conflicts.has(f.id),
        badge,
      });
    } else if (f.kind === 'Lynched') {
      const tShort = formatTargetCompact(players, [f.targetId], false);
      const tName = getPlayerDisplayName(players, f.targetId);
      nodes.push({
        id: f.id,
        kind: 'lynch',
        factId: f.id,
        icon: '🪓',
        shortLabel: tShort,
        title: `Abstimmung → ${tName}`,
        status: 'done',
        isTimeTravelSelected: isSelected,
        isAfterTimeTravel: isAfterTT,
        hasConflict: conflicts.has(f.id),
      });
    } else if (f.kind === 'DMOverride') {
      const tShort = formatTargetCompact(players, [f.targetId], false);
      const tName = getPlayerDisplayName(players, f.targetId);
      nodes.push({
        id: f.id,
        kind: 'override',
        factId: f.id,
        icon: '⚡',
        shortLabel: tShort,
        title: `Eingriff (${f.action}) → ${tName}`,
        status: 'done',
        isTimeTravelSelected: isSelected,
        isAfterTimeTravel: isAfterTT,
        hasConflict: false,
      });
    }
  }

  const openPrompts: ScheduledPrompt[] = [
    ...evaluation.reactivePrompts,
    ...scheduledPrompts.filter((sp) => !sp.completed),
  ];
  const activeKey =
    evaluation.reactivePrompts.length > 0
      ? `${evaluation.reactivePrompts[0]!.promptId}:${evaluation.reactivePrompts[0]!.actorId}`
      : activePromptKey ??
        (openPrompts[0] ? `${openPrompts[0].promptId}:${openPrompts[0].actorId}` : null);

  openPrompts.forEach((sp, idx) => {
    const pKey = `${sp.promptId}:${sp.actorId}`;
    const isActive = !timeTravelFactId && (activeKey === pKey || (!activeKey && idx === 0));
    const roleIcon = sp.isRevealOnly
      ? ir.roles[sp.roleId]?.icon ?? '👁️'
      : ir.roles[sp.roleId]?.icon ?? '🎭';
    const badge = sp.isRoleAssign
      ? '+'
      : sp.isDeadBluff
        ? '💀'
        : sp.promptId.startsWith('on_drug:')
          ? '💊'
          : undefined;
    nodes.push({
      id: `open:${pKey}`,
      kind: 'open',
      promptKey: pKey,
      icon: roleIcon,
      shortLabel: sp.isRoleAssign ? '?' : '•',
      title: sp.prompt.label,
      status: isActive ? 'active' : 'future',
      isTimeTravelSelected: false,
      isAfterTimeTravel: timeTravelFactId !== null,
      hasConflict: false,
      badge,
    });
  });

  return nodes;
}

export function phaseBeforeOrEqual(a: PhaseTime, b: PhaseTime): boolean {
  const order: Readonly<Record<PhaseTime['stage'], number>> = {
    Night: 0,
    Dawn: 1,
    Day: 2,
    Vote: 3,
    Nightfall: 4,
  };
  if (a.day !== b.day) return a.day < b.day;
  return order[a.stage] <= order[b.stage];
}

export function getTimeTravelContext(state: StoreState): TimeTravelContext | null {
  if (!state.timeTravelFactId) return null;
  const idx = state.log.findIndex((f) => f.id === state.timeTravelFactId);
  if (idx < 0) return null;
  const fact = state.log[idx]!;
  const blockStartIndex =
    fact.kind === 'ActionLogged' && fact.actorId === '__assign__'
      ? findAssignBlockStart(state.log, idx)
      : idx;

  const prefixBefore = state.log.slice(0, blockStartIndex);
  const evalBefore = evaluateWithCache(prefixBefore, state.ir, state.cache);
  const evalAfter = evaluateWithCache(state.log.slice(0, idx + 1), state.ir, state.cache);
  const conflicts = detectCausalConflicts(state.log, state.ir, state.cache);
  const deletable = isFactDeletableInLog(fact);
  const hasConflict = conflicts.has(fact.id);

  if (fact.kind === 'ActionLogged') {
    const isBluffOrReveal = fact.actorId === '__dead__' || fact.actorId === '__reveal__';
    const meta = getRoleIconForAction(state.ir, evalAfter.players, fact, state.setupDeck);
    const { scheduled, promptDef } = getPromptMetaForFact(prefixBefore, evalBefore, fact, {
      ir: state.ir,
      callDeadRoles: state.callDeadRoles,
      wakeOrder: state.wakeOrder,
      setupDeck: state.setupDeck,
    });

    const isAssign = fact.actorId === '__assign__';
    const slotId = isAssign ? fact.promptId.replace(/^assign:/, '') : undefined;
    const slot = slotId ? state.setupDeck.find((s) => s.id === slotId) : undefined;
    const allowedTargetIds = scheduled
      ? scheduled.allowedTargetIds
      : isAssign
        ? evalBefore.players
            .filter((p) => p.alive && (p.roles.length === 0 || fact.targetIds.includes(p.playerId)))
            .map((p) => p.playerId)
        : evalBefore.players.filter((p) => p.alive).map((p) => p.playerId);

    const editable =
      !isBluffOrReveal && (Boolean(scheduled) || isAssign || (!hasConflict && Boolean(promptDef)));

    const roleId = isAssign
      ? slot?.roles[0]
      : fact.promptId.startsWith('on_drug:')
        ? fact.promptId.split(':')[1]
        : evalAfter.players
            .find((p) => p.playerId === fact.actorId)
            ?.roles.find((r) => roleOwnsPromptOrDrug(r, fact.promptId, state.ir));

    let conflictDetail: string | undefined;
    let suggestedActorId: string | undefined;
    if (hasConflict && !fact.actorId.startsWith('__')) {
      const actorBefore = evalBefore.players.find((p) => p.playerId === fact.actorId);
      const actorName = getPlayerDisplayName(evalAfter.players, fact.actorId);
      const isGroup = isGroupPromptInProgram(state.ir, fact.promptId);
      if (!isGroup && (!actorBefore || !actorBefore.alive)) {
        conflictDetail = `Akteur ${actorName} lebt zu diesem Zeitpunkt nicht mehr.`;
      } else if (
        !isGroup &&
        fact.promptId.startsWith('on_drug:') &&
        actorBefore &&
        actorBefore.druggedDay !== fact.at.day
      ) {
        conflictDetail = `${actorName} ist an Tag ${fact.at.day} nicht auf Drogen.`;
      } else if (
        !isGroup &&
        actorBefore &&
        !actorBefore.roles.some((r) => roleOwnsPromptOrDrug(r, fact.promptId, state.ir))
      ) {
        const candidates = evalBefore.players.filter(
          (p) =>
            p.alive &&
            p.playerId !== fact.actorId &&
            p.roles.some((r) => roleOwnsPromptOrDrug(r, fact.promptId, state.ir)),
        );
        conflictDetail = `${actorName} besitzt diese Rolle zu diesem Zeitpunkt nicht.`;
        if (candidates.length === 1) {
          suggestedActorId = candidates[0]!.playerId;
        }
      } else if (!isGroup && fact.targetIds.includes(fact.actorId)) {
        conflictDetail = `${actorName} kann sich bei dieser Aktion nicht selbst wählen.`;
      } else if (fact.targetIds.some((tId) => !evalBefore.players.find((p) => p.playerId === tId)?.alive)) {
        conflictDetail = 'Mindestens ein gewähltes Ziel ist zu diesem Zeitpunkt bereits tot.';
      }
    }

    const editHint = isAssign
      ? `Rollen-Zuweisung ändern (${slot ? slot.roles.join(' + ') : meta.title}): Wer hat diese Rolle wirklich? Folge-Aktionen werden automatisch mitverschoben.`
      : isBluffOrReveal
        ? 'Dieser Aufruf hat keine wählbaren Ziele.'
        : `Aktion von ${getPlayerDisplayName(evalAfter.players, fact.actorId)} ändern: Ziel(e) für „${meta.title}“ neu wählen.`;

    return {
      fact,
      factIndex: idx,
      blockStartIndex,
      evalBefore,
      evalAfter,
      editable,
      deletable,
      hasConflict,
      allowedTargetIds,
      minTargets: scheduled ? scheduled.prompt.select.min : promptDef?.select.min ?? 1,
      maxTargets: scheduled ? scheduled.prompt.select.max : slot?.count ?? promptDef?.select.max ?? 1,
      title: meta.title,
      icon: meta.icon,
      roleId,
      assignRoles: slot?.roles,
      editHint,
      conflictDetail,
      suggestedActorId,
    };
  }

  if (fact.kind === 'Lynched') {
    const hasAnyAssigned = evalBefore.players.some((p) => p.roles.length > 0);
    return {
      fact,
      factIndex: idx,
      blockStartIndex,
      evalBefore,
      evalAfter,
      editable: !hasConflict,
      deletable,
      hasConflict,
      allowedTargetIds: evalBefore.players
        .filter((p) => p.alive && (!hasAnyAssigned || p.roles.length > 0))
        .map((p) => p.playerId),
      minTargets: 1,
      maxTargets: 1,
      title: `Abstimmung (Tag ${fact.at.day})`,
      icon: '🪓',
      editHint: `Abstimmung ändern: Wer wurde an Tag ${fact.at.day} gehängt?`,
      ...(hasConflict
        ? { conflictDetail: 'Die gewählte Person lebt zu diesem Zeitpunkt nicht mehr.' }
        : {}),
    };
  }

  if (fact.kind === 'PhaseReached') {
    return {
      fact,
      factIndex: idx,
      blockStartIndex,
      evalBefore,
      evalAfter,
      editable: false,
      deletable: false,
      hasConflict: false,
      allowedTargetIds: [],
      minTargets: 0,
      maxTargets: 0,
      title: `${STAGE_NAME[fact.at.stage] ?? fact.at.stage} ${fact.at.day}`,
      icon: STAGE_ICON[fact.at.stage] ?? '•',
      editHint: 'Phasenübergang (kann hier nur als Startpunkt für „Ab hier neu“ genutzt werden).',
    };
  }

  if (fact.kind === 'DMOverride') {
    const tName = getPlayerDisplayName(evalAfter.players, fact.targetId);
    return {
      fact,
      factIndex: idx,
      blockStartIndex,
      evalBefore,
      evalAfter,
      editable: false,
      deletable,
      hasConflict: false,
      allowedTargetIds: [],
      minTargets: 0,
      maxTargets: 0,
      title: `Eingriff (${fact.action}) → ${tName}`,
      icon: '⚡',
      editHint: 'Manueller Spielleiter-Eingriff (kann gelöscht oder als Startpunkt genutzt werden).',
    };
  }

  return {
    fact,
    factIndex: idx,
    blockStartIndex,
    evalBefore,
    evalAfter,
    editable: false,
    deletable,
    hasConflict: false,
    allowedTargetIds: [],
    minTargets: 0,
    maxTargets: 0,
    title: fact.kind,
    icon: '•',
    editHint: '',
  };
}
