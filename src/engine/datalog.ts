import type { CompiledProgram, PhaseTime, RoleDef } from '../dsl/ir.ts';
import { dispatchMethod, isSubtype } from './dispatch.ts';
import type {
  GroundFact,
  NightEdge,
  PlayerRuntimeState,
  ProvenanceKind,
  ProvenanceNode,
  ScheduledPrompt,
} from './types.ts';

export type WorkingPlayer = {
  playerId: string;
  name: string;
  seatIndex: number;
  alive: boolean;
  diedAt?: PhaseTime;
  deathCause?: string;
  roles: string[];
  tags: string[];
  protectedBy?: string;
  bittenPending?: boolean;
  lastInspection?: PlayerRuntimeState['lastInspection'];
};

export type ClaimFact = {
  id: string;
  originDay: number;
  dueStage: 'Dawn' | 'Day' | 'Vote' | 'PostVote';
  kind: string;
  sourcePlayerId: string;
  targetPlayerId: string;
  nodeId: string;
  resolved: boolean;
};

export type DefenseFact = {
  id: string;
  originDay: number;
  kind: string;
  sourcePlayerId: string;
  targetPlayerId: string;
  nodeId: string;
  passive: boolean;
  sacrificing: boolean;
};

export type BuffFact = {
  id: string;
  playerId: string;
  kind: string;
  grantedDay: number;
  persistent: boolean;
  consumed: boolean;
  nodeId: string;
};

export type DatalogState = {
  readonly playersMap: Map<string, WorkingPlayer>;
  readonly provenance: Record<string, ProvenanceNode>;
  readonly provenanceOrder: string[];
  readonly playerOutcomeNodes: Record<string, string[]>;
  readonly designatedByPimp: Map<string, { workerId: string; nodeId: string }>;
  readonly loverEdges: { a: string; b: string; nodeId: string }[];
  readonly druggedByDay: Map<number, { playerId: string; nodeId: string }[]>;
  readonly unlockedDrugPrompts: Map<string, Set<string>>; // key: `${day}:${playerId}`
  readonly buffs: BuffFact[];
  readonly voteQuotaByDay: Map<number, number>;
  readonly announcementsByDay: Map<number, { text: string; nodeId: string }[]>;
  readonly claims: ClaimFact[];
  readonly defenses: DefenseFact[];
  readonly consumedIntrinsicDefenses: Set<string>;
  readonly nightOccupancyByDay: Map<number, Record<string, string[]>>;
  readonly junkiePullsAppliedDays: Set<number>;
  nodeSeq: number;
};

export function createDatalogState(): DatalogState {
  return {
    playersMap: new Map<string, WorkingPlayer>(),
    provenance: {},
    provenanceOrder: [],
    playerOutcomeNodes: {},
    designatedByPimp: new Map(),
    loverEdges: [],
    druggedByDay: new Map(),
    unlockedDrugPrompts: new Map(),
    buffs: [],
    voteQuotaByDay: new Map(),
    announcementsByDay: new Map(),
    claims: [],
    defenses: [],
    consumedIntrinsicDefenses: new Set<string>(),
    nightOccupancyByDay: new Map(),
    junkiePullsAppliedDays: new Set<number>(),
    nodeSeq: 0,
  };
}

export function assertFact(
  db: DatalogState,
  node: Omit<ProvenanceNode, 'id'>,
): string {
  db.nodeSeq += 1;
  const id = `pn_${db.nodeSeq}`;
  db.provenance[id] = { id, ...node };
  db.provenanceOrder.push(id);
  if (node.playerId) {
    linkPlayerOutcome(db, node.playerId, id);
  }
  return id;
}

export function linkPlayerOutcome(db: DatalogState, playerId: string, nodeId: string): void {
  if (!db.playerOutcomeNodes[playerId]) db.playerOutcomeNodes[playerId] = [];
  if (!db.playerOutcomeNodes[playerId]!.includes(nodeId)) {
    db.playerOutcomeNodes[playerId]!.push(nodeId);
  }
}

export function getPlayerTraits(p: WorkingPlayer, ir: CompiledProgram): string[] {
  const set = new Set<string>();
  for (const r of p.roles) {
    for (const tr of ir.roles[r]?.traits ?? []) {
      set.add(tr);
    }
  }
  return Array.from(set);
}

export function getAuraStructForPlayer(p: WorkingPlayer, ir: CompiledProgram): string {
  const traits = getPlayerTraits(p, ir);
  if (traits.includes('Aura.Vampire')) return 'AuraVampire';
  if (traits.includes('Aura.Witch')) return 'AuraWitch';
  if (traits.includes('Aura.Evil')) return 'AuraEvil';
  if (traits.includes('Aura.Neutral')) return 'AuraNeutral';
  return 'AuraGood';
}

