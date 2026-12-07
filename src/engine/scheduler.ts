import type { CompiledProgram, PhaseTime, PromptDef, WhereExpr } from '../dsl/ir.ts';
import { dispatchMethod } from './dispatch.ts';
import { evaluateSpeculativeNight } from './evaluator.ts';
import type {
  EvaluationResult,
  GroundFact,
  PlayerRuntimeState,
  ScheduledPrompt,
} from './types.ts';

export type FilterContext = {
  readonly actorId: string;
  readonly candidate: PlayerRuntimeState;
  readonly lastTargetIds: readonly string[];
  readonly speculativeWolfVictims: readonly string[];
  readonly designatedWorkerId?: string;
};

export type SchedulerOptions = {
  readonly callDeadRoles?: boolean;
  readonly wakeOrder?: readonly string[];
};

export function nextPhaseTime(current: PhaseTime): PhaseTime {
  if (current.day <= 0) {
    return { day: 1, stage: 'Night' };
  }
  switch (current.stage) {
    case 'Night':
      return { day: current.day, stage: 'Junkie' };
    case 'Junkie':
      return { day: current.day, stage: 'Dawn' };
    case 'Dawn':
      return { day: current.day, stage: 'Day' };
    case 'Day':
      return { day: current.day, stage: 'Vote' };
    case 'Vote':
      return { day: current.day, stage: 'PostVote' };
    case 'PostVote':
      return { day: current.day + 1, stage: 'Night' };
  }
}

export function evaluateWhereExpr(expr: WhereExpr, ctx: FilterContext): boolean {
  switch (expr.kind) {
    case 'atom':
      if (expr.name === 'self') return ctx.candidate.playerId === ctx.actorId;
      if (expr.name === 'last_target') return ctx.lastTargetIds.includes(ctx.candidate.playerId);
      if (expr.name === 'designated_worker') {
        return ctx.candidate.playerId === ctx.designatedWorkerId;
      }
      return false;
    case 'call':
      if (expr.fn === 'has') return ctx.candidate.resolvedTraits.includes(expr.arg);
      if (expr.fn === 'has_tag') return ctx.candidate.tags.includes(expr.arg);
      if (expr.fn === 'pending') {
        if (expr.arg === 'WolfAttack') {
          return ctx.speculativeWolfVictims.includes(ctx.candidate.playerId);
        }
        return false;
      }
      return false;
    case 'not':
      return !evaluateWhereExpr(expr.inner, ctx);
    case 'and':
      return evaluateWhereExpr(expr.left, ctx) && evaluateWhereExpr(expr.right, ctx);
    case 'or':
      return evaluateWhereExpr(expr.left, ctx) || evaluateWhereExpr(expr.right, ctx);
  }
}

function getUnlockedDrugPromptIds(
  player: PlayerRuntimeState,
  day: number,
  log: readonly GroundFact[],
  ir: CompiledProgram,
): Set<string> {
  const unlocked = new Set<string>();
  const druggedThisNight = log.some(
    (f) =>
      f.kind === 'ActionLogged' &&
      f.at.day === day &&
      f.effectType === 'GiveDrugs' &&
      !f.skipped &&
      f.targetIds.includes(player.playerId),
  );
  if (!druggedThisNight) return unlocked;

  for (const roleId of player.roles) {
    const disp = dispatchMethod('on_drugs', [roleId, 'StandardDrug'], ir.rules, ir.types);
    if (!disp.ok) continue;
    if (disp.outcome.kind === 'GrantPrompt') {
      unlocked.add(disp.outcome.promptId);
    } else if (disp.outcome.kind === 'GrantPrompts') {
      disp.outcome.promptIds.forEach((id) => unlocked.add(id));
    }
  }
  return unlocked;
}

function isCadenceActive(
  prompt: PromptDef,
  day: number,
  log: readonly GroundFact[],
  player: PlayerRuntimeState,
  isGroup: boolean,
  ir: CompiledProgram,
): boolean {
  if (prompt.cadence.kind === 'on_drugs') {
    const unlocked = getUnlockedDrugPromptIds(player, day, log, ir);
    return unlocked.has(prompt.id);
  }

  if (prompt.cadence.kind === 'once') {
    if (day < prompt.cadence.from) return false;
    const usedEarlier = log.some(
      (f) =>
        f.kind === 'ActionLogged' &&
        f.promptId === prompt.id &&
        (isGroup || f.actorId === player.playerId) &&
        !f.skipped &&
        f.targetIds.length > 0 &&
        f.at.day < day,
    );
    return !usedEarlier;
  }

  const { interval, from } = prompt.cadence;
  if (day < from) return false;
  return (day - from) % interval === 0;
}

