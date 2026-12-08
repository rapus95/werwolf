import type { CompiledProgram, PhaseTime } from '../dsl/ir.ts';
import type { EvaluationCache } from './cache.ts';
import {
  addRelationEdge,
  assertFact,
  classifyEmitCategory,
  computeNightPositions,
  createDatalogState,
  dispatchJunkieEffects,
  executeStratum4DeathsAndCascades,
  expandCycleClaimsAndDefenses,
  findHouseOfPlayer,
  getAuraStructForPlayer,
  getDirectedRelationSource,
  getLivingRelationTargets,
  getPlayerTraits,
  getRelationTargets,
  linkPlayerOutcome,
  resolveCycleClaimsStratum3,
  type LoggedActionEntry,
} from './datalog.ts';
import { dispatchMethod, isSubtype } from './dispatch.ts';
import type {
  EvaluationResult,
  GroundFact,
  NightEdge,
  PhaseReport,
  PlayerRuntimeState,
  ProvenanceKind,
  ProvenanceNode,
  ScheduledPrompt,
} from './types.ts';

export function resolveRoleTraits(
  roleId: string,
  ir: CompiledProgram,
): readonly string[] {
  return ir.roles[roleId]?.traits ?? [];
}

export function evaluateLog(
  log: readonly GroundFact[],
  ir: CompiledProgram,
  options?: { readonly cache?: EvaluationCache },
): EvaluationResult {
  void options;

  const db = createDatalogState();
  const phaseReports: PhaseReport[] = [];
  const drugsDispatchedDays = new Set<number>();

  let currentPhase: PhaseTime = { day: 0, stage: 'Day' };
  let nightActionsBuffer: LoggedActionEntry[] = [];
  let junkieActionsBuffer: LoggedActionEntry[] = [];
  let currentHouseOccupancy: Record<string, string[]> = {};
  let currentNightEdges: NightEdge[] = [];
  let reactivePrompts: ScheduledPrompt[] = [];
  const expandedDays = new Set<number>();

  const runDawnEvaluationOnce = (
    day: number,
    resolveAt: PhaseTime,
    reportOut: {
      deaths: { playerId: string; cause: string; nodeId: string }[];
      saved: { playerId: string; by: string; nodeId: string }[];
      emptyMisses: { houseId: string; effectType: string; nodeId: string }[];
      announcements: { text: string; nodeId: string }[];
      winAlerts: { playerId: string; roleId: string; message: string }[];
    },
  ): void => {
    if (expandedDays.has(day)) return;
    expandedDays.add(day);

    // Ensure non-prompt drug outcomes (VoteQuota, Buffs, GrantDefense, Announce) ran once
    dispatchJunkieEffects(db, ir, day, drugsDispatchedDays);

    const allCycleActions = [...nightActionsBuffer, ...junkieActionsBuffer];

    // Linear Step 1: Positions (all Moves -> all Pulls, written once to provenance)
    const finalOcc = computeNightPositions(db, day, allCycleActions, true);
    currentHouseOccupancy = finalOcc;
    currentNightEdges = [];

    // Linear Step 2: Expand Claims, Defenses & Info on the final house occupancy
    expandCycleClaimsAndDefenses(
      db,
      ir,
      day,
      allCycleActions,
      finalOcc,
      reportOut.emptyMisses,
      currentNightEdges,
    );

    // Linear Steps 3 & 4: Resolve Kills vs Defenses (Attacks before Poison) + Defender consolidation
    resolveCycleClaimsStratum3(db, ir, day, resolveAt, reportOut.saved);

    const anns = db.announcementsByDay.get(day) ?? [];
    reportOut.announcements.push(...anns);
  };

  for (const fact of log) {
    const factAt = 'at' in fact ? fact.at : currentPhase;
    const factNodeId = assertFact(db, {
      kind: 'GroundFact',
      stratum: 0,
      factId: fact.id,
      at: factAt,
      playerId:
        fact.kind === 'PlayerAdded' ||
        fact.kind === 'PlayerRenamed' ||
        fact.kind === 'RoleAssigned' ||
        fact.kind === 'RoleRemoved'
          ? fact.playerId
          : fact.kind === 'Lynched' || fact.kind === 'DMOverride'
            ? fact.targetId
            : fact.kind === 'ActionLogged'
              ? fact.actorId
              : undefined,
      summary:
        fact.kind === 'ActionLogged'
          ? `${fact.actorId}: ${fact.effectType}(${fact.targetIds.join(', ') || 'skip'})`
          : fact.kind === 'DMOverride'
            ? `DM-Override (${fact.action}): ${fact.reason}`
            : fact.kind === 'Lynched'
              ? `Abstimmung: ${fact.targetId} gehängt`
              : fact.kind === 'PlayerRenamed'
                ? fact.name
                  ? `Umbenannt: ${fact.name}`
                  : 'Name entfernt'
                : fact.kind,
      parents: [],
    });

    if (fact.kind === 'ActionLogged' && !fact.skipped) {
      for (const tId of fact.targetIds) {
        linkPlayerOutcome(db, tId, factNodeId);
      }
    }

    switch (fact.kind) {
      case 'PlayerAdded': {
        if (!db.playersMap.has(fact.playerId)) {
          db.playersMap.set(fact.playerId, {
            playerId: fact.playerId,
            name: fact.name,
            seatIndex: fact.seatIndex,
            alive: true,
            roles: [],
            tags: [],
          });
        }
        break;
      }
      case 'PlayerRenamed': {
        const p = db.playersMap.get(fact.playerId);
        if (p) p.name = fact.name;
        break;
      }
      case 'SeatsReordered': {
        fact.order.forEach((pId, idx) => {
          const p = db.playersMap.get(pId);
          if (p) p.seatIndex = idx;
        });
        break;
      }
      case 'RoleAssigned': {
        const p = db.playersMap.get(fact.playerId);
        if (p && !p.roles.includes(fact.roleId)) {
          p.roles.push(fact.roleId);
        }
        break;
      }
      case 'RoleRemoved': {
        const p = db.playersMap.get(fact.playerId);
        if (p) {
          p.roles = p.roles.filter((r) => r !== fact.roleId);
        }
        break;
      }
      case 'PhaseReached': {
        currentPhase = fact.at;

        if (fact.at.stage === 'Night') {
          nightActionsBuffer = [];
          junkieActionsBuffer = [];
          currentNightEdges = [];
          currentHouseOccupancy = {};
          for (const p of Array.from(db.playersMap.values()).sort(
            (a, b) => a.seatIndex - b.seatIndex,
          )) {
            currentHouseOccupancy[p.playerId] = p.alive ? [p.playerId] : [];
          }
        } else if (fact.at.stage === 'Junkie') {
          dispatchJunkieEffects(db, ir, fact.at.day, drugsDispatchedDays);
        } else if (fact.at.stage === 'Dawn') {
          const report = {
            deaths: [],
            saved: [],
            emptyMisses: [],
            announcements: [],
            winAlerts: [],
          };
          runDawnEvaluationOnce(fact.at.day, fact.at, report);
          // Linear Step 5: Execute Dawn deaths & cascades
          const dueDawn = db.claims.filter(
            (c) => c.originDay === fact.at.day && c.dueStage === 'Dawn' && !c.resolved,
          );
          executeStratum4DeathsAndCascades(db, ir, fact.at, dueDawn, log, reactivePrompts, report);
          phaseReports.push({ at: fact.at, ...report });
        } else if (fact.at.stage === 'PostVote') {
          const report = {
            deaths: [],
            saved: [],
            emptyMisses: [],
            announcements: [],
            winAlerts: [],
          };
          const duePost = db.claims.filter(
            (c) => c.originDay === fact.at.day && c.dueStage === 'PostVote' && !c.resolved,
          );
          executeStratum4DeathsAndCascades(db, ir, fact.at, duePost, log, reactivePrompts, report);
          phaseReports.push({ at: fact.at, ...report });
        }
        break;
      }
      case 'ActionLogged': {
        // Immediate relation & drug Stratum-0 effects when logged in Night/Junkie
        if (!fact.skipped && fact.targetIds.length > 0) {
          for (const em of fact.emits) {
            if (em.kind === 'drug') {
              const targetId = fact.targetIds[0]!;
              const list = db.druggedByDay.get(fact.at.day) ?? [];
              const dNode = assertFact(db, {
                kind: 'Drugged',
                stratum: 0,
                at: fact.at,
                playerId: targetId,
                summary: `${targetId} erhält Drogen von ${fact.actorId} (Nacht ${fact.at.day})`,
                parents: [factNodeId],
              });
              list.push({ playerId: targetId, nodeId: dNode });
              db.druggedByDay.set(fact.at.day, list);
            } else if (em.kind === 'link') {
              if (em.mode === 'symmetric' && fact.targetIds.length >= 2) {
                for (let i = 0; i < fact.targetIds.length - 1; i += 1) {
                  for (let j = i + 1; j < fact.targetIds.length; j += 1) {
                    const a = fact.targetIds[i]!;
                    const b = fact.targetIds[j]!;
                    const linkNode = assertFact(db, {
                      kind: 'RelationLinked',
                      stratum: 0,
                      at: fact.at,
                      playerId: a,
                      summary: `${fact.actorId} verknüpft (${em.rel}): ${a} ↔ ${b}`,
                      parents: [factNodeId],
                    });
                    linkPlayerOutcome(db, b, linkNode);
                    addRelationEdge(db, em.rel, a, b, true, linkNode);
                  }
                }
              } else {
                const targetId = fact.targetIds[0]!;
                const linkNode = assertFact(db, {
                  kind: 'RelationLinked',
                  stratum: 0,
                  at: fact.at,
                  playerId: fact.actorId,
                  summary: `${fact.actorId} verknüpft (${em.rel}) → ${targetId}`,
                  parents: [factNodeId],
                });
                linkPlayerOutcome(db, targetId, linkNode);
                addRelationEdge(db, em.rel, fact.actorId, targetId, false, linkNode);
              }
            }
          }
        }

        if (fact.at.stage === 'Night') {
          nightActionsBuffer.push({ fact, nodeId: factNodeId });
        } else if (fact.at.stage === 'Junkie') {
          junkieActionsBuffer.push({ fact, nodeId: factNodeId });
        } else if (!fact.skipped && fact.targetIds.length > 0) {
          // Day / Dawn reactive multi-emit execution
          const targetId = fact.targetIds[0]!;
          const immediateClaims = [];
          const report = {
            deaths: [],
            saved: [],
            emptyMisses: [],
            announcements: [],
            winAlerts: [],
          };

          for (const em of fact.emits) {
            if (em.kind !== 'effect') continue;
            if (isSubtype(ir.types, em.effectType, 'Info')) {
              const tp = db.playersMap.get(targetId);
              if (tp) {
                const auraStruct = getAuraStructForPlayer(tp, ir);
                const insp = dispatchMethod(
                  'inspect',
                  [em.effectType, auraStruct],
                  ir.rules,
                  ir.types,
                );
                const sig =
                  insp.ok && insp.outcome.kind === 'AuraSignal'
                    ? insp.outcome
                    : { signal: 'unknown', label: 'Unbekannt', reason: 'Keine Regel' };
                tp.lastInspection = {
                  byPlayerId: fact.actorId,
                  lens: em.effectType,
                  signal: sig.signal,
                  label: sig.label,
                  at: fact.at,
                };
                const inspNode = assertFact(db, {
                  kind: 'InspectResult',
                  stratum: 4,
                  at: fact.at,
                  playerId: targetId,
                  summary: `${em.effectType}(${targetId}) → ${sig.label} (${sig.reason})`,
                  ruleId: insp.ok ? insp.winner.id : undefined,
                  ruleLayer: insp.ok ? insp.winner.layer : undefined,
                  parents: [factNodeId],
                });
                linkPlayerOutcome(db, fact.actorId, inspNode);
              }
            } else if (isSubtype(ir.types, em.effectType, 'Kill')) {
              const kcId = assertFact(db, {
                kind: 'KillClaim',
                stratum: 4,
                at: fact.at,
                playerId: targetId,
                summary: `${em.effectType} von ${fact.actorId} gegen ${targetId}`,
                parents: [factNodeId],
              });
              immediateClaims.push({
                id: `imm_${fact.id}_${em.effectType}`,
                originDay: fact.at.day,
                dueStage: fact.at.stage as 'Dawn' | 'Day' | 'Vote' | 'PostVote',
                kind: em.effectType,
                sourcePlayerId: fact.actorId,
                targetPlayerId: targetId,
                nodeId: kcId,
                resolved: false,
              });
            }
          }

          if (immediateClaims.length > 0) {
            executeStratum4DeathsAndCascades(
              db,
              ir,
              fact.at,
              immediateClaims,
              log,
              reactivePrompts,
              report,
            );
          }
          reactivePrompts = reactivePrompts.filter(
            (rp) => !(rp.promptId === fact.promptId && rp.actorId === fact.actorId),
          );
          if (report.deaths.length > 0 || report.winAlerts.length > 0 || report.saved.length > 0) {
            phaseReports.push({ at: fact.at, ...report });
          }
        } else if (fact.skipped) {
          reactivePrompts = reactivePrompts.filter(
            (rp) => !(rp.promptId === fact.promptId && rp.actorId === fact.actorId),
          );
        }
        break;
      }
      case 'Lynched': {
        const kcId = assertFact(db, {
          kind: 'KillClaim',
          stratum: 4,
          at: fact.at,
          playerId: fact.targetId,
          summary: `Abstimmungs-Urteil (Lynch) gegen ${fact.targetId}`,
          parents: [factNodeId],
        });
        const report = {
          deaths: [],
          saved: [],
          emptyMisses: [],
          announcements: [],
          winAlerts: [],
        };
        executeStratum4DeathsAndCascades(
          db,
          ir,
          fact.at,
          [
            {
              id: `lynch_${fact.id}`,
              originDay: fact.at.day,
              dueStage: 'Vote',
              kind: 'Lynch',
              sourcePlayerId: 'village',
              targetPlayerId: fact.targetId,
              nodeId: kcId,
              resolved: false,
            },
          ],
          log,
          reactivePrompts,
          report,
        );
        phaseReports.push({ at: fact.at, ...report });
        break;
      }
      case 'DMOverride': {
        const target = db.playersMap.get(fact.targetId);
        if (!target) break;
        if (fact.action === 'kill' && target.alive) {
          const kcId = assertFact(db, {
            kind: 'KillClaim',
            stratum: 4,
            at: fact.at,
            playerId: fact.targetId,
            summary: `DM-Override (Tötung): ${fact.reason}`,
            parents: [factNodeId],
          });
          const report = {
            deaths: [],
            saved: [],
            emptyMisses: [],
            announcements: [],
            winAlerts: [],
          };
          executeStratum4DeathsAndCascades(
            db,
            ir,
            fact.at,
            [
              {
                id: `dm_${fact.id}`,
                originDay: fact.at.day,
                dueStage: 'Dawn',
                kind: 'Unblockbar',
                sourcePlayerId: 'DM',
                targetPlayerId: fact.targetId,
                nodeId: kcId,
                resolved: false,
              },
            ],
            log,
            reactivePrompts,
            report,
          );
          if (report.deaths.length > 0) phaseReports.push({ at: fact.at, ...report });
        } else if (fact.action === 'revive') {
          target.alive = true;
          target.diedAt = undefined;
          target.deathCause = undefined;
          assertFact(db, {
            kind: 'Survived',
            stratum: 4,
            at: fact.at,
            playerId: fact.targetId,
            summary: `DM-Override: ${fact.targetId} wiederbelebt (${fact.reason})`,
            parents: [factNodeId],
          });
        } else if (fact.action === 'add_tag' && fact.tag) {
          if (!target.tags.includes(fact.tag)) target.tags.push(fact.tag);
          assertFact(db, {
            kind: 'TagDelta',
            stratum: 4,
            at: fact.at,
            playerId: fact.targetId,
            summary: `Tag +${fact.tag} (${fact.reason})`,
            parents: [factNodeId],
          });
        } else if (fact.action === 'remove_tag' && fact.tag) {
          target.tags = target.tags.filter((t) => t !== fact.tag);
          assertFact(db, {
            kind: 'TagDelta',
            stratum: 4,
            at: fact.at,
            playerId: fact.targetId,
            summary: `Tag -${fact.tag} (${fact.reason})`,
            parents: [factNodeId],
          });
        }
        break;
      }
    }
  }

  // Live preview of Night/Junkie positions, Info inspections & SVG edges WITHOUT polluting provenance
  if ((currentPhase.stage === 'Night' || currentPhase.stage === 'Junkie') && currentPhase.day > 0) {
    const combined = [...nightActionsBuffer, ...junkieActionsBuffer];
    currentHouseOccupancy = computeNightPositions(db, currentPhase.day, combined, false);

    for (const e of combined) {
      const f = e.fact;
      if (f.skipped || f.targetIds.length === 0) continue;
      for (const em of f.emits) {
        if (em.kind !== 'effect' || !isSubtype(ir.types, em.effectType, 'Info')) continue;
        const mode = ir.targetModes[em.effectType] ?? 'ByPlayer';
        const rawTargetId = f.targetIds[0]!;
        const targetPlayerIds =
          mode === 'ByHouse'
            ? (currentHouseOccupancy[rawTargetId] ?? [])
            : mode === 'ByLocation'
              ? (currentHouseOccupancy[findHouseOfPlayer(currentHouseOccupancy, rawTargetId) ?? rawTargetId] ?? [])
              : [rawTargetId];

        for (const tpId of targetPlayerIds) {
          const tp = db.playersMap.get(tpId);
          if (!tp) continue;
          const auraStruct = getAuraStructForPlayer(tp, ir);
          const insp = dispatchMethod('inspect', [em.effectType, auraStruct], ir.rules, ir.types);
          const sig =
            insp.ok && insp.outcome.kind === 'AuraSignal'
              ? insp.outcome
              : { signal: 'unknown', label: 'Unbekannt', reason: 'Keine Regel' };
          tp.lastInspection = {
            byPlayerId: f.actorId,
            lens: em.effectType,
            signal: sig.signal,
            label: sig.label,
            at: f.at,
          };
        }
      }
    }

    currentNightEdges = combined
      .filter((e) => !e.fact.skipped && e.fact.targetIds.length > 0)
      .map((e) => {
        const f = e.fact;
        const firstEff = f.emits.find((em) => em.kind === 'effect');
        const mode = firstEff ? (ir.targetModes[firstEff.effectType] ?? 'ByHouse') : 'ByPlayer';
        return {
          id: `edge_${f.id}`,
          at: f.at,
          fromPlayerId: f.actorId,
          toTargetIds: f.targetIds,
          effectType: f.effectType,
          targetMode: mode,
          category: classifyEmitCategory(f.emits, ir),
          label: f.effectType,
        };
      });
  }

  // Build final immutable PlayerRuntimeState[]
  const sorted = Array.from(db.playersMap.values()).sort((a, b) => a.seatIndex - b.seatIndex);
  const druggedToday = new Set(
    (db.druggedByDay.get(currentPhase.day) ?? []).map((d) => d.playerId),
  );

  const relNames = new Set(db.relations.map((r) => r.rel));

  const players: PlayerRuntimeState[] = sorted.map((p) => {
    const relMap: Record<string, string[]> = {};
    for (const rName of relNames) {
      const targets = getRelationTargets(db, rName, p.playerId);
      if (targets.length > 0) relMap[rName] = targets;
    }
    const livingWorker = getLivingRelationTargets(db, 'worker', p.playerId)[0];
    return {
      playerId: p.playerId,
      name: p.name,
      seatIndex: p.seatIndex,
      alive: p.alive,
      diedAt: p.diedAt,
      deathCause: p.deathCause,
      roles: [...p.roles],
      resolvedTraits: getPlayerTraits(p, ir),
      tags: [...p.tags],
      inHouseId: findHouseOfPlayer(currentHouseOccupancy, p.playerId) ?? p.playerId,
      guestsInOwnHouse: (currentHouseOccupancy[p.playerId] ?? []).filter(
        (id) => id !== p.playerId,
      ),
      relations: relMap,
      loversWith: relMap['lover'] ?? [],
      designatedWorkerId: livingWorker,
      pimpId: getDirectedRelationSource(db, 'worker', p.playerId),
      druggedDay: druggedToday.has(p.playerId) ? currentPhase.day : undefined,
      buffs: [
        ...db.buffs
          .filter(
            (b) =>
              b.playerId === p.playerId &&
              !b.consumed &&
              (b.persistent || b.grantedDay === currentPhase.day),
          )
          .map((b) => b.kind),
        ...db.grantedDefenses
          .filter((gd) => gd.playerId === p.playerId)
          .map((gd) => gd.defenseType),
      ],
      protectedBy: p.protectedBy,
      bittenPending: p.bittenPending,
      lastInspection: p.lastInspection,
    };
  });

  const voteQuota = db.voteQuotaByDay.get(currentPhase.day) ?? 1;
  const lynchesUsedToday = log.filter(
    (f) => f.kind === 'Lynched' && f.at.day === currentPhase.day && f.at.stage === 'Vote',
  ).length;
  const morningAnnouncements = (db.announcementsByDay.get(currentPhase.day) ?? []).map(
    (a) => a.text,
  );

  return {
    currentPhase,
    players,
    houseOccupancy: currentHouseOccupancy,
    activeSwaps: [],
    voteQuota,
    lynchesUsedToday,
    morningAnnouncements,
    edges: currentNightEdges,
    provenance: db.provenance,
    provenanceOrder: db.provenanceOrder,
    playerOutcomeNodes: db.playerOutcomeNodes,
    pendingPrompts: [],
    reactivePrompts,
    phaseReports,
    latestReport: phaseReports[phaseReports.length - 1],
  };
}