export function getLivingDesignatedWorker(db: DatalogState, pimpId: string): string | undefined {
  const entry = db.designatedByPimp.get(pimpId);
  if (!entry) return undefined;
  const worker = db.playersMap.get(entry.workerId);
  return worker && worker.alive ? entry.workerId : undefined;
}

export function getLoverPartners(db: DatalogState, playerId: string): string[] {
  const partners = new Set<string>();
  for (const e of db.loverEdges) {
    if (e.a === playerId) partners.add(e.b);
    else if (e.b === playerId) partners.add(e.a);
  }
  return Array.from(partners);
}

export function hasActiveBuff(
  db: DatalogState,
  playerId: string,
  buffKind: string,
  day: number,
): BuffFact | undefined {
  return db.buffs.find(
    (b) =>
      b.playerId === playerId &&
      b.kind === buffKind &&
      !b.consumed &&
      (b.persistent || b.grantedDay === day),
  );
}

export function findHouseOfPlayer(
  occupancy: Readonly<Record<string, readonly string[]>>,
  playerId: string,
): string | undefined {
  for (const [houseId, occupants] of Object.entries(occupancy)) {
    if (occupants.includes(playerId)) return houseId;
  }
  return undefined;
}

export type LoggedActionEntry = {
  readonly fact: GroundFact & { readonly kind: 'ActionLogged' };
  readonly nodeId: string;
};

function getPromptDefForAction(
  f: GroundFact & { readonly kind: 'ActionLogged' },
  actor: WorkingPlayer | undefined,
  ir: CompiledProgram,
) {
  if (!actor) return undefined;
  for (const rId of actor.roles) {
    const p = ir.roles[rId]?.prompts.find((pr) => pr.id === f.promptId);
    if (p) return p;
  }
  return undefined;
}

export function computeStratum1NightOccupancy(
  db: DatalogState,
  ir: CompiledProgram,
  at: PhaseTime,
  nightActions: readonly LoggedActionEntry[],
  options?: { readonly memoize?: boolean },
): Record<string, string[]> {
  if (options?.memoize !== false) {
    const cached = db.nightOccupancyByDay.get(at.day);
    if (cached) return cached;
  }

  const occ: Record<string, string[]> = {};
  for (const p of Array.from(db.playersMap.values()).sort((a, b) => a.seatIndex - b.seatIndex)) {
    occ[p.playerId] = p.alive ? [p.playerId] : [];
  }

  for (const entry of nightActions) {
    const f = entry.fact;
    if (f.skipped || f.targetIds.length === 0) continue;
    const actor = db.playersMap.get(f.actorId);
    const promptDef = getPromptDefForAction(f, actor, ir);
    const spatial = promptDef?.spatial ?? (f.effectType === 'Visit' ? 'move_self' : f.effectType === 'ForcedVisit' ? 'move_designated' : 'none');

    if (spatial !== 'move_self' && spatial !== 'move_designated') continue;

    const subjectId =
      spatial === 'move_self' ? f.actorId : getLivingDesignatedWorker(db, f.actorId);
    if (!subjectId) continue;

    const subject = db.playersMap.get(subjectId);
    const targetHouseId = f.targetIds[0]!;
    if (!subject || !subject.alive) continue;

    // Remove subject from current house and move to targetHouseId
    const oldHouse = findHouseOfPlayer(occ, subjectId);
    if (oldHouse) {
      occ[oldHouse] = (occ[oldHouse] ?? []).filter((id) => id !== subjectId);
    }
    if (!occ[targetHouseId]) occ[targetHouseId] = [];
    occ[targetHouseId]!.push(subjectId);

    if (options?.memoize !== false) {
      assertFact(db, {
        kind: 'InHouse',
        stratum: 1,
        at,
        playerId: subjectId,
        houseId: targetHouseId,
        summary:
          spatial === 'move_designated'
            ? `${subjectId} (von ${f.actorId} geschickt) übernachtet im Haus von ${targetHouseId}`
            : `${subjectId} übernachtet im Haus von ${targetHouseId}`,
        parents: [entry.nodeId],
      });
    }
  }

  if (options?.memoize !== false) {
    db.nightOccupancyByDay.set(at.day, occ);
  }
  return occ;
}