function isGuardSatisfied(prompt: PromptDef, actor: PlayerRuntimeState): boolean {
  if (prompt.guard === 'no_living_designated') {
    return actor.designatedWorkerId === undefined;
  }
  if (prompt.guard === 'has_living_designated') {
    return actor.designatedWorkerId !== undefined;
  }
  return true;
}

function getLastTargetIds(
  promptId: string,
  actorId: string,
  isGroup: boolean,
  currentDay: number,
  log: readonly GroundFact[],
): readonly string[] {
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const f = log[i]!;
    if (
      f.kind === 'ActionLogged' &&
      f.promptId === promptId &&
      (isGroup || f.actorId === actorId) &&
      !f.skipped &&
      f.targetIds.length > 0 &&
      f.at.day < currentDay
    ) {
      return f.targetIds;
    }
  }
  return [];
}

export function computePhasePrompts(
  log: readonly GroundFact[],
  ir: CompiledProgram,
  result: EvaluationResult,
  options?: SchedulerOptions,
): readonly ScheduledPrompt[] {
  const { stage, day } = result.currentPhase;
  if (stage !== 'Night' && stage !== 'Junkie' && stage !== 'Day') {
    return [];
  }

  const callDeadRoles = options?.callDeadRoles ?? true;
  const effectiveWakeOrder =
    options?.wakeOrder && options.wakeOrder.length > 0
      ? options.wakeOrder
      : [...ir.wakeOrder.active, ...ir.wakeOrder.revealOnly];

  const targetPhaseKind: PromptDef['at']['phase'] =
    stage === 'Night' ? 'night' : stage === 'Junkie' ? 'junkie' : 'day';

  let speculativeWolfVictimsCache: string[] | null = null;
  const getSpeculativeWolfVictims = (): readonly string[] => {
    if (speculativeWolfVictimsCache !== null) return speculativeWolfVictimsCache;
    const spec = evaluateSpeculativeNight(log, ir);
    const aliveBefore = new Set(result.players.filter((p) => p.alive).map((p) => p.playerId));
    speculativeWolfVictimsCache = spec.players
      .filter(
        (p) =>
          aliveBefore.has(p.playerId) &&
          !p.alive &&
          (p.deathCause === 'WolfAttack' || p.deathCause === 'WolfDrugKill'),
      )
      .map((p) => p.playerId);
    return speculativeWolfVictimsCache;
  };

  type PromptBucket = {
    promptId: string;
    roleId: string;
    prompt: PromptDef;
    actor: PlayerRuntimeState;
    actorIds: string[];
    isGroup: boolean;
  };

  const buckets = new Map<string, PromptBucket>();
  const allRolesInGame = new Set<string>();
  const livingHoldersByRole = new Map<string, number>();

  for (const player of result.players) {
    for (const roleId of player.roles) {
      allRolesInGame.add(roleId);
      if (player.alive) {
        livingHoldersByRole.set(roleId, (livingHoldersByRole.get(roleId) ?? 0) + 1);
      }
    }

    if (!player.alive) continue;
    for (const roleId of player.roles) {
      const roleDef = ir.roles[roleId];
      if (!roleDef) continue;

      for (const prompt of roleDef.prompts) {
        if (prompt.at.phase !== targetPhaseKind) continue;

        const isGroup = prompt.scope.kind === 'group';
        const bucketKey = isGroup
          ? `group:${prompt.scope.trait}:${prompt.id}`
          : `self:${player.playerId}:${prompt.id}`;

        const existing = buckets.get(bucketKey);
        if (existing) {
          if (!existing.actorIds.includes(player.playerId)) {
            existing.actorIds.push(player.playerId);
          }
        } else {
          buckets.set(bucketKey, {
            promptId: prompt.id,
            roleId,
            prompt,
            actor: player,
            actorIds: [player.playerId],
            isGroup,
          });
        }
      }
    }
  }

  let scheduled: ScheduledPrompt[] = [];

  for (const b of buckets.values()) {
    if (!isGuardSatisfied(b.prompt, b.actor)) continue;
    if (!isCadenceActive(b.prompt, day, log, b.actor, b.isGroup, ir)) continue;

    const lastTargetIds = getLastTargetIds(b.promptId, b.actor.playerId, b.isGroup, day, log);
    const specVictims =
      b.prompt.hint.kind === 'speculative_wolf_victims' ||
      (b.prompt.select.where && JSON.stringify(b.prompt.select.where).includes('pending'))
        ? getSpeculativeWolfVictims()
        : [];

    const allowedTargetIds = result.players
      .filter((cand) => {
        if (b.prompt.select.pool === 'alive' && !cand.alive) return false;
        if (b.prompt.select.pool === 'dead' && cand.alive) return false;
        if (b.prompt.select.where) {
          return evaluateWhereExpr(b.prompt.select.where, {
            actorId: b.actor.playerId,
            candidate: cand,
            lastTargetIds,
            speculativeWolfVictims: specVictims,
            designatedWorkerId: b.actor.designatedWorkerId,
          });
        }
        return true;
      })
      .map((c) => c.playerId);

    const logged = log.find(
      (f): f is GroundFact & { kind: 'ActionLogged' } =>
        f.kind === 'ActionLogged' &&
        f.at.day === day &&
        f.at.stage === stage &&
        f.promptId === b.promptId &&
        (b.isGroup || f.actorId === b.actor.playerId),
    );

    let dmHintText: string | undefined;
    if (b.prompt.hint.kind === 'speculative_wolf_victims') {
      dmHintText =
        specVictims.length > 0
          ? `Vorläufiges Wolfsopfer: ${specVictims.join(', ')}`
          : 'Aktuell kein ungeschütztes Wolfsopfer.';
    } else if (b.prompt.hint.kind === 'aura_inspect' && logged && logged.targetIds.length > 0) {
      const inspected = result.players.find((p) => p.playerId === logged.targetIds[0]);
      if (inspected?.lastInspection) {
        dmHintText = `Ergebnis für ${inspected.name}: ${inspected.lastInspection.label}`;
      }
    }

    const subjectPlayerId =
      b.prompt.spatial === 'move_designated'
        ? b.actor.designatedWorkerId
        : b.prompt.spatial === 'move_self'
          ? b.actor.playerId
          : undefined;

    let anchorHouseId: string | undefined;
    if (b.prompt.spatial === 'pull_to_self') {
      anchorHouseId = b.actor.inHouseId;
    } else if (b.prompt.spatial === 'pull_to_designated' && b.actor.designatedWorkerId) {
      const worker = result.players.find((p) => p.playerId === b.actor.designatedWorkerId);
      anchorHouseId = worker?.inHouseId;
    }

    scheduled.push({
      promptId: b.promptId,
      roleId: b.roleId,
      prompt: b.prompt,
      actorId: b.actor.playerId,
      actorIds: b.actorIds,
      subjectPlayerId,
      anchorHouseId,
      at: result.currentPhase,
      allowedTargetIds,
      reactive: false,
      dmHintText,
      speculativeVictims:
        b.prompt.hint.kind === 'speculative_wolf_victims' ? specVictims : undefined,
      completed: Boolean(logged),
      loggedTargetIds: logged?.targetIds,
      skipped: logged?.skipped,
    });
  }

  // Night 1 reveal_only roles (e.g., Jaeger, Gerber, Inquisitor) with smart merge-skip
  if (stage === 'Night' && day === 1) {
    const revealSet = new Set(ir.wakeOrder.revealOnly);
    for (const rId of revealSet) {
      const holders = result.players.filter((p) => p.roles.includes(rId));
      if (holders.length === 0) continue;
      const roleDef = ir.roles[rId];
      if (!roleDef) continue;

      const pairedNotes: string[] = [];
      let allHoldersAlreadyWoken = true;

      for (const h of holders) {
        const pairedPromptIdx = scheduled.findIndex(
          (sp) => !sp.isDeadBluff && !sp.isRevealOnly && sp.actorIds.includes(h.playerId),
        );
        if (pairedPromptIdx >= 0) {
          pairedNotes.push(`${h.name} ist auch ${rId}`);
          const targetSp = scheduled[pairedPromptIdx]!;
          const mergeHint = `Kombi-Rolle: ${h.name} ist auch ${rId} (Aufwecken entfällt)`;
          scheduled = scheduled.map((sp, i) =>
            i === pairedPromptIdx
              ? {
                  ...sp,
                  dmHintText: targetSp.dmHintText
                    ? `${targetSp.dmHintText} · ${mergeHint}`
                    : mergeHint,
                }
              : sp,
          );
        } else {
          allHoldersAlreadyWoken = false;
        }
      }

      if (allHoldersAlreadyWoken && pairedNotes.length > 0) {
        continue;
      }

      const revealPromptId = `reveal_${rId}`;
      const loggedReveal = log.find(
        (f): f is GroundFact & { kind: 'ActionLogged' } =>
          f.kind === 'ActionLogged' &&
          f.at.day === 1 &&
          f.at.stage === 'Night' &&
          f.promptId === revealPromptId &&
          f.actorId === '__reveal__',
      );

      scheduled.push({
        promptId: revealPromptId,
        roleId: rId,
        prompt: {
          id: revealPromptId,
          label: `👁️ ${roleDef.name} zeigt sich dem DM (nur Nacht 1)`,
          scope: { kind: 'self' },
          at: { phase: 'night', order: 900 },
          guard: 'always',
          spatial: 'none',
          select: { min: 0, max: 0, pool: 'alive' },
          cadence: { kind: 'once', from: 1 },
          emit: '',
          hint: { kind: 'none' },
        },
        actorId: '__reveal__',
        actorIds: holders.map((h) => h.playerId),
        at: result.currentPhase,
        allowedTargetIds: [],
        reactive: false,
        isRevealOnly: true,
        dmHintText: `Einmaliges Kennen in Nacht 1: ${holders.map((h) => h.name).join(', ')}`,
        completed: Boolean(loggedReveal),
        skipped: loggedReveal?.skipped,
      });
    }
  }

  // Ephemeral Night Subphases for dead active roles (when callDeadRoles == true, default)
  if (stage === 'Night' && callDeadRoles) {
    for (const roleId of allRolesInGame) {
      if ((livingHoldersByRole.get(roleId) ?? 0) > 0) continue;
      const roleDef = ir.roles[roleId];
      if (!roleDef) continue;

      const nightPrompts = roleDef.prompts.filter(
        (p) => p.at.phase === 'night' && p.cadence.kind !== 'on_drugs',
      );
      if (nightPrompts.length === 0) continue;

      const primaryPrompt = nightPrompts[0]!;
      if (
        primaryPrompt.scope.kind === 'group' &&
        scheduled.some((sp) => sp.promptId === primaryPrompt.id)
      ) {
        continue;
      }

      if (primaryPrompt.cadence.kind === 'every') {
        const { interval, from } = primaryPrompt.cadence;
        if (day < from || (day - from) % interval !== 0) continue;
      } else if (primaryPrompt.cadence.kind === 'once') {
        if (day < primaryPrompt.cadence.from) continue;
      }

      const bluffPromptId = `bluff_${roleId}`;
      const loggedBluff = log.find(
        (f): f is GroundFact & { kind: 'ActionLogged' } =>
          f.kind === 'ActionLogged' &&
          f.at.day === day &&
          f.at.stage === 'Night' &&
          f.promptId === bluffPromptId &&
          f.actorId === '__dead__',
      );

      scheduled.push({
        promptId: bluffPromptId,
        roleId,
        prompt: {
          ...primaryPrompt,
          id: bluffPromptId,
          label: `💀 ${roleDef.name} (tot — zum Schein aufrufen)`,
          select: { min: 0, max: 0, pool: 'alive' },
          hint: { kind: 'none' },
          spatial: 'none',
        },
        actorId: '__dead__',
        actorIds: [],
        at: result.currentPhase,
        allowedTargetIds: [],
        reactive: false,
        isDeadBluff: true,
        completed: Boolean(loggedBluff),
        skipped: loggedBluff?.skipped,
      });
    }
  }

  return scheduled.sort((a, b) => {
    if (effectiveWakeOrder.length > 0 && stage === 'Night') {
      const idxA = effectiveWakeOrder.indexOf(a.roleId);
      const idxB = effectiveWakeOrder.indexOf(b.roleId);
      const rankA = idxA >= 0 ? idxA : 10_000 + a.prompt.at.order;
      const rankB = idxB >= 0 ? idxB : 10_000 + b.prompt.at.order;
      if (rankA !== rankB) return rankA - rankB;
    }
    return a.prompt.at.order - b.prompt.at.order || a.actorId.localeCompare(b.actorId);
  });
}
