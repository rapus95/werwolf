import type { CompiledProgram, PhaseTime, Stage, TargetModeKind } from '../dsl/ir.ts';
import type { EvaluationCache } from './cache.ts';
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

type WorkingPlayer = {
  playerId: string;
  name: string;
  seatIndex: number;
  alive: boolean;
  diedAt?: PhaseTime;
  deathCause?: string;
  roles: string[];
  tags: string[];
  loversWith: string[];
  protectedBy?: string;
  bittenPending?: boolean;
  lastInspection?: PlayerRuntimeState['lastInspection'];
};

type PendingClaim = {
  id: string;
  kind: string;
  sourcePlayerId: string;
  targetPlayerId: string;
  nodeId: string;
  at: PhaseTime;
};

type DeferredItem = {
  id: string;
  triggerStage: Stage;
  triggerDay: number;
  killKind: string;
  sourcePlayerId: string;
  targetPlayerId: string;
  guard: 'alive_target' | 'alive_actor' | 'always';
  nodeId: string;
};

export function resolveRoleTraits(
  roleId: string,
  ir: CompiledProgram,
): readonly string[] {
  return ir.roles[roleId]?.traits ?? [];
}

function getPlayerTraits(p: WorkingPlayer, ir: CompiledProgram): string[] {
  const set = new Set<string>();
  for (const r of p.roles) {
    for (const tr of resolveRoleTraits(r, ir)) {
      set.add(tr);
    }
  }
  return Array.from(set);
}

function getAuraStructForPlayer(p: WorkingPlayer, ir: CompiledProgram): string {
  const traits = getPlayerTraits(p, ir);
  if (traits.includes('Aura.Vampire')) return 'AuraVampire';
  if (traits.includes('Aura.Evil')) return 'AuraEvil';
  if (traits.includes('Aura.Neutral')) return 'AuraNeutral';
  return 'AuraGood';
}

function samePhase(a: PhaseTime, b: PhaseTime): boolean {
  return a.day === b.day && a.stage === b.stage;
}

function edgeCategoryForEffect(
  effectType: string,
  ir: CompiledProgram,
): NightEdge['category'] {
  if (effectType === 'Visit') return 'visit';
  if (isSubtype(ir.types, effectType, 'Route')) return 'route';
  if (isSubtype(ir.types, effectType, 'Lethal')) return 'attack';
  if (isSubtype(ir.types, effectType, 'Defense')) return 'defense';
  if (isSubtype(ir.types, effectType, 'Info')) return 'inspect';
  return 'relation';
}

