import type { CompiledProgram, EmitSpec, PhaseTime, PromptDef, PromptGuard, WhereExpr } from '../dsl/ir.ts';
import { dispatchMethod, isSubtype } from './dispatch.ts';
import { evaluateSpeculativeNight } from './evaluator.ts';
import type {
  EvaluationResult,
  GroundFact,
  PlayerRuntimeState,
  ScheduledPrompt,
} from './types.ts';

export type FilterContext = {
  readonly actor: PlayerRuntimeState;
  readonly candidate: PlayerRuntimeState;
  readonly lastTargetIds: readonly string[];
  readonly playersById: ReadonlyMap<string, PlayerRuntimeState>;
  readonly getPendingKills: (killSupertype: string) => readonly string[];
};

export type DeckSlotSpec = {
  readonly id: string;
  readonly roles: readonly string[];
  readonly count: number;
};

export type SchedulerOptions = {
  readonly callDeadRoles?: boolean;
  readonly wakeOrder?: readonly string[];
  readonly setupDeck?: readonly DeckSlotSpec[];
};

function isNightWakeRole(ir: CompiledProgram, roleId: string): boolean {
  const roleDef = ir.roles[roleId];
  if (!roleDef) return false;
  if (ir.wakeOrder.active.includes(roleId) || ir.wakeOrder.revealOnly.includes(roleId)) {
    return true;
  }
  return roleDef.prompts.some((p) => p.at.phase === 'night');
}

function playerLabel(p: {
  readonly name: string;
  readonly seatIndex: number;
  readonly playerId: string;
}): string {
  return p.name.trim() || `#${p.seatIndex + 1}`;
}

export function nextPhaseTime(current: PhaseTime): PhaseTime {
  if (current.day <= 0) {
    return { day: 1, stage: 'Night' };
  }
  switch (current.stage) {
    case 'Night':
      return { day: current.day, stage: 'Dawn' };
    case 'Dawn':
      return { day: current.day, stage: 'Day' };
    case 'Day':
      return { day: current.day, stage: 'Vote' };
    case 'Vote':
      return { day: current.day, stage: 'Nightfall' };
    case 'Nightfall':
      return { day: current.day + 1, stage: 'Night' };
  }
}

