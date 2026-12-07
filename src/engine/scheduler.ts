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
): readonly ScheduledPrompt[] {
  const { stage, day } = result.currentPhase;
  if (stage !== 'Night' && stage !== 'Junkie' && stage !== 'Day') {
    return [];
  }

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

  for (const player of result.players) {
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

  const scheduled: ScheduledPrompt[] = [];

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

    // Spatial UI helpers: who glows as moving subject or pull anchor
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

  return scheduled.sort(
    (a, b) => a.prompt.at.order - b.prompt.at.order || a.actorId.localeCompare(b.actorId),
  );
}