export function evaluateStratum2DrugsAndPulls(
  db: DatalogState,
  ir: CompiledProgram,
  day: number,
  nightOcc: Record<string, string[]>,
  junkieActions: readonly LoggedActionEntry[],
  drugsAlreadyDispatched: Set<number>,
): Record<string, string[]> {
  if (!drugsAlreadyDispatched.has(day)) {
    drugsAlreadyDispatched.add(day);
    const druggedList = db.druggedByDay.get(day) ?? [];
    for (const dEntry of druggedList) {
      const player = db.playersMap.get(dEntry.playerId);
      if (!player || !player.alive) continue;

      for (const roleId of player.roles) {
        const disp = dispatchMethod('on_drugs', [roleId, 'StandardDrug'], ir.rules, ir.types);
        if (!disp.ok) continue;

        const out = disp.outcome;
        const dispatchNodeId = assertFact(db, {
          kind: 'DrugDispatch',
          stratum: 2,
          at: { day, stage: 'Junkie' },
          playerId: player.playerId,
          summary: `on_drugs(${roleId}): ${out.reason}`,
          ruleId: disp.winner.id,
          ruleLayer: disp.winner.layer,
          overriddenRuleIds: disp.overridden.map((r) => r.id),
          parents: [dEntry.nodeId],
        });

        const key = `${day}:${player.playerId}`;
        if (!db.unlockedDrugPrompts.has(key)) db.unlockedDrugPrompts.set(key, new Set());
        const promptSet = db.unlockedDrugPrompts.get(key)!;

        if (out.kind === 'GrantPrompt') {
          promptSet.add(out.promptId);
        } else if (out.kind === 'GrantPrompts') {
          out.promptIds.forEach((pid) => promptSet.add(pid));
        } else if (out.kind === 'GrantBuff') {
          const buffNodeId = assertFact(db, {
            kind: 'BuffGranted',
            stratum: 2,
            at: { day, stage: 'Junkie' },
            playerId: player.playerId,
            summary: `Buff aktiviert: ${out.buffKind} (${out.reason})`,
            parents: [dispatchNodeId],
          });
          db.buffs.push({
            id: `buff_${day}_${player.playerId}_${out.buffKind}_${db.buffs.length + 1}`,
            playerId: player.playerId,
            kind: out.buffKind,
            grantedDay: day,
            persistent: out.buffKind === 'GuardExtraLife',
            consumed: false,
            nodeId: buffNodeId,
          });
        } else if (out.kind === 'GrantPhaseMod' && out.modKind === 'VoteQuota') {
          const prev = db.voteQuotaByDay.get(day) ?? 1;
          db.voteQuotaByDay.set(day, Math.max(prev, out.value));
        } else if (out.kind === 'Announce') {
          const list = db.announcementsByDay.get(day) ?? [];
          const annNodeId = assertFact(db, {
            kind: 'Announcement',
            stratum: 2,
            at: { day, stage: 'Dawn' },
            playerId: player.playerId,
            summary: `Morgen-Durchsage: ${out.text}`,
            parents: [dispatchNodeId],
          });
          list.push({ text: out.text, nodeId: annNodeId });
          db.announcementsByDay.set(day, list);
        }
      }
    }
  }

  // Clone occupancy and apply end-of-night Junkie house pulls
  const occ: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(nightOcc)) {
    occ[k] = [...v];
  }

  const emitPullNodes = !db.junkiePullsAppliedDays.has(day);
  if (junkieActions.length > 0) {
    db.junkiePullsAppliedDays.add(day);
  }

  for (const entry of junkieActions) {
    const f = entry.fact;
    if (f.skipped || f.targetIds.length === 0) continue;
    const actor = db.playersMap.get(f.actorId);
    const promptDef = getPromptDefForAction(f, actor, ir);
    const spatial =
      promptDef?.spatial ??
      (f.effectType === 'PullHouse'
        ? 'pull_to_self'
        : f.effectType === 'PullToDesignated'
          ? 'pull_to_designated'
          : 'none');

    if (spatial !== 'pull_to_self' && spatial !== 'pull_to_designated') continue;

    const anchorPlayerId =
      spatial === 'pull_to_self' ? f.actorId : getLivingDesignatedWorker(db, f.actorId);
    if (!anchorPlayerId) continue;

    const anchorHouseId = findHouseOfPlayer(occ, anchorPlayerId) ?? anchorPlayerId;
    if (!occ[anchorHouseId]) occ[anchorHouseId] = [];

    for (const pulledHouseId of f.targetIds) {
      if (pulledHouseId === anchorHouseId) continue;
      const occupants = [...(occ[pulledHouseId] ?? [])];
      if (occupants.length === 0) {
        if (emitPullNodes) {
          assertFact(db, {
            kind: 'EmptyHouseMiss',
            stratum: 2,
            at: { day, stage: 'Junkie' },
            houseId: pulledHouseId,
            playerId: f.actorId,
            summary: `Pull auf leeres Haus ${pulledHouseId} zieht 0 Personen`,
            parents: [entry.nodeId],
          });
        }
        continue;
      }

      occ[pulledHouseId] = [];
      for (const guestId of occupants) {
        if (!occ[anchorHouseId]!.includes(guestId)) {
          occ[anchorHouseId]!.push(guestId);
        }
        if (emitPullNodes) {
          assertFact(db, {
            kind: 'HousePull',
            stratum: 2,
            at: { day, stage: 'Junkie' },
            playerId: guestId,
            houseId: anchorHouseId,
            summary: `${guestId} wird aus Haus ${pulledHouseId} in Haus ${anchorHouseId} gezogen`,
            parents: [entry.nodeId],
          });
        }
      }
    }
  }

  return occ;
}