export function evaluateWhereExpr(expr: WhereExpr, ctx: FilterContext): boolean {
  switch (expr.kind) {
    case 'atom':
      if (expr.name === 'self') return ctx.candidate.playerId === ctx.actor.playerId;
      if (expr.name === 'last_target') return ctx.lastTargetIds.includes(ctx.candidate.playerId);
      return false;
    case 'call':
      if (expr.fn === 'has') return ctx.candidate.resolvedTraits.includes(expr.arg);
      if (expr.fn === 'has_tag') return ctx.candidate.tags.includes(expr.arg);
      if (expr.fn === 'rel') {
        const linked = ctx.actor.relations[expr.arg] ?? [];
        return linked.some(
          (id) => id === ctx.candidate.playerId && Boolean(ctx.playersById.get(id)?.alive),
        );
      }
      if (expr.fn === 'pending') {
        return ctx.getPendingKills(expr.arg).includes(ctx.candidate.playerId);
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

function extractPendingArg(expr: WhereExpr | undefined): string | null {
  if (!expr) return null;
  if (expr.kind === 'call' && expr.fn === 'pending') return expr.arg;
  if (expr.kind === 'not') return extractPendingArg(expr.inner);
  if (expr.kind === 'and' || expr.kind === 'or') {
    return extractPendingArg(expr.left) ?? extractPendingArg(expr.right);
  }
  return null;
}

function isCadenceActive(
  prompt: PromptDef,
  day: number,
  log: readonly GroundFact[],
  player: PlayerRuntimeState,
  isGroup: boolean,
): boolean {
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

function isGuardSatisfied(
  guard: PromptGuard,
  actor: PlayerRuntimeState,
  playersById: ReadonlyMap<string, PlayerRuntimeState>,
): boolean {
  if (guard.kind === 'always') return true;
  const linked = (actor.relations[guard.rel] ?? []).filter((id) => playersById.get(id)?.alive);
  if (guard.kind === 'no_living_rel') return linked.length === 0;
  return linked.length > 0;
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

function deriveSpatialParticipants(
  emits: readonly EmitSpec[],
  actor: PlayerRuntimeState,
  playersById: ReadonlyMap<string, PlayerRuntimeState>,
): { readonly subjectPlayerId?: string; readonly anchorHouseId?: string } {
  let subjectPlayerId: string | undefined;
  let anchorHouseId: string | undefined;

  for (const em of emits) {
    if (em.kind === 'move') {
      if (em.subject === 'self') {
        subjectPlayerId = actor.playerId;
      } else if (em.subject === 'target') {
        subjectPlayerId = undefined;
      } else {
        const targetId = (actor.relations[em.subject.rel] ?? []).find(
          (id) => playersById.get(id)?.alive,
        );
        subjectPlayerId = targetId;
      }
    } else if (em.kind === 'pull') {
      if (em.anchor === 'self') {
        anchorHouseId = actor.inHouseId;
      } else {
        const targetId = (actor.relations[em.anchor.rel] ?? []).find(
          (id) => playersById.get(id)?.alive,
        );
        anchorHouseId = targetId ? playersById.get(targetId)?.inHouseId : undefined;
      }
    }
  }

  return { subjectPlayerId, anchorHouseId };
}

export function areRolelessSeatsDisabled(
  _ir: CompiledProgram,
  result: EvaluationResult,
  setupDeck?: readonly DeckSlotSpec[],
): boolean {
  if (!result.players.some((p) => p.roles.length > 0)) return false;

  if (result.currentPhase.day === 1 && result.currentPhase.stage === 'Night') {
    const activeSlots = (setupDeck ?? []).filter(
      (slot) => slot.count > 0 && slot.roles.length > 0,
    );
    if (activeSlots.length > 0) {
      const hasIncompleteSlot = activeSlots.some((slot) => {
        const holders = result.players.filter((p) =>
          slot.roles.every((r) => p.roles.includes(r)),
        ).length;
        return holders < slot.count;
      });
      if (hasIncompleteSlot) return false;
    }
  }

  return true;
}

export function computePhasePrompts(
  log: readonly GroundFact[],
  ir: CompiledProgram,
  result: EvaluationResult,
  options?: SchedulerOptions,
): readonly ScheduledPrompt[] {
  const { stage, day } = result.currentPhase;
  if (stage !== 'Night' && stage !== 'Day') {
    return [];
  }

  const callDeadRoles = options?.callDeadRoles ?? true;
  const effectiveWakeOrder =
    options?.wakeOrder && options.wakeOrder.length > 0
      ? options.wakeOrder
      : [...ir.wakeOrder.active, ...ir.wakeOrder.revealOnly];

  const playersById = new Map<string, PlayerRuntimeState>(
    result.players.map((p) => [p.playerId, p]),
  );

  let speculativeResultCache: EvaluationResult | null = null;
  const getPendingKills = (killSupertype: string, byHouse: boolean): readonly string[] => {
    if (byHouse) {
      const houses = new Set<string>();
      for (const f of log) {
        if (
          f.kind !== 'ActionLogged' ||
          f.at.day !== day ||
          f.at.stage !== stage ||
          f.skipped ||
          f.targetIds.length === 0
        ) {
          continue;
        }
        for (const em of f.emits) {
          if (em.kind !== 'effect' || !isSubtype(ir.types, em.effectType, killSupertype)) {
            continue;
          }
          const effMode = ir.targetModes[em.effectType] ?? 'ByHouse';
          if (effMode === 'ByHouse') {
            houses.add(f.targetIds[0]!);
          } else if (effMode === 'ByActorLocation') {
            houses.add(playersById.get(f.actorId)?.inHouseId ?? f.actorId);
          } else {
            houses.add(playersById.get(f.targetIds[0]!)?.inHouseId ?? f.targetIds[0]!);
          }
        }
      }
      return Array.from(houses);
    }

    if (speculativeResultCache === null) {
      speculativeResultCache = evaluateSpeculativeNight(log, ir);
    }
    const aliveBefore = new Set(result.players.filter((p) => p.alive).map((p) => p.playerId));
    const victims = speculativeResultCache.players.filter(
      (p) =>
        aliveBefore.has(p.playerId) &&
        !p.alive &&
        p.deathCause !== undefined &&
        isSubtype(ir.types, p.deathCause, killSupertype),
    );
    return victims.map((p) => p.playerId);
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
  }

  const wakeSlots: DeckSlotSpec[] =
    options?.setupDeck && options.setupDeck.length > 0
      ? options.setupDeck.filter(
          (slot) => slot.count > 0 && slot.roles.some((r) => isNightWakeRole(ir, r)),
        )
      : [];

  const slotRankByRole = new Map<string, number>();
  const slotRankByAssignId = new Map<string, number>();
  const handledByNight1Assign = new Set<string>();

  wakeSlots.forEach((slot, idx) => {
    slotRankByAssignId.set(slot.id, idx);
    for (const rId of slot.roles) {
      if (!slotRankByRole.has(rId)) {
        slotRankByRole.set(rId, idx);
      }
    }
  });

  const targetPhaseKind: PromptDef['at']['phase'] = stage === 'Night' ? 'night' : 'day';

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

  // Delegated 1D on_drug(Role) prompts run at the end of the Night without a separate phase
  if (stage === 'Night') {
    for (const player of result.players) {
      if (!player.alive || player.druggedDay !== day) continue;
      for (const roleId of player.roles) {
        const disp = dispatchMethod('on_drug', [roleId], ir.rules, ir.types);
        if (!disp.ok) continue;
        const actions =
          disp.outcome.kind === 'Action'
            ? [disp.outcome.action]
            : disp.outcome.kind === 'Actions'
              ? disp.outcome.actions
              : [];
        const orderIdx = effectiveWakeOrder.indexOf(roleId);
        const baseOrder = orderIdx >= 0 ? orderIdx * 10 : 50;

        actions.forEach((act, idx) => {
          const promptId = `on_drug:${roleId}:${idx + 1}`;
          const promptDef: PromptDef = {
            id: promptId,
            label: act.label,
            scope: { kind: 'self' },
            at: { phase: 'night', order: 900 + baseOrder + idx },
            guard: act.guard,
            select: act.select,
            cadence: { kind: 'every', interval: 1, from: 1 },
            emits: act.emits,
            hint: act.hint,
          };
          buckets.set(`drug:${player.playerId}:${promptId}`, {
            promptId,
            roleId,
            prompt: promptDef,
            actor: player,
            actorIds: [player.playerId],
            isGroup: false,
          });
        });
      }
    }
  }

  let scheduled: ScheduledPrompt[] = [];
  const excludeRolelessTargets = areRolelessSeatsDisabled(ir, result, options?.setupDeck);

  for (const b of buckets.values()) {
    if (!isGuardSatisfied(b.prompt.guard, b.actor, playersById)) continue;
    if (!isCadenceActive(b.prompt, day, log, b.actor, b.isGroup)) {
      continue;
    }

    const lastTargetIds = getLastTargetIds(b.promptId, b.actor.playerId, b.isGroup, day, log);
    const primaryEff = b.prompt.emits.find((e) => e.kind === 'effect')?.effectType;
    const primaryMode = primaryEff ? (ir.targetModes[primaryEff] ?? 'ByHouse') : 'ByPlayer';
    const pendingByHouse = primaryMode === 'ByHouse' || primaryMode === 'ByLocation';
    const resolvePending = (killSupertype: string): readonly string[] =>
      getPendingKills(killSupertype, pendingByHouse);
    const pendingArg = extractPendingArg(b.prompt.select.where);
    const specVictims = pendingArg ? resolvePending(pendingArg) : [];

    const allowedTargetIds = result.players
      .filter((cand) => {
        if (b.prompt.select.pool === 'alive' && !cand.alive) return false;
        if (b.prompt.select.pool === 'dead' && cand.alive) return false;
        if (excludeRolelessTargets && cand.roles.length === 0) return false;
        if (b.prompt.select.where) {
          return evaluateWhereExpr(b.prompt.select.where, {
            actor: b.actor,
            candidate: cand,
            lastTargetIds,
            playersById,
            getPendingKills: resolvePending,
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
      const victimLabels = specVictims.map((id) => {
        const pl = playersById.get(id);
        const label = pl ? playerLabel(pl) : id;
        return pendingByHouse ? `Haus ${label}` : label;
      });
      dmHintText =
        victimLabels.length > 0
          ? pendingByHouse
            ? `Wolfsopfer-Haus: ${victimLabels.join(', ')}`
            : `Vorläufiges Wolfsopfer: ${victimLabels.join(', ')}`
          : 'Aktuell kein Wolfsopfer.';
    } else if (b.prompt.hint.kind === 'aura_inspect' && logged && logged.targetIds.length > 0) {
      const inspected = result.players.find((p) => p.playerId === logged.targetIds[0]);
      if (inspected?.lastInspection) {
        dmHintText = `Ergebnis für ${playerLabel(inspected)}: ${inspected.lastInspection.label}`;
      }
    }

    const { subjectPlayerId, anchorHouseId } = deriveSpatialParticipants(
      b.prompt.emits,
      b.actor,
      playersById,
    );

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

  // Night 1 progressive role assignment from setupDeck
  if (stage === 'Night' && day === 1 && wakeSlots.length > 0) {
    wakeSlots.forEach((slot, idx) => {
      const assignPromptId = `assign:${slot.id}`;
      const loggedAssign = log.find(
        (f): f is GroundFact & { kind: 'ActionLogged' } =>
          f.kind === 'ActionLogged' &&
          f.at.day === 1 &&
          f.at.stage === 'Night' &&
          f.promptId === assignPromptId &&
          f.actorId === '__assign__',
      );
      const slotHolders = result.players.filter((p) =>
        slot.roles.every((r) => p.roles.includes(r)),
      );
      const remaining = Math.max(0, slot.count - slotHolders.length);

      if (remaining > 0 || Boolean(loggedAssign)) {
        for (const rId of slot.roles) {
          handledByNight1Assign.add(rId);
        }

        const loggedTargets = new Set(loggedAssign?.targetIds ?? []);
        const eligible = result.players
          .filter((p) => p.alive && (p.roles.length === 0 || loggedTargets.has(p.playerId)))
          .map((p) => p.playerId);
        const totalCards = Math.max(slot.count, 1);
        const allowedTargetIds =
          eligible.length >= totalCards
            ? eligible
            : result.players
                .filter(
                  (p) =>
                    p.alive &&
                    (!slot.roles.every((r) => p.roles.includes(r)) ||
                      loggedTargets.has(p.playerId)),
                )
                .map((p) => p.playerId);

        const slotLabel = slot.roles.join(' + ');
        const needCount = remaining > 0 ? remaining : slot.count;
        const selectCount = Math.max(loggedAssign ? totalCards : needCount, 1);

        scheduled.push({
          promptId: assignPromptId,
          roleId: slot.roles[0]!,
          prompt: {
            id: assignPromptId,
            label: `Rolle zuweisen: ${slotLabel} (${slot.count}×)`,
            scope: { kind: 'self' },
            at: { phase: 'night', order: idx },
            guard: { kind: 'always' },
            select: {
              min: 1,
              max: selectCount,
              pool: 'alive',
            },
            cadence: { kind: 'once', from: 1 },
            emits: [],
            hint: { kind: 'none' },
          },
          actorId: '__assign__',
          actorIds: slotHolders.map((p) => p.playerId),
          at: result.currentPhase,
          allowedTargetIds,
          reactive: false,
          isRoleAssign: true,
          assignSlotId: slot.id,
          assignRoles: slot.roles,
          assignCount: loggedAssign ? selectCount : needCount,
          completed: Boolean(loggedAssign),
          loggedTargetIds: loggedAssign?.targetIds,
          skipped: loggedAssign?.skipped,
        });
      }
    });
  }

  // Night 1 reveal_only roles with smart merge-skip
  if (stage === 'Night' && day === 1) {
    const revealSet = new Set(ir.wakeOrder.revealOnly);
    for (const rId of revealSet) {
      if (handledByNight1Assign.has(rId)) continue;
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
          const hLabel = playerLabel(h);
          pairedNotes.push(`${hLabel} ist auch ${rId}`);
          const targetSp = scheduled[pairedPromptIdx]!;
          const mergeHint = `Kombi-Rolle: ${hLabel} ist auch ${rId} (Aufwecken entfällt)`;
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
          guard: { kind: 'always' },
          select: { min: 0, max: 0, pool: 'alive' },
          cadence: { kind: 'once', from: 1 },
          emits: [],
          hint: { kind: 'none' },
        },
        actorId: '__reveal__',
        actorIds: holders.map((h) => h.playerId),
        at: result.currentPhase,
        allowedTargetIds: [],
        reactive: false,
        isRevealOnly: true,
        dmHintText: `Einmaliges Kennen in Nacht 1: ${holders.map((h) => playerLabel(h)).join(', ')}`,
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

      const nightPrompts = roleDef.prompts.filter((p) => p.at.phase === 'night');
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
          emits: [],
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

  const getSlotRank = (sp: ScheduledPrompt): number => {
    if (sp.promptId.startsWith('on_drug:')) {
      return 20_000 + sp.prompt.at.order;
    }
    if (sp.isRoleAssign && sp.assignSlotId && slotRankByAssignId.has(sp.assignSlotId)) {
      return slotRankByAssignId.get(sp.assignSlotId)!;
    }
    if (slotRankByRole.has(sp.roleId)) {
      return slotRankByRole.get(sp.roleId)!;
    }
    const idx = effectiveWakeOrder.indexOf(sp.roleId);
    if (idx >= 0) return 1000 + idx;
    return 10_000 + sp.prompt.at.order;
  };

  const getSubRank = (sp: ScheduledPrompt): number => {
    if (sp.isRoleAssign) return 0;
    if (sp.isRevealOnly) return 2;
    if (sp.isDeadBluff) return 3;
    return 1;
  };

  return scheduled.sort((a, b) => {
    if (stage === 'Night') {
      const rankDiff = getSlotRank(a) - getSlotRank(b);
      if (rankDiff !== 0) return rankDiff;
      const subDiff = getSubRank(a) - getSubRank(b);
      if (subDiff !== 0) return subDiff;
    }
    return a.prompt.at.order - b.prompt.at.order || a.actorId.localeCompare(b.actorId);
  });
}
