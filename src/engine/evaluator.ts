import type { CompiledProgram, PhaseTime } from '../dsl/ir.ts';
import type { EvaluationCache } from './cache.ts';
import {
  assertFact,
  computeStratum1NightOccupancy,
  createDatalogState,
  evaluateStratum2DrugsAndPulls,
  executeStratum4DeathsAndCascades,
  expandCycleClaimsAndDefenses,
  findHouseOfPlayer,
  getAuraStructForPlayer,
  getLivingDesignatedWorker,
  getLoverPartners,
  getPlayerTraits,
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

function samePhase(a: PhaseTime, b: PhaseTime): boolean {
  return a.day === b.day && a.stage === b.stage;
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

  const ensureCycleExpandedAndResolved = (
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

    const nightOcc = computeStratum1NightOccupancy(
      db,
      ir,
      { day, stage: 'Night' },
      nightActionsBuffer,
    );
    const finalOcc = evaluateStratum2DrugsAndPulls(
      db,
      ir,
      day,
      nightOcc,
      junkieActionsBuffer,
      drugsDispatchedDays,
    );
    currentHouseOccupancy = finalOcc;
    currentNightEdges = [];

    expandCycleClaimsAndDefenses(
      db,
      ir,
      day,
      [...nightActionsBuffer, ...junkieActionsBuffer],
      finalOcc,
      reportOut.emptyMisses,
      currentNightEdges,
    );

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
        fact.kind === 'PlayerAdded' || fact.kind === 'RoleAssigned' || fact.kind === 'RoleRemoved'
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
          const nightOcc = computeStratum1NightOccupancy(
            db,
            ir,
            { day: fact.at.day, stage: 'Night' },
            nightActionsBuffer,
          );
          currentHouseOccupancy = evaluateStratum2DrugsAndPulls(
            db,
            ir,
            fact.at.day,
            nightOcc,
            junkieActionsBuffer,
            drugsDispatchedDays,
          );
        } else if (fact.at.stage === 'Dawn') {
          const report = {
            deaths: [],
            saved: [],
            emptyMisses: [],
            announcements: [],
            winAlerts: [],
          };
          ensureCycleExpandedAndResolved(fact.at.day, fact.at, report);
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
        // Immediate Stratum-0 relation effects when logged in Night/Junkie
        if (!fact.skipped && fact.targetIds.length > 0) {
          if (fact.effectType === 'GiveDrugs') {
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
          } else if (fact.effectType === 'DesignateWorker') {
            const workerId = fact.targetIds[0]!;
            const desNode = assertFact(db, {
              kind: 'DesignatedWorker',
              stratum: 0,
              at: fact.at,
              playerId: fact.actorId,
              summary: `${fact.actorId} designiert ${workerId} als Zwangsprostituierte`,
              parents: [factNodeId],
            });
            linkPlayerOutcome(db, workerId, desNode);
            db.designatedByPimp.set(fact.actorId, { workerId, nodeId: desNode });
          } else if (fact.effectType === 'AmorLink' && fact.targetIds.length >= 2) {
            const a = fact.targetIds[0]!;
            const b = fact.targetIds[1]!;
            const linkNode = assertFact(db, {
              kind: 'LinkPair',
              stratum: 0,
              at: fact.at,
              playerId: a,
              summary: `Amor verkuppelt ${a} 💘 ${b}`,
              parents: [factNodeId],
            });
            linkPlayerOutcome(db, b, linkNode);
            db.loverEdges.push({ a, b, nodeId: linkNode });
          }
        }

        if (fact.at.stage === 'Night') {
          nightActionsBuffer.push({ fact, nodeId: factNodeId });
        } else if (fact.at.stage === 'Junkie') {
          junkieActionsBuffer.push({ fact, nodeId: factNodeId });
        } else if (!fact.skipped && fact.targetIds.length > 0) {
          // Day / Dawn reactive actions (e.g., InquisitorBurn in Day, HunterShot in Dawn)
          const targetId = fact.targetIds[0]!;
          if (fact.effectType === 'InquisitorBurn') {
            const tp = db.playersMap.get(targetId);
            if (tp) {
              const auraStruct = getAuraStructForPlayer(tp, ir);
              const insp = dispatchMethod(
                'inspect',
                ['InquisitorLens', auraStruct],
                ir.rules,
                ir.types,
              );
              const sig =
                insp.ok && insp.outcome.kind === 'AuraSignal'
                  ? insp.outcome
                  : { signal: 'unknown', label: 'Unbekannt', reason: 'Keine Regel' };
              tp.lastInspection = {
                byPlayerId: fact.actorId,
                lens: 'InquisitorLens',
                signal: sig.signal,
                label: sig.label,
                at: fact.at,
              };
              const inspNode = assertFact(db, {
                kind: 'InspectResult',
                stratum: 4,
                at: fact.at,
                playerId: targetId,
                summary: `Inquisitor-Enthüllung (${targetId}): ${sig.label} (${sig.reason})`,
                ruleId: insp.ok ? insp.winner.id : undefined,
                ruleLayer: insp.ok ? insp.winner.layer : undefined,
                parents: [factNodeId],
              });
              linkPlayerOutcome(db, fact.actorId, inspNode);
            }
          }

          if (isSubtype(ir.types, fact.effectType, 'Lethal')) {
            const kcId = assertFact(db, {
              kind: 'KillClaim',
              stratum: 4,
              at: fact.at,
              playerId: targetId,
              summary: `${fact.effectType} von ${fact.actorId} gegen ${targetId}`,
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
                  id: `imm_${fact.id}`,
                  originDay: fact.at.day,
                  dueStage: fact.at.stage as 'Dawn' | 'Day' | 'Vote' | 'PostVote',
                  kind: fact.effectType,
                  sourcePlayerId: fact.actorId,
                  targetPlayerId: targetId,
                  nodeId: kcId,
                  resolved: false,
                },
              ],
              log,
              reactivePrompts,
              report,
            );
            reactivePrompts = reactivePrompts.filter(
              (rp) => !(rp.promptId === fact.promptId && rp.actorId === fact.actorId),
            );
            if (report.deaths.length > 0 || report.winAlerts.length > 0) {
              phaseReports.push({ at: fact.at, ...report });
            }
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
                kind: 'Heartbreak',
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

  // Live preview of current Night/Junkie occupancy & edges before Dawn arrives
  if ((currentPhase.stage === 'Night' || currentPhase.stage === 'Junkie') && currentPhase.day > 0) {
    const previewDb = createDatalogState();
    // Lightweight snapshot of live spatial edges & occupancy directly on current db
    const nightOcc = computeStratum1NightOccupancy(
      db,
      ir,
      { day: currentPhase.day, stage: 'Night' },
      nightActionsBuffer,
    );
    currentHouseOccupancy =
      currentPhase.stage === 'Junkie'
        ? evaluateStratum2DrugsAndPulls(
            db,
            ir,
            currentPhase.day,
            nightOcc,
            junkieActionsBuffer,
            drugsDispatchedDays,
          )
        : nightOcc;
    void previewDb;

    // Live-evaluate Info lenses (e.g. SeerLens) during Night/Junkie so DM sees results immediately
    for (const e of [...nightActionsBuffer, ...junkieActionsBuffer]) {
      const f = e.fact;
      if (f.skipped || f.targetIds.length === 0 || !isSubtype(ir.types, f.effectType, 'Info')) {
        continue;
      }
      const mode = ir.targetModes[f.effectType] ?? 'ByPlayer';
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
        const insp = dispatchMethod('inspect', [f.effectType, auraStruct], ir.rules, ir.types);
        const sig =
          insp.ok && insp.outcome.kind === 'AuraSignal'
            ? insp.outcome
            : { signal: 'unknown', label: 'Unbekannt', reason: 'Keine Regel' };
        tp.lastInspection = {
          byPlayerId: f.actorId,
          lens: f.effectType,
          signal: sig.signal,
          label: sig.label,
          at: f.at,
        };
      }
    }

    currentNightEdges = [...nightActionsBuffer, ...junkieActionsBuffer]
      .filter((e) => !e.fact.skipped && e.fact.targetIds.length > 0)
      .map((e) => {
        const f = e.fact;
        const mode = ir.targetModes[f.effectType] ?? 'ByHouse';
        const cat: NightEdge['category'] =
          f.effectType === 'GiveDrugs'
            ? 'drug'
            : f.effectType === 'Visit' ||
                f.effectType === 'ForcedVisit' ||
                f.effectType === 'PullHouse' ||
                f.effectType === 'PullToDesignated'
              ? 'visit'
              : isSubtype(ir.types, f.effectType, 'Lethal')
                ? 'attack'
                : isSubtype(ir.types, f.effectType, 'Defense')
                  ? 'defense'
                  : isSubtype(ir.types, f.effectType, 'Info')
                    ? 'inspect'
                    : 'relation';
        return {
          id: `edge_${f.id}`,
          at: f.at,
          fromPlayerId: f.actorId,
          toTargetIds: f.targetIds,
          effectType: f.effectType,
          targetMode: mode,
          category: cat,
          label: f.effectType,
        };
      });
  }

  // Build final immutable PlayerRuntimeState[]
  const sorted = Array.from(db.playersMap.values()).sort((a, b) => a.seatIndex - b.seatIndex);
  const druggedToday = new Set(
    (db.druggedByDay.get(currentPhase.day) ?? []).map((d) => d.playerId),
  );
  const pimpByWorker = new Map<string, string>();
  for (const [pimpId] of db.designatedByPimp.entries()) {
    const w = getLivingDesignatedWorker(db, pimpId);
    if (w) pimpByWorker.set(w, pimpId);
  }

  const players: PlayerRuntimeState[] = sorted.map((p) => ({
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
    loversWith: getLoverPartners(db, p.playerId),
    designatedWorkerId: getLivingDesignatedWorker(db, p.playerId),
    pimpId: pimpByWorker.get(p.playerId),
    druggedDay: druggedToday.has(p.playerId) ? currentPhase.day : undefined,
    buffs: db.buffs
      .filter((b) => b.playerId === p.playerId && !b.consumed && (b.persistent || b.grantedDay === currentPhase.day))
      .map((b) => b.kind),
    protectedBy: p.protectedBy,
    bittenPending: p.bittenPending,
    lastInspection: p.lastInspection,
  }));

  const voteQuota = db.voteQuotaByDay.get(currentPhase.day) ?? 1;
  const lynchesUsedToday = log.filter(
    (f) => f.kind === 'Lynched' && f.at.day === currentPhase.day && f.at.stage === 'Vote',
  ).length;
  const morningAnnouncements = (db.announcementsByDay.get(currentPhase.day) ?? []).map(
    (a) => a.text,
  );

  void samePhase;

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
    'BuffConsumed',
  ]);
  const SECONDARY_KINDS = new Set<ProvenanceKind>([
    'InspectResult',
    'InHouse',
    'HousePull',
    'Drugged',
    'DesignatedWorker',
    'KillClaim',
    'SaveClaim',
    'LinkPair',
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