export function evaluateSpeculativeNight(
  log: readonly GroundFact[],
  ir: CompiledProgram,
): EvaluationResult {
  const current = evaluateLog(log, ir);
  if (current.currentPhase.stage !== 'Night' && current.currentPhase.stage !== 'Junkie') {
    return current;
  }
  const virtualFacts: GroundFact[] = [];
  if (current.currentPhase.stage === 'Night') {
    virtualFacts.push({
      id: '__speculative_junkie__',
      seq: log.length + 1,
      kind: 'PhaseReached',
      at: { day: current.currentPhase.day, stage: 'Junkie' },
    });
  }
  virtualFacts.push({
    id: '__speculative_dawn__',
    seq: log.length + 2,
    kind: 'PhaseReached',
    at: { day: current.currentPhase.day, stage: 'Dawn' },
  });
  return evaluateLog([...log, ...virtualFacts], ir);
}

export function sliceProvenanceForPlayer(
  result: EvaluationResult,
  playerId: string,
): readonly ProvenanceNode[] {
  const allForPlayer = (result.playerOutcomeNodes[playerId] ?? [])
    .map((id) => result.provenance[id])
    .filter((n): n is ProvenanceNode => Boolean(n))
    .filter((n) => n.playerId === playerId);

  const PRIMARY_KINDS = new Set<ProvenanceKind>([
    'Died',
    'WinAlert',
    'Survived',
    'DeferredTrigger',
    'EmptyHouseMiss',
    'DefenseGranted',
  ]);
  const SECONDARY_KINDS = new Set<ProvenanceKind>([
    'InspectResult',
    'InHouse',
    'HousePull',
    'Drugged',
    'RelationLinked',
    'KillClaim',
    'SaveClaim',
  ]);

  let roots = allForPlayer.filter(
    (n) =>
      PRIMARY_KINDS.has(n.kind) ||
      (n.kind === 'GroundFact' && n.summary.startsWith('DM-Override')),
  );
  if (roots.length === 0) {
    roots = allForPlayer.filter((n) => SECONDARY_KINDS.has(n.kind));
  }
  if (roots.length === 0) {
    roots = allForPlayer;
  }

  const visited = new Set<string>();
  const stack = roots.map((r) => r.id);

  while (stack.length > 0) {
    const id = stack.pop()!;
    if (visited.has(id)) continue;
    const node = result.provenance[id];
    if (!node) continue;
    visited.add(id);
    for (const parentId of node.parents) {
      if (!visited.has(parentId)) stack.push(parentId);
    }
  }

  return result.provenanceOrder
    .filter((id) => visited.has(id))
    .map((id) => result.provenance[id]!)
    .sort((a, b) => {
      const rank = (k: ProvenanceKind): number =>
        k === 'Died' || k === 'Survived' || k === 'WinAlert' ? 1 : 0;
      return rank(a.kind) - rank(b.kind);
    });
}

export function getCausalSpotlightForPlayer(
  result: EvaluationResult,
  playerId: string,
): { readonly edgeIds: ReadonlySet<string>; readonly playerIds: ReadonlySet<string> } {
  const chain = sliceProvenanceForPlayer(result, playerId);
  const edgeIds = new Set<string>();
  const playerIds = new Set<string>([playerId]);

  for (const node of chain) {
    if (node.playerId) playerIds.add(node.playerId);
    if (node.houseId) playerIds.add(node.houseId);
    if (node.kind === 'GroundFact' && node.factId) {
      const edgeId = `edge_${node.factId}`;
      edgeIds.add(edgeId);
      const edge = result.edges.find((e) => e.id === edgeId);
      if (edge) {
        playerIds.add(edge.fromPlayerId);
        edge.toTargetIds.forEach((tid) => playerIds.add(tid));
      }
    }
  }

  return { edgeIds, playerIds };
}