export function findLastLocationNode(
  db: DatalogState,
  playerId: string,
  day: number,
): string | null {
  for (let i = db.provenanceOrder.length - 1; i >= 0; i -= 1) {
    const n = db.provenance[db.provenanceOrder[i]!]!;
    if (
      (n.kind === 'HousePull' || n.kind === 'InHouse') &&
      n.playerId === playerId &&
      n.at.day === day
    ) {
      return n.id;
    }
  }
  return null;
}

export function expandCycleClaimsAndDefenses(
  db: DatalogState,
  ir: CompiledProgram,
  day: number,
  allNightAndJunkieActions: readonly LoggedActionEntry[],
  finalOcc: Record<string, string[]>,
  emptyMissesOut: { houseId: string; effectType: string; nodeId: string }[],
  edgesOut: NightEdge[],
): void {
  // Clear transient markers for current cycle
  for (const p of db.playersMap.values()) {
    p.protectedBy = undefined;
  }

  // Materialize passive intrinsic_defense (e.g. VampireImmunity) for alive players
  for (const p of db.playersMap.values()) {
    if (!p.alive) continue;
    for (const rId of p.roles) {
      const rDef: RoleDef | undefined = ir.roles[rId];
      if (
        rDef?.intrinsicDefense &&
        !db.consumedIntrinsicDefenses.has(`${p.playerId}:${rDef.intrinsicDefense}`)
      ) {
        db.defenses.push({
          id: `intrinsic_${day}_${p.playerId}_${rDef.intrinsicDefense}`,
          originDay: day,
          kind: rDef.intrinsicDefense,
          sourcePlayerId: p.playerId,
          targetPlayerId: p.playerId,
          nodeId: `intrinsic_${p.playerId}`,
          passive: true,
          sacrificing: false,
        });
      }
    }
  }

  for (const entry of allNightAndJunkieActions) {
    const f = entry.fact;
    if (f.skipped || f.targetIds.length === 0) continue;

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

    edgesOut.push({
      id: `edge_${f.id}`,
      at: f.at,
      fromPlayerId: f.actorId,
      toTargetIds: f.targetIds,
      effectType: f.effectType,
      targetMode: mode,
      category: cat,
      label: f.effectType,
    });

    // Already handled in Strata 0–2
    if (
      f.effectType === 'Visit' ||
      f.effectType === 'ForcedVisit' ||
      f.effectType === 'PullHouse' ||
      f.effectType === 'PullToDesignated' ||
      f.effectType === 'DesignateWorker' ||
      f.effectType === 'GiveDrugs' ||
      f.effectType === 'AmorLink'
    ) {
      continue;
    }

    const rawTargetId = f.targetIds[0]!;
    let targetPlayerIds: string[] = [];
    let resolvedHouseId: string | undefined;

    if (mode === 'ByHouse') {
      resolvedHouseId = rawTargetId;
      const occ = finalOcc[resolvedHouseId] ?? [];
      if (occ.length === 0) {
        const missParents = [entry.nodeId];
        const ownerLoc = findLastLocationNode(db, resolvedHouseId, day);
        if (ownerLoc) missParents.push(ownerLoc);
        const missId = assertFact(db, {
          kind: 'EmptyHouseMiss',
          stratum: 3,
          at: f.at,
          houseId: resolvedHouseId,
          playerId: resolvedHouseId,
          summary: `${f.effectType} trifft leeres Haus von ${resolvedHouseId} (niemand anwesend)`,
          parents: missParents,
        });
        emptyMissesOut.push({ houseId: resolvedHouseId, effectType: f.effectType, nodeId: missId });
        continue;
      }
      targetPlayerIds = [...occ];
    } else if (mode === 'ByLocation') {
      resolvedHouseId = findHouseOfPlayer(finalOcc, rawTargetId) ?? rawTargetId;
      const occ = finalOcc[resolvedHouseId] ?? [];
      if (occ.length === 0) {
        const missId = assertFact(db, {
          kind: 'EmptyHouseMiss',
          stratum: 3,
          at: f.at,
          houseId: resolvedHouseId,
          playerId: rawTargetId,
          summary: `${f.effectType} (${rawTargetId}) findet keine Insassen in Haus ${resolvedHouseId}`,
          parents: [entry.nodeId],
        });
        emptyMissesOut.push({ houseId: resolvedHouseId, effectType: f.effectType, nodeId: missId });
        continue;
      }
      targetPlayerIds = [...occ];
    } else {
      const p = db.playersMap.get(rawTargetId);
      if (p && p.alive) targetPlayerIds = [rawTargetId];
    }

    // Info / Aura inspection
    if (isSubtype(ir.types, f.effectType, 'Info')) {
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
        const inspNodeId = assertFact(db, {
          kind: 'InspectResult',
          stratum: 3,
          at: f.at,
          playerId: tpId,
          summary: `${f.effectType}(${tpId}) → ${sig.label} (${sig.reason})`,
          ruleId: insp.ok ? insp.winner.id : undefined,
          ruleLayer: insp.ok ? insp.winner.layer : undefined,
          overriddenRuleIds: insp.ok ? insp.overridden.map((r) => r.id) : undefined,
          parents: [entry.nodeId],
        });
        linkPlayerOutcome(db, f.actorId, inspNodeId);
      }
      continue;
    }

    // Check if actor's role defers this Lethal effect to PostVote (Vampir)
    let dueStage: 'Dawn' | 'PostVote' = 'Dawn';
    const actorPlayer = db.playersMap.get(f.actorId);
    if (actorPlayer) {
      for (const rId of actorPlayer.roles) {
        const rDef = ir.roles[rId];
        if (!rDef) continue;
        for (const tr of rDef.triggers) {
          if (
            tr.on.kind === 'effect' &&
            tr.on.effectType === f.effectType &&
            tr.when.kind === 'phase_reached' &&
            tr.when.stage === 'PostVote'
          ) {
            dueStage = 'PostVote';
          }
        }
      }
    }

    for (const tpId of targetPlayerIds) {
      const parents = [entry.nodeId];
      const locNode = findLastLocationNode(db, tpId, day);
      if (locNode) parents.push(locNode);

      if (isSubtype(ir.types, f.effectType, 'Lethal')) {
        if (dueStage === 'PostVote') {
          const tp = db.playersMap.get(tpId);
          if (tp) tp.bittenPending = true;
        }
        const kindTag: ProvenanceKind = dueStage === 'PostVote' ? 'DeferredTrigger' : 'KillClaim';
        const cNodeId = assertFact(db, {
          kind: kindTag,
          stratum: 3,
          at: f.at,
          playerId: tpId,
          houseId: resolvedHouseId,
          summary:
            dueStage === 'PostVote'
              ? `Vampirbiss (${f.effectType}) auf ${tpId} in Haus ${resolvedHouseId ?? tpId} (fällig PostVote ${day})`
              : resolvedHouseId
                ? `KillClaim(${f.effectType}) von ${f.actorId} auf Haus ${resolvedHouseId} → trifft ${tpId}`
                : `KillClaim(${f.effectType}) von ${f.actorId} gegen ${tpId}`,
          parents,
        });
        db.claims.push({
          id: `claim_${f.id}_${tpId}`,
          originDay: day,
          dueStage,
          kind: f.effectType,
          sourcePlayerId: f.actorId,
          targetPlayerId: tpId,
          nodeId: cNodeId,
          resolved: false,
        });
      } else if (isSubtype(ir.types, f.effectType, 'Defense')) {
        const tp = db.playersMap.get(tpId);
        if (tp) tp.protectedBy = f.effectType;
        const sNodeId = assertFact(db, {
          kind: 'SaveClaim',
          stratum: 3,
          at: f.at,
          playerId: tpId,
          houseId: resolvedHouseId,
          summary: `SaveClaim(${f.effectType}) von ${f.actorId} für ${tpId}${resolvedHouseId ? ` (Haus ${resolvedHouseId})` : ''}`,
          parents,
        });
        db.defenses.push({
          id: `def_${f.id}_${tpId}`,
          originDay: day,
          kind: f.effectType,
          sourcePlayerId: f.actorId,
          targetPlayerId: tpId,
          nodeId: sNodeId,
          passive: false,
          sacrificing: f.effectType === 'GuardHouse',
        });
      }
    }
  }
}