export function evaluateLog(
  log: readonly GroundFact[],
  ir: CompiledProgram,
  options?: { readonly cache?: EvaluationCache },
): EvaluationResult {
  void options;

  const playersMap = new Map<string, WorkingPlayer>();
  const playerOrder: string[] = [];
  const provenance: Record<string, ProvenanceNode> = {};
  const provenanceOrder: string[] = [];
  const playerOutcomeNodes: Record<string, string[]> = {};
  const phaseReports: PhaseReport[] = [];

  let nodeSeq = 0;
  let currentPhase: PhaseTime = { day: 0, stage: 'Day' };

  const addProv = (node: Omit<ProvenanceNode, 'id'>): string => {
    nodeSeq += 1;
    const id = `pn_${nodeSeq}`;
    provenance[id] = { id, ...node };
    provenanceOrder.push(id);
    if (node.playerId) {
      if (!playerOutcomeNodes[node.playerId]) playerOutcomeNodes[node.playerId] = [];
      playerOutcomeNodes[node.playerId]!.push(id);
    }
    return id;
  };

  const linkPlayerOutcome = (playerId: string, nodeId: string): void => {
    if (!playerOutcomeNodes[playerId]) playerOutcomeNodes[playerId] = [];
    if (!playerOutcomeNodes[playerId]!.includes(nodeId)) {
      playerOutcomeNodes[playerId]!.push(nodeId);
    }
  };

  const deferredItems: DeferredItem[] = [];
  const activeNightKills: PendingClaim[] = [];
  const activeNightSaves: PendingClaim[] = [];
  const amorLinkNodes = new Map<string, string>(); // sorted "A|B" -> nodeId
  let currentNightEdges: NightEdge[] = [];
  let currentHouseOccupancy: Record<string, string[]> = {};
  let currentSwaps: { a: string; b: string; byPlayerId: string; nodeId: string }[] = [];
  let nightActionsBuffer: { fact: GroundFact & { kind: 'ActionLogged' }; nodeId: string }[] = [];
  let reactivePrompts: ScheduledPrompt[] = [];

  const sortedPlayers = (): WorkingPlayer[] =>
    Array.from(playersMap.values()).sort((a, b) => a.seatIndex - b.seatIndex);

  const buildNightOccupancy = (at: PhaseTime): Record<string, string[]> => {
    const occ: Record<string, string[]> = {};
    const inHouseNodeByPlayer = new Map<string, string>();

    for (const p of sortedPlayers()) {
      if (p.alive) {
        occ[p.playerId] = [p.playerId];
      } else {
        occ[p.playerId] = [];
      }
    }

    // Apply Visit facts from this night
    const visitedBy = new Map<string, { targetHouseId: string; factNodeId: string }>();
    for (const entry of nightActionsBuffer) {
      const f = entry.fact;
      if (f.skipped || f.targetIds.length === 0) continue;
      if (f.effectType === 'Visit') {
        const targetHouseId = f.targetIds[0]!;
        const actor = playersMap.get(f.actorId);
        if (actor && actor.alive) {
          visitedBy.set(actor.playerId, { targetHouseId, factNodeId: entry.nodeId });
        }
      }
    }

    for (const [visitorId, info] of visitedBy.entries()) {
      // Leave own house
      occ[visitorId] = (occ[visitorId] ?? []).filter((id) => id !== visitorId);
      // Enter target house
      if (!occ[info.targetHouseId]) occ[info.targetHouseId] = [];
      occ[info.targetHouseId]!.push(visitorId);

      const nId = addProv({
        kind: 'InHouse',
        at,
        playerId: visitorId,
        houseId: info.targetHouseId,
        summary: `${visitorId} übernachtet im Haus von ${info.targetHouseId}`,
        parents: [info.factNodeId],
      });
      inHouseNodeByPlayer.set(visitorId, nId);
    }

    // Store implicit home occupancy node reference lazily only when needed or for lookup
    void inHouseNodeByPlayer;
    return occ;
  };

  const findLastInHouseNodeForPlayer = (playerId: string, at: PhaseTime): string | null => {
    for (let i = provenanceOrder.length - 1; i >= 0; i -= 1) {
      const n = provenance[provenanceOrder[i]!]!;
      if (n.kind === 'InHouse' && n.playerId === playerId && samePhase(n.at, at)) {
        return n.id;
      }
    }
    return null;
  };

  const buildNightSwaps = (at: PhaseTime): typeof currentSwaps => {
    const swaps: typeof currentSwaps = [];
    for (const entry of nightActionsBuffer) {
      const f = entry.fact;
      if (f.skipped || f.targetIds.length < 2) continue;
      if (f.effectType === 'SwapHouses' || isSubtype(ir.types, f.effectType, 'Route')) {
        const a = f.targetIds[0]!;
        const b = f.targetIds[1]!;
        const swapNodeId = addProv({
          kind: 'HouseSwap',
          at,
          playerId: f.actorId,
          summary: `${f.actorId} tauscht Häuser: ${a} ⇄ ${b}`,
          parents: [entry.nodeId],
        });
        linkPlayerOutcome(a, swapNodeId);
        linkPlayerOutcome(b, swapNodeId);
        swaps.push({ a, b, byPlayerId: f.actorId, nodeId: swapNodeId });
      }
    }
    return swaps;
  };

  const findSwapForHouse = (
    houseId: string,
    swaps: typeof currentSwaps,
  ): { swappedTo: string; swapNodeId: string } | null => {
    let cur = houseId;
    let lastSwapNode: string | null = null;
    for (const s of swaps) {
      if (s.a === cur) {
        cur = s.b;
        lastSwapNode = s.nodeId;
      } else if (s.b === cur) {
        cur = s.a;
        lastSwapNode = s.nodeId;
      }
    }
    if (cur !== houseId && lastSwapNode !== null) {
      return { swappedTo: cur, swapNodeId: lastSwapNode };
    }
    return null;
  };

  const runResolutionWaves = (
    at: PhaseTime,
    initialKills: PendingClaim[],
    saves: PendingClaim[],
    report: {
      deaths: { playerId: string; cause: string; nodeId: string }[];
      saved: { playerId: string; by: string; nodeId: string }[];
      emptyMisses: { houseId: string; effectType: string; nodeId: string }[];
      winAlerts: { playerId: string; roleId: string; message: string }[];
    },
  ): void => {
    let waveKills = [...initialKills];
    let guardSteps = 0;

    while (waveKills.length > 0 && guardSteps < 64) {
      guardSteps += 1;
      const killsByPlayer = new Map<string, PendingClaim[]>();
      for (const k of waveKills) {
        if (!killsByPlayer.has(k.targetPlayerId)) killsByPlayer.set(k.targetPlayerId, []);
        killsByPlayer.get(k.targetPlayerId)!.push(k);
      }

      const newlyDied: { playerId: string; cause: string; diedNodeId: string }[] = [];

      for (const [playerId, kills] of killsByPlayer.entries()) {
        const player = playersMap.get(playerId);
        if (!player || !player.alive) continue;

        const playerSaves = saves.filter((s) => s.targetPlayerId === playerId);
        const piercingNodes: string[] = [];
        const blockingNodes: string[] = [];
        let lethalCause = '';
        let savedByDesc = '';

        for (const kill of kills) {
          if (playerSaves.length === 0) {
            const d = dispatchMethod('resolve', [kill.kind, 'NoDefense'], ir.rules, ir.types);
            const reason = d.ok && 'reason' in d.outcome ? d.outcome.reason : 'Kein Schutz';
            const resId = addProv({
              kind: 'Resolution',
              at,
              playerId,
              summary: `Pierced: ${kill.kind} → ${playerId} (${reason})`,
              ruleId: d.ok ? d.winner.id : undefined,
              ruleLayer: d.ok ? d.winner.layer : undefined,
              overriddenRuleIds: d.ok ? d.overridden.map((r) => r.id) : undefined,
              parents: [kill.nodeId],
            });
            piercingNodes.push(resId);
            lethalCause = kill.kind;
          } else {
            let blockedByAnySave = false;
            const localResNodes: string[] = [];
            for (const save of playerSaves) {
              const d = dispatchMethod('resolve', [kill.kind, save.kind], ir.rules, ir.types);
              const kindLabel = d.ok ? d.outcome.kind : 'Pierced';
              const reason = d.ok && 'reason' in d.outcome ? d.outcome.reason : 'Unbekannt';
              const resId = addProv({
                kind: 'Resolution',
                at,
                playerId,
                summary: `${kindLabel}: ${kill.kind} vs. ${save.kind} (${reason})`,
                ruleId: d.ok ? d.winner.id : undefined,
                ruleLayer: d.ok ? d.winner.layer : undefined,
                overriddenRuleIds: d.ok ? d.overridden.map((r) => r.id) : undefined,
                parents: [kill.nodeId, save.nodeId],
              });
              localResNodes.push(resId);
              if (d.ok && d.outcome.kind === 'Blocked') {
                blockedByAnySave = true;
                savedByDesc = `${save.kind} (${save.sourcePlayerId})`;
              }
            }
            if (blockedByAnySave) {
              blockingNodes.push(...localResNodes);
            } else {
              piercingNodes.push(...localResNodes);
              lethalCause = kill.kind;
            }
          }
        }

        if (piercingNodes.length > 0) {
          player.alive = false;
          player.diedAt = at;
          player.deathCause = lethalCause;
          player.bittenPending = false;
          const diedId = addProv({
            kind: 'Died',
            at,
            playerId,
            summary: `${playerId} stirbt (${lethalCause})`,
            parents: piercingNodes,
          });
          report.deaths.push({ playerId, cause: lethalCause, nodeId: diedId });
          newlyDied.push({ playerId, cause: lethalCause, diedNodeId: diedId });
        } else if (blockingNodes.length > 0) {
          const survId = addProv({
            kind: 'Survived',
            at,
            playerId,
            summary: `${playerId} überlebt durch ${savedByDesc}`,
            parents: blockingNodes,
          });
          report.saved.push({ playerId, by: savedByDesc, nodeId: survId });
        }
      }

      // Wave 2+: Reactive death cascades (Win alerts, Lovers, Hunter)
      const nextWaveKills: PendingClaim[] = [];

      for (const dead of newlyDied) {
        const deadPlayer = playersMap.get(dead.playerId)!;

        // 1. Check role win_on (e.g. Gerber on Lynch)
        for (const rId of deadPlayer.roles) {
          const roleDef = ir.roles[rId];
          if (roleDef?.winOn && roleDef.winOn === dead.cause) {
            const msg = `${dead.playerId} (${roleDef.name}) gewinnt durch ${dead.cause}!`;
            addProv({
              kind: 'WinAlert',
              at,
              playerId: dead.playerId,
              summary: msg,
              parents: [dead.diedNodeId],
            });
            report.winAlerts.push({ playerId: dead.playerId, roleId: rId, message: msg });
          }
        }

        // 2. Lovers heartbreak cascade
        for (const partnerId of deadPlayer.loversWith) {
          const partner = playersMap.get(partnerId);
          if (partner && partner.alive) {
            const pairKey = [dead.playerId, partnerId].sort().join('|');
            const linkId = amorLinkNodes.get(pairKey);
            const parents = linkId ? [dead.diedNodeId, linkId] : [dead.diedNodeId];
            const claimNodeId = addProv({
              kind: 'KillClaim',
              at,
              playerId: partnerId,
              summary: `Liebeskummer-Kaskade: ${partnerId} verliert Partner ${dead.playerId}`,
              parents,
            });
            nextWaveKills.push({
              id: `heartbreak_${dead.playerId}_${partnerId}`,
              kind: 'Heartbreak',
              sourcePlayerId: dead.playerId,
              targetPlayerId: partnerId,
              nodeId: claimNodeId,
              at,
            });
          }
        }

        // 3. Reactive prompts (e.g. Jaeger -> hunter_shot)
        for (const rId of deadPlayer.roles) {
          const roleDef = ir.roles[rId];
          if (!roleDef) continue;
          for (const trig of roleDef.triggers) {
            if (
              trig.on.kind === 'self' &&
              trig.when.kind === 'died' &&
              trig.when.who === 'self' &&
              trig.emit.kind === 'prompt'
            ) {
              const promptId = trig.emit.promptId;
              const promptDef = roleDef.prompts.find((p) => p.id === promptId);
              if (promptDef) {
                // Check if already answered in log after or at this phase
                const answered = log.some(
                  (f) =>
                    f.kind === 'ActionLogged' &&
                    f.promptId === promptId &&
                    f.actorId === dead.playerId,
                );
                if (!answered) {
                  addProv({
                    kind: 'PendingPrompt',
                    at,
                    playerId: dead.playerId,
                    summary: `Reaktiver Prompt "${promptDef.label}" für ${dead.playerId}`,
                    parents: [dead.diedNodeId],
                  });
                  const allowedTargetIds = sortedPlayers()
                    .filter((cand) => cand.alive && cand.playerId !== dead.playerId)
                    .map((cand) => cand.playerId);
                  reactivePrompts.push({
                    promptId,
                    roleId: rId,
                    prompt: promptDef,
                    actorId: dead.playerId,
                    actorIds: [dead.playerId],
                    at,
                    allowedTargetIds,
                    reactive: true,
                    completed: false,
                  });
                }
              }
            }
          }
        }
      }

      waveKills = nextWaveKills;
    }
  };

  const fanOutNightEffects = (
    at: PhaseTime,
    report: {
      deaths: { playerId: string; cause: string; nodeId: string }[];
      saved: { playerId: string; by: string; nodeId: string }[];
      emptyMisses: { houseId: string; effectType: string; nodeId: string }[];
      winAlerts: { playerId: string; roleId: string; message: string }[];
    },
  ): void => {
    activeNightKills.length = 0;
    activeNightSaves.length = 0;

    // Clear previous night's protection tag at start of fan-out evaluation
    for (const p of playersMap.values()) {
      p.protectedBy = undefined;
    }

    currentHouseOccupancy = buildNightOccupancy(at);
    currentSwaps = buildNightSwaps(at);
    currentNightEdges = [];

    for (const entry of nightActionsBuffer) {
      const f = entry.fact;
      if (f.skipped || f.targetIds.length === 0) continue;

      const mode: TargetModeKind = ir.targetModes[f.effectType] ?? 'ByHouse';
      currentNightEdges.push({
        id: `edge_${f.id}`,
        at,
        fromPlayerId: f.actorId,
        toTargetIds: f.targetIds,
        effectType: f.effectType,
        targetMode: mode,
        category: edgeCategoryForEffect(f.effectType, ir),
        label: f.effectType,
      });

      if (f.effectType === 'Visit' || f.effectType === 'SwapHouses') {
        continue;
      }

      // Relation: AmorLink
      if (f.effectType === 'AmorLink' && f.targetIds.length >= 2) {
        const a = f.targetIds[0]!;
        const b = f.targetIds[1]!;
        const pa = playersMap.get(a);
        const pb = playersMap.get(b);
        if (pa && pb) {
          if (!pa.loversWith.includes(b)) pa.loversWith.push(b);
          if (!pb.loversWith.includes(a)) pb.loversWith.push(a);
          const linkNodeId = addProv({
            kind: 'LinkPair',
            at,
            playerId: a,
            summary: `Amor verkuppelt ${a} 💘 ${b}`,
            parents: [entry.nodeId],
          });
          linkPlayerOutcome(b, linkNodeId);
          amorLinkNodes.set([a, b].sort().join('|'), linkNodeId);
        }
        continue;
      }

      // Routing check
      const rawTargetId = f.targetIds[0]!;
      const swapInfo = findSwapForHouse(rawTargetId, currentSwaps);
      const routeType = swapInfo ? 'SwapHouses' : 'NoRoute';
      const routeDispatch = dispatchMethod('reroute', [f.effectType, routeType], ir.rules, ir.types);

      let effectiveTargetId = rawTargetId;
      const baseParents: string[] = [entry.nodeId];

      if (swapInfo && routeDispatch.ok) {
        if (routeDispatch.outcome.kind === 'Redirected') {
          effectiveTargetId = swapInfo.swappedTo;
          const rId = addProv({
            kind: 'Rerouted',
            at,
            houseId: effectiveTargetId,
            playerId: effectiveTargetId,
            summary: `Umgeleitet: ${f.effectType} von Haus ${rawTargetId} → Haus ${effectiveTargetId} (${routeDispatch.outcome.reason})`,
            ruleId: routeDispatch.winner.id,
            ruleLayer: routeDispatch.winner.layer,
            overriddenRuleIds: routeDispatch.overridden.map((r) => r.id),
            parents: [entry.nodeId, swapInfo.swapNodeId],
          });
          linkPlayerOutcome(rawTargetId, rId);
          baseParents.push(rId);
        } else if (routeDispatch.outcome.kind === 'Bypassed') {
          const rId = addProv({
            kind: 'Rerouted',
            at,
            houseId: effectiveTargetId,
            playerId: effectiveTargetId,
            summary: `Direkt (Bypass): ${f.effectType} auf ${effectiveTargetId} (${routeDispatch.outcome.reason})`,
            ruleId: routeDispatch.winner.id,
            ruleLayer: routeDispatch.winner.layer,
            overriddenRuleIds: routeDispatch.overridden.map((r) => r.id),
            parents: [entry.nodeId, swapInfo.swapNodeId],
          });
          baseParents.push(rId);
        } else if (routeDispatch.outcome.kind === 'BlockedRoute') {
          addProv({
            kind: 'Rerouted',
            at,
            houseId: rawTargetId,
            playerId: rawTargetId,
            summary: `Blockierte Route: ${f.effectType} (${routeDispatch.outcome.reason})`,
            ruleId: routeDispatch.winner.id,
            ruleLayer: routeDispatch.winner.layer,
            overriddenRuleIds: routeDispatch.overridden.map((r) => r.id),
            parents: [entry.nodeId, swapInfo.swapNodeId],
          });
          continue;
        }
      }

      // TargetMode expansion
      let targetPlayerIds: string[] = [];
      if (mode === 'ByHouse') {
        const occ = currentHouseOccupancy[effectiveTargetId] ?? [];
        if (occ.length === 0) {
          const missId = addProv({
            kind: 'EmptyHouseMiss',
            at,
            houseId: effectiveTargetId,
            playerId: effectiveTargetId,
            summary: `${f.effectType} trifft leeres Haus von ${effectiveTargetId} (niemand anwesend)`,
            parents: baseParents,
          });
          report.emptyMisses.push({
            houseId: effectiveTargetId,
            effectType: f.effectType,
            nodeId: missId,
          });
          continue;
        }
        targetPlayerIds = [...occ];
      } else {
        const p = playersMap.get(effectiveTargetId);
        if (p && p.alive) targetPlayerIds = [effectiveTargetId];
      }

      // Info / Aura inspection
      if (isSubtype(ir.types, f.effectType, 'Info')) {
        for (const tpId of targetPlayerIds) {
          const tp = playersMap.get(tpId);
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
            at,
          };
          const inspNodeId = addProv({
            kind: 'InspectResult',
            at,
            playerId: tpId,
            summary: `${f.effectType}(${tpId}) → ${sig.label} (${sig.reason})`,
            ruleId: insp.ok ? insp.winner.id : undefined,
            ruleLayer: insp.ok ? insp.winner.layer : undefined,
            overriddenRuleIds: insp.ok ? insp.overridden.map((r) => r.id) : undefined,
            parents: baseParents,
          });
          linkPlayerOutcome(f.actorId, inspNodeId);
        }
        continue;
      }

      // Check if effectType triggers a deferred phase rule (e.g. VampireBite -> PostVote)
      const actorPlayer = playersMap.get(f.actorId);
      let deferredTriggerRule: { stage: Stage; guard: 'alive_target' | 'alive_actor' | 'always'; killKind: string } | null = null;
      if (actorPlayer) {
        for (const rId of actorPlayer.roles) {
          const rDef = ir.roles[rId];
          if (!rDef) continue;
          for (const tr of rDef.triggers) {
            if (
              tr.on.kind === 'effect' &&
              tr.on.effectType === f.effectType &&
              tr.when.kind === 'phase_reached' &&
              tr.emit.kind === 'kill'
            ) {
              deferredTriggerRule = {
                stage: tr.when.stage,
                guard: tr.when.guard,
                killKind: tr.emit.killKind,
              };
            }
          }
        }
      }

      for (const tpId of targetPlayerIds) {
        const parents = [...baseParents];
        const inHouseNode = findLastInHouseNodeForPlayer(tpId, at);
        if (inHouseNode) parents.push(inHouseNode);

        if (deferredTriggerRule) {
          const tp = playersMap.get(tpId);
          if (tp) tp.bittenPending = true;
          const defNodeId = addProv({
            kind: 'DeferredTrigger',
            at,
            playerId: tpId,
            houseId: mode === 'ByHouse' ? effectiveTargetId : undefined,
            summary: `Verzögert bis ${deferredTriggerRule.stage}(${at.day}): ${deferredTriggerRule.killKind} trifft ${tpId} (gebunden in ${at.stage} ${at.day})`,
            parents,
          });
          deferredItems.push({
            id: `def_${f.id}_${tpId}`,
            triggerStage: deferredTriggerRule.stage,
            triggerDay: at.day,
            killKind: deferredTriggerRule.killKind,
            sourcePlayerId: f.actorId,
            targetPlayerId: tpId,
            guard: deferredTriggerRule.guard,
            nodeId: defNodeId,
          });
        } else if (isSubtype(ir.types, f.effectType, 'Lethal')) {
          const claimNodeId = addProv({
            kind: 'KillClaim',
            at,
            playerId: tpId,
            houseId: mode === 'ByHouse' ? effectiveTargetId : undefined,
            summary: `KillClaim(${f.effectType}) von ${f.actorId} gegen ${tpId}`,
            parents,
          });
          activeNightKills.push({
            id: `kill_${f.id}_${tpId}`,
            kind: f.effectType,
            sourcePlayerId: f.actorId,
            targetPlayerId: tpId,
            nodeId: claimNodeId,
            at,
          });
        } else if (isSubtype(ir.types, f.effectType, 'Defense')) {
          const tp = playersMap.get(tpId);
          if (tp) tp.protectedBy = f.effectType;
          const saveNodeId = addProv({
            kind: 'SaveClaim',
            at,
            playerId: tpId,
            houseId: mode === 'ByHouse' ? effectiveTargetId : undefined,
            summary: `SaveClaim(${f.effectType}) von ${f.actorId} für ${tpId}`,
            parents,
          });
          activeNightSaves.push({
            id: `save_${f.id}_${tpId}`,
            kind: f.effectType,
            sourcePlayerId: f.actorId,
            targetPlayerId: tpId,
            nodeId: saveNodeId,
            at,
          });
        }
      }
    }
  };

  // Process log chronologically
  let nightEvaluated = false;

  const ensureNightFannedOut = (nightAt: PhaseTime): void => {
    if (nightEvaluated) return;
    nightEvaluated = true;
    const dummyReport = { deaths: [], saved: [], emptyMisses: [], winAlerts: [] };
    fanOutNightEffects(nightAt, dummyReport);
    if (dummyReport.emptyMisses.length > 0) {
      phaseReports.push({
        at: nightAt,
        deaths: [],
        saved: [],
        emptyMisses: dummyReport.emptyMisses,
        winAlerts: [],
      });
    }
  };

  for (const fact of log) {
    const factNodeId = addProv({
      kind: 'GroundFact',
      at: 'at' in fact ? fact.at : currentPhase,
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
        linkPlayerOutcome(tId, factNodeId);
      }
    }

    switch (fact.kind) {
      case 'PlayerAdded': {
        if (!playersMap.has(fact.playerId)) {
          playersMap.set(fact.playerId, {
            playerId: fact.playerId,
            name: fact.name,
            seatIndex: fact.seatIndex,
            alive: true,
            roles: [],
            tags: [],
            loversWith: [],
          });
          playerOrder.push(fact.playerId);
        }
        break;
      }
      case 'SeatsReordered': {
        fact.order.forEach((pId, idx) => {
          const p = playersMap.get(pId);
          if (p) p.seatIndex = idx;
        });
        break;
      }
      case 'RoleAssigned': {
        const p = playersMap.get(fact.playerId);
        if (p && !p.roles.includes(fact.roleId)) {
          p.roles.push(fact.roleId);
        }
        break;
      }
      case 'RoleRemoved': {
        const p = playersMap.get(fact.playerId);
        if (p) {
          p.roles = p.roles.filter((r) => r !== fact.roleId);
        }
        break;
      }
      case 'PhaseReached': {
        // Leaving Night -> fan out night actions before resolving Dawn
        if (currentPhase.stage === 'Night' && fact.at.stage !== 'Night') {
          ensureNightFannedOut(currentPhase);
        }

        currentPhase = fact.at;

        if (fact.at.stage === 'Night') {
          nightActionsBuffer = [];
          activeNightKills.length = 0;
          activeNightSaves.length = 0;
          currentNightEdges = [];
          currentSwaps = [];
          nightEvaluated = false;
          currentHouseOccupancy = {};
          for (const p of sortedPlayers()) {
            currentHouseOccupancy[p.playerId] = p.alive ? [p.playerId] : [];
          }
        } else if (fact.at.stage === 'Dawn') {
          const report: {
            deaths: { playerId: string; cause: string; nodeId: string }[];
            saved: { playerId: string; by: string; nodeId: string }[];
            emptyMisses: { houseId: string; effectType: string; nodeId: string }[];
            winAlerts: { playerId: string; roleId: string; message: string }[];
          } = { deaths: [], saved: [], emptyMisses: [], winAlerts: [] };
          // Carry forward any emptyMisses logged from Night(k)
          const nightReport = phaseReports.find((r) =>
            samePhase(r.at, { day: fact.at.day, stage: 'Night' }),
          );
          if (nightReport) {
            report.emptyMisses.push(...nightReport.emptyMisses);
          }

          runResolutionWaves(fact.at, activeNightKills, activeNightSaves, report);
          phaseReports.push({ at: fact.at, ...report });
        } else if (fact.at.stage === 'PostVote') {
          // Activate deferred triggers matching PostVote(day)
          const due = deferredItems.filter(
            (d) => d.triggerStage === 'PostVote' && d.triggerDay === fact.at.day,
          );
          const kills: PendingClaim[] = [];
          for (const d of due) {
            const target = playersMap.get(d.targetPlayerId);
            const actor = playersMap.get(d.sourcePlayerId);
            if (d.guard === 'alive_target' && (!target || !target.alive)) {
              if (target) target.bittenPending = false;
              continue;
            }
            if (d.guard === 'alive_actor' && (!actor || !actor.alive)) {
              if (target) target.bittenPending = false;
              continue;
            }
            const kcId = addProv({
              kind: 'KillClaim',
              at: fact.at,
              playerId: d.targetPlayerId,
              summary: `Ausgelöster Trigger (${d.killKind}) gegen ${d.targetPlayerId}`,
              parents: [d.nodeId, factNodeId],
            });
            kills.push({
              id: `trig_${d.id}`,
              kind: d.killKind,
              sourcePlayerId: d.sourcePlayerId,
              targetPlayerId: d.targetPlayerId,
              nodeId: kcId,
              at: fact.at,
            });
          }
          const report = { deaths: [], saved: [], emptyMisses: [], winAlerts: [] };
          runResolutionWaves(fact.at, kills, [], report);
          phaseReports.push({ at: fact.at, ...report });
        }
        break;
      }
      case 'ActionLogged': {
        if (fact.at.stage === 'Night') {
          nightActionsBuffer.push({ fact, nodeId: factNodeId });
          nightEvaluated = false;
        } else if (!fact.skipped && fact.targetIds.length > 0) {
          // Reactive or daytime action (e.g. HunterShot in Dawn/PostVote)
          if (isSubtype(ir.types, fact.effectType, 'Lethal')) {
            const targetId = fact.targetIds[0]!;
            const kcId = addProv({
              kind: 'KillClaim',
              at: fact.at,
              playerId: targetId,
              summary: `Reaktiver KillClaim(${fact.effectType}) von ${fact.actorId} gegen ${targetId}`,
              parents: [factNodeId],
            });
            const report = { deaths: [], saved: [], emptyMisses: [], winAlerts: [] };
            runResolutionWaves(
              fact.at,
              [
                {
                  id: `react_${fact.id}`,
                  kind: fact.effectType,
                  sourcePlayerId: fact.actorId,
                  targetPlayerId: targetId,
                  nodeId: kcId,
                  at: fact.at,
                },
              ],
              [],
              report,
            );
            // Clear fulfilled reactive prompt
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
        const kcId = addProv({
          kind: 'KillClaim',
          at: fact.at,
          playerId: fact.targetId,
          summary: `Abstimmungs-Urteil (Lynch) gegen ${fact.targetId}`,
          parents: [factNodeId],
        });
        const report = { deaths: [], saved: [], emptyMisses: [], winAlerts: [] };
        runResolutionWaves(
          fact.at,
          [
            {
              id: `lynch_${fact.id}`,
              kind: 'Lynch',
              sourcePlayerId: 'village',
              targetPlayerId: fact.targetId,
              nodeId: kcId,
              at: fact.at,
            },
          ],
          [],
          report,
        );
        phaseReports.push({ at: fact.at, ...report });
        break;
      }
      case 'DMOverride': {
        const target = playersMap.get(fact.targetId);
        if (!target) break;
        if (fact.action === 'kill' && target.alive) {
          const kcId = addProv({
            kind: 'KillClaim',
            at: fact.at,
            playerId: fact.targetId,
            summary: `DM-Override (Tötung): ${fact.reason}`,
            parents: [factNodeId],
          });
          const report = { deaths: [], saved: [], emptyMisses: [], winAlerts: [] };
          runResolutionWaves(
            fact.at,
            [
              {
                id: `dm_${fact.id}`,
                kind: 'Heartbreak',
                sourcePlayerId: 'DM',
                targetPlayerId: fact.targetId,
                nodeId: kcId,
                at: fact.at,
              },
            ],
            [],
            report,
          );
          if (report.deaths.length > 0) {
            phaseReports.push({ at: fact.at, ...report });
          }
        } else if (fact.action === 'revive') {
          target.alive = true;
          target.diedAt = undefined;
          target.deathCause = undefined;
          addProv({
            kind: 'Survived',
            at: fact.at,
            playerId: fact.targetId,
            summary: `DM-Override: ${fact.targetId} wiederbelebt (${fact.reason})`,
            parents: [factNodeId],
          });
        } else if (fact.action === 'add_tag' && fact.tag) {
          if (!target.tags.includes(fact.tag)) target.tags.push(fact.tag);
          addProv({
            kind: 'TagDelta',
            at: fact.at,
            playerId: fact.targetId,
            summary: `Tag +${fact.tag} (${fact.reason})`,
            parents: [factNodeId],
          });
        } else if (fact.action === 'remove_tag' && fact.tag) {
          target.tags = target.tags.filter((t) => t !== fact.tag);
          addProv({
            kind: 'TagDelta',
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

  // If still inside Night, run live spatial + routing + fan-out preview for UI arrows & occupancy
  if (currentPhase.stage === 'Night' && !nightEvaluated) {
    ensureNightFannedOut(currentPhase);
  }

  // Build final immutable PlayerRuntimeState[]
  const whereIsPlayer = new Map<string, string>();
  for (const [houseId, occupants] of Object.entries(currentHouseOccupancy)) {
    for (const occId of occupants) {
      whereIsPlayer.set(occId, houseId);
    }
  }

  const players: PlayerRuntimeState[] = sortedPlayers().map((p) => ({
    playerId: p.playerId,
    name: p.name,
    seatIndex: p.seatIndex,
    alive: p.alive,
    diedAt: p.diedAt,
    deathCause: p.deathCause,
    roles: [...p.roles],
    resolvedTraits: getPlayerTraits(p, ir),
    tags: [...p.tags],
    inHouseId: whereIsPlayer.get(p.playerId) ?? p.playerId,
    guestsInOwnHouse: (currentHouseOccupancy[p.playerId] ?? []).filter(
      (id) => id !== p.playerId,
    ),
    loversWith: [...p.loversWith],
    protectedBy: p.protectedBy,
    bittenPending: p.bittenPending,
    lastInspection: p.lastInspection,
  }));

  return {
    currentPhase,
    players,
    houseOccupancy: currentHouseOccupancy,
    activeSwaps: currentSwaps.map((s) => ({ a: s.a, b: s.b, byPlayerId: s.byPlayerId })),
    edges: currentNightEdges,
    provenance,
    provenanceOrder,
    playerOutcomeNodes,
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
  if (current.currentPhase.stage !== 'Night') {
    return current;
  }
  const virtualDawn: GroundFact = {
    id: '__speculative_dawn__',
    seq: log.length + 1,
    kind: 'PhaseReached',
    at: { day: current.currentPhase.day, stage: 'Dawn' },
  };
  return evaluateLog([...log, virtualDawn], ir);
}

export function sliceProvenanceForPlayer(
  result: EvaluationResult,
  playerId: string,
): readonly ProvenanceNode[] {
  const roots = result.playerOutcomeNodes[playerId] ?? [];
  const visited = new Set<string>();
  const stack = [...roots];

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