export function resolveCycleClaimsStratum3(
  db: DatalogState,
  ir: CompiledProgram,
  day: number,
  at: PhaseTime,
  savedOut: { playerId: string; by: string; nodeId: string }[],
): void {
  // Explicit Stratum 3 evaluation order:
  // 3a/3b: Non-poison Attacks vs Heals/Immunity -> 3c: Poison Attacks -> Guard consolidation
  const cycleClaims = db.claims
    .filter((c) => c.originDay === day && !c.resolved)
    .sort((a, b) => {
      const pa = isSubtype(ir.types, a.kind, 'PoisonAttack') ? 1 : 0;
      const pb = isSubtype(ir.types, b.kind, 'PoisonAttack') ? 1 : 0;
      return pa - pb;
    });
  const cycleDefenses = db.defenses.filter((d) => d.originDay === day);

  const guardEvents = new Map<string, { intercepts: string[]; collaterals: string[] }>();

  for (const claim of cycleClaims) {
    const targetDefs = cycleDefenses.filter((d) => d.targetPlayerId === claim.targetPlayerId);
    const nonSacrificing = targetDefs.filter((d) => !d.sacrificing);
    const sacrificing = targetDefs.filter((d) => d.sacrificing);

    let prevented = false;

    // 1. Check non-sacrificing defenses (VampireImmunity, PrincePardon, WitchHeal, WitchDrugHeal) first
    for (const def of nonSacrificing) {
      const consumeKey = `${claim.targetPlayerId}:${def.kind}`;
      if (def.passive && db.consumedIntrinsicDefenses.has(consumeKey)) {
        continue;
      }
      const disp = dispatchMethod('resolve', [claim.kind, def.kind], ir.rules, ir.types);
      const outcomeKind = disp.ok ? disp.outcome.kind : 'Pierced';
      const reason = disp.ok && 'reason' in disp.outcome ? disp.outcome.reason : 'Kein Schutz';
      const parents = def.passive ? [claim.nodeId] : [claim.nodeId, def.nodeId];

      const resId = assertFact(db, {
        kind: 'Resolution',
        stratum: 3,
        at,
        playerId: claim.targetPlayerId,
        summary: `${outcomeKind}: ${claim.kind} vs. ${def.kind} (${reason})`,
        ruleId: disp.ok ? disp.winner.id : undefined,
        ruleLayer: disp.ok ? disp.winner.layer : undefined,
        overriddenRuleIds: disp.ok ? disp.overridden.map((r) => r.id) : undefined,
        parents,
      });

      if (outcomeKind === 'Blocked' || outcomeKind === 'RevealAndBlock') {
        if (outcomeKind === 'RevealAndBlock') {
          db.consumedIntrinsicDefenses.add(consumeKey);
        }
        claim.resolved = true;
        prevented = true;
        const tp = db.playersMap.get(claim.targetPlayerId);
        if (tp && claim.dueStage === 'PostVote') tp.bittenPending = false;

        const survId = assertFact(db, {
          kind: 'Survived',
          stratum: 3,
          at,
          playerId: claim.targetPlayerId,
          summary: `${claim.targetPlayerId} gerettet vor ${claim.kind} durch ${def.kind}`,
          parents: [resId],
        });
        savedOut.push({
          playerId: claim.targetPlayerId,
          by: `${def.kind} (${def.sourcePlayerId})`,
          nodeId: survId,
        });
        break;
      }
    }

    if (prevented) continue;

    // 2. Check sacrificing defenses (GuardHouse)
    for (const def of sacrificing) {
      const disp = dispatchMethod('resolve', [claim.kind, def.kind], ir.rules, ir.types);
      const outcomeKind = disp.ok ? disp.outcome.kind : 'Pierced';
      const reason = disp.ok && 'reason' in disp.outcome ? disp.outcome.reason : 'Guard';

      const resId = assertFact(db, {
        kind: 'Resolution',
        stratum: 3,
        at,
        playerId: claim.targetPlayerId,
        summary: `${outcomeKind}: ${claim.kind} vs. ${def.kind} (${reason})`,
        ruleId: disp.ok ? disp.winner.id : undefined,
        ruleLayer: disp.ok ? disp.winner.layer : undefined,
        overriddenRuleIds: disp.ok ? disp.overridden.map((r) => r.id) : undefined,
        parents: [claim.nodeId, def.nodeId],
      });
      linkPlayerOutcome(db, def.sourcePlayerId, resId);

      if (!guardEvents.has(def.sourcePlayerId)) {
        guardEvents.set(def.sourcePlayerId, { intercepts: [], collaterals: [] });
      }
      const ev = guardEvents.get(def.sourcePlayerId)!;

      if (outcomeKind === 'SacrificeDefender') {
        claim.resolved = true;
        prevented = true;
        const tp = db.playersMap.get(claim.targetPlayerId);
        if (tp && claim.dueStage === 'PostVote') tp.bittenPending = false;
        ev.intercepts.push(resId);

        const survId = assertFact(db, {
          kind: 'Survived',
          stratum: 3,
          at,
          playerId: claim.targetPlayerId,
          summary: `${claim.targetPlayerId} durch Guard ${def.sourcePlayerId} gerettet`,
          parents: [resId],
        });
        savedOut.push({
          playerId: claim.targetPlayerId,
          by: `Guard (${def.sourcePlayerId})`,
          nodeId: survId,
        });
        break;
      } else if (outcomeKind === 'CollateralDefender') {
        ev.collaterals.push(resId);
      }
    }
  }

  // 3. Consolidate all Guard intercepts/collaterals of this night per Guard
  for (const [guardId, ev] of guardEvents.entries()) {
    const causeNodes = [...ev.intercepts, ...ev.collaterals];
    if (causeNodes.length === 0) continue;

    const extraLife = hasActiveBuff(db, guardId, 'GuardExtraLife', day);
    if (extraLife) {
      extraLife.consumed = true;
      const consId = assertFact(db, {
        kind: 'BuffConsumed',
        stratum: 3,
        at,
        playerId: guardId,
        summary: `GuardExtraLife verbraucht: ${guardId} überlebt Guardian-Opfer dieser Nacht`,
        parents: [...causeNodes, extraLife.nodeId],
      });
      const survId = assertFact(db, {
        kind: 'Survived',
        stratum: 3,
        at,
        playerId: guardId,
        summary: `${guardId} überlebt durch GuardExtraLife`,
        parents: [consId],
      });
      savedOut.push({ playerId: guardId, by: 'GuardExtraLife', nodeId: survId });
    } else {
      const killKind = ev.collaterals.length > 0 ? 'GuardCollateral' : 'GuardSacrifice';
      const cId = assertFact(db, {
        kind: 'KillClaim',
        stratum: 3,
        at,
        playerId: guardId,
        summary:
          killKind === 'GuardCollateral'
            ? `Guard ${guardId} stirbt mit durch Gifttrank`
            : `Guard ${guardId} opfert sich für alle abgefangenen Angriffe der Nacht`,
        parents: causeNodes,
      });
      db.claims.push({
        id: `guard_fate_${day}_${guardId}`,
        originDay: day,
        dueStage: 'Dawn',
        kind: killKind,
        sourcePlayerId: guardId,
        targetPlayerId: guardId,
        nodeId: cId,
        resolved: false,
      });
    }
  }
}

export function executeStratum4DeathsAndCascades(
  db: DatalogState,
  ir: CompiledProgram,
  at: PhaseTime,
  claimsToExecute: ClaimFact[],
  log: readonly GroundFact[],
  reactivePromptsOut: ScheduledPrompt[],
  report: {
    deaths: { playerId: string; cause: string; nodeId: string }[];
    saved?: { playerId: string; by: string; nodeId: string }[];
    announcements?: { text: string; nodeId: string }[];
    winAlerts: { playerId: string; roleId: string; message: string }[];
  },
): void {
  let wave = [...claimsToExecute];
  let guardSteps = 0;

  while (wave.length > 0 && guardSteps < 64) {
    guardSteps += 1;
    const newlyDied: { playerId: string; cause: string; diedNodeId: string }[] = [];

    for (const claim of wave) {
      if (claim.resolved) continue;
      claim.resolved = true;

      const player = db.playersMap.get(claim.targetPlayerId);
      if (!player || !player.alive) continue;

      let blocked = false;
      for (const rId of player.roles) {
        const rDef = ir.roles[rId];
        if (!rDef?.intrinsicDefense) continue;
        const defKind = rDef.intrinsicDefense;
        const consumeKey = `${player.playerId}:${defKind}`;
        if (db.consumedIntrinsicDefenses.has(consumeKey)) continue;

        const disp = dispatchMethod('resolve', [claim.kind, defKind], ir.rules, ir.types);
        if (disp.ok && (disp.outcome.kind === 'Blocked' || disp.outcome.kind === 'RevealAndBlock')) {
          const resId = assertFact(db, {
            kind: 'Resolution',
            stratum: 4,
            at,
            playerId: player.playerId,
            summary: `${disp.outcome.kind}: ${claim.kind} vs. ${defKind} (${disp.outcome.reason})`,
            ruleId: disp.winner.id,
            ruleLayer: disp.winner.layer,
            overriddenRuleIds: disp.overridden.map((r) => r.id),
            parents: [claim.nodeId],
          });

          if (disp.outcome.kind === 'RevealAndBlock') {
            db.consumedIntrinsicDefenses.add(consumeKey);
            const tagName = `${rId}-enthüllt`;
            if (!player.tags.includes(tagName)) {
              player.tags.push(tagName);
            }
            const annText = `👑 ${player.name} outet sich als ${rDef.name} und überlebt diese Abstimmung!`;
            const annId = assertFact(db, {
              kind: 'Announcement',
              stratum: 4,
              at,
              playerId: player.playerId,
              summary: annText,
              parents: [resId],
            });
            report.announcements?.push({ text: annText, nodeId: annId });
          }

          const survId = assertFact(db, {
            kind: 'Survived',
            stratum: 4,
            at,
            playerId: player.playerId,
            summary: `${player.playerId} überlebt ${claim.kind} durch ${defKind}`,
            parents: [resId],
          });
          report.saved?.push({ playerId: player.playerId, by: `${defKind} (${rId})`, nodeId: survId });
          blocked = true;
          break;
        }
      }

      if (blocked) continue;

      const d = dispatchMethod('resolve', [claim.kind, 'NoDefense'], ir.rules, ir.types);
      const reason = d.ok && 'reason' in d.outcome ? d.outcome.reason : 'Unaufhaltsam';
      const resId = assertFact(db, {
        kind: 'Resolution',
        stratum: 4,
        at,
        playerId: player.playerId,
        summary: `Pierced: ${claim.kind} → ${player.playerId} (${reason})`,
        ruleId: d.ok ? d.winner.id : undefined,
        ruleLayer: d.ok ? d.winner.layer : undefined,
        overriddenRuleIds: d.ok ? d.overridden.map((r) => r.id) : undefined,
        parents: [claim.nodeId],
      });

      player.alive = false;
      player.diedAt = at;
      player.deathCause = claim.kind;
      player.bittenPending = false;

      const diedId = assertFact(db, {
        kind: 'Died',
        stratum: 4,
        at,
        playerId: player.playerId,
        summary: `${player.playerId} stirbt (${claim.kind})`,
        parents: [resId],
      });
      report.deaths.push({ playerId: player.playerId, cause: claim.kind, nodeId: diedId });
      newlyDied.push({ playerId: player.playerId, cause: claim.kind, diedNodeId: diedId });
    }

    const nextWave: ClaimFact[] = [];

    for (const dead of newlyDied) {
      const deadPlayer = db.playersMap.get(dead.playerId)!;

      // 1. Role win condition check (e.g. Gerber on Lynch day 1 or GerberDrugWin buff)
      for (const rId of deadPlayer.roles) {
        const roleDef = ir.roles[rId];
        if (!roleDef) continue;
        const wc = roleDef.winCondition;
        if (wc && wc.triggerCause === dead.cause) {
          const dayMatches = wc.day === undefined || at.day === wc.day;
          const buffMatches = wc.buff ? Boolean(hasActiveBuff(db, dead.playerId, wc.buff, at.day)) : false;
          if (dayMatches || buffMatches) {
            const msg = `${dead.playerId} (${roleDef.name}) gewinnt solo durch ${dead.cause} an Tag ${at.day}!`;
            assertFact(db, {
              kind: 'WinAlert',
              stratum: 4,
              at,
              playerId: dead.playerId,
              summary: msg,
              parents: [dead.diedNodeId],
            });
            report.winAlerts.push({ playerId: dead.playerId, roleId: rId, message: msg });
          }
        } else if (!wc && roleDef.winOn && roleDef.winOn === dead.cause) {
          const msg = `${dead.playerId} (${roleDef.name}) gewinnt durch ${dead.cause}!`;
          assertFact(db, {
            kind: 'WinAlert',
            stratum: 4,
            at,
            playerId: dead.playerId,
            summary: msg,
            parents: [dead.diedNodeId],
          });
          report.winAlerts.push({ playerId: dead.playerId, roleId: rId, message: msg });
        }
      }

      // 2. Lovers fixpoint cascade (supports pairs, trios, arbitrary chains!)
      for (const partnerId of getLoverPartners(db, dead.playerId)) {
        const partner = db.playersMap.get(partnerId);
        if (partner && partner.alive) {
          const edge = db.loverEdges.find(
            (e) =>
              (e.a === dead.playerId && e.b === partnerId) ||
              (e.b === dead.playerId && e.a === partnerId),
          );
          const parents = edge ? [dead.diedNodeId, edge.nodeId] : [dead.diedNodeId];
          const kcId = assertFact(db, {
            kind: 'KillClaim',
            stratum: 4,
            at,
            playerId: partnerId,
            summary: `Liebeskummer-Kaskade: ${partnerId} verliert ${dead.playerId}`,
            parents,
          });
          nextWave.push({
            id: `heartbreak_${dead.playerId}_${partnerId}_${at.day}_${at.stage}`,
            originDay: at.day,
            dueStage: (at.stage === 'Night' || at.stage === 'Junkie' ? 'Dawn' : at.stage) as ClaimFact['dueStage'],
            kind: 'Heartbreak',
            sourcePlayerId: dead.playerId,
            targetPlayerId: partnerId,
            nodeId: kcId,
            resolved: false,
          });
        }
      }

      // 3. Reactive Prompts (e.g. Jaeger -> hunter_shot)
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
            if (!promptDef) continue;
            const answered = log.some(
              (f) =>
                f.kind === 'ActionLogged' &&
                f.promptId === promptId &&
                f.actorId === dead.playerId,
            );
            if (!answered) {
              assertFact(db, {
                kind: 'PendingPrompt',
                stratum: 4,
                at,
                playerId: dead.playerId,
                summary: `Reaktiver Prompt "${promptDef.label}" für ${dead.playerId}`,
                parents: [dead.diedNodeId],
              });
              const allowedTargetIds = Array.from(db.playersMap.values())
                .sort((a, b) => a.seatIndex - b.seatIndex)
                .filter((cand) => cand.alive && cand.playerId !== dead.playerId)
                .map((cand) => cand.playerId);
              reactivePromptsOut.push({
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

    wave = nextWave;
  }
}
