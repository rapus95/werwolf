import type { CompiledProgram, EmitSpec, PhaseTime, RoleDef } from '../dsl/ir.ts';
import { dispatchMethod, isSubtype, subtypeDistance } from './dispatch.ts';
import type {
  DispatchOutcome,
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

export type RelationEdge = {
  readonly rel: string;
  readonly from: string;
  readonly to: string;
  readonly symmetric: boolean;
  readonly nodeId: string;
};

export type GrantedDefenseFact = {
  readonly id: string;
  readonly playerId: string;
  readonly defenseType: string;
  readonly grantedDay: number;
  readonly nodeId: string;
};

export type ClaimFact = {
  id: string;
  originDay: number;
  dueStage: 'Dawn' | 'Day' | 'Vote' | 'Nightfall';
  kind: string;
  sourcePlayerId: string;
  sourceFactId?: string;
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
  roleId?: string;
  fromGrantedId?: string;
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
  relations: RelationEdge[];
  grantedDefenses: GrantedDefenseFact[];
  readonly druggedByDay: Map<number, { playerId: string; nodeId: string }[]>;
  readonly buffs: BuffFact[];
  readonly voteQuotaByDay: Map<number, number>;
  readonly announcementsByDay: Map<number, { text: string; nodeId: string }[]>;
  readonly claims: ClaimFact[];
  readonly defenses: DefenseFact[];
  readonly consumedIntrinsicDefenses: Set<string>;
  nodeSeq: number;
};

export type LoggedActionEntry = {
  readonly fact: GroundFact & { readonly kind: 'ActionLogged' };
  readonly nodeId: string;
};

export function createDatalogState(): DatalogState {
  return {
    playersMap: new Map<string, WorkingPlayer>(),
    provenance: {},
    provenanceOrder: [],
    playerOutcomeNodes: {},
    relations: [],
    grantedDefenses: [],
    druggedByDay: new Map(),
    buffs: [],
    voteQuotaByDay: new Map(),
    announcementsByDay: new Map(),
    claims: [],
    defenses: [],
    consumedIntrinsicDefenses: new Set<string>(),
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
  const candidates: string[] = [];
  for (const rId of p.roles) {
    const auraType = ir.roles[rId]?.aura;
    if (auraType && ir.types[auraType]) {
      candidates.push(auraType);
    }
  }
  for (const tr of getPlayerTraits(p, ir)) {
    if (!tr.startsWith('Aura.')) continue;
    const rawType = tr.slice(5);
    if (ir.types[rawType] && isSubtype(ir.types, rawType, 'AuraTag')) {
      candidates.push(rawType);
    }
  }

  let best: string | undefined;
  let bestDist = -1;
  for (const cand of candidates) {
    const dist = subtypeDistance(ir.types, cand, 'AuraTag');
    if (dist !== null && dist >= bestDist) {
      bestDist = dist;
      best = cand;
    }
  }
  if (best) return best;

  const firstConcreteAura = Object.values(ir.types).find(
    (t) => t.kind === 'struct' && isSubtype(ir.types, t.name, 'AuraTag'),
  );
  return firstConcreteAura?.name ?? 'AuraTag';
}

export function resolveInspectionOutcome(
  insp: DispatchOutcome,
  target: { readonly roles: readonly string[] },
  ir: CompiledProgram,
): { readonly signal: string; readonly label: string; readonly reason: string } {
  if (!insp.ok) {
    return { signal: 'unknown', label: 'Unbekannt', reason: 'Keine Regel' };
  }
  if (insp.outcome.kind === 'AuraSignal') {
    return insp.outcome;
  }
  if (insp.outcome.kind === 'RevealRole') {
    const roleLabels = target.roles.map((rId) => {
      const def = ir.roles[rId];
      return def ? `${def.icon} ${def.name}` : rId;
    });
    const label = roleLabels.length > 0 ? roleLabels.join(' + ') : 'Ohne Rolle';
    return {
      signal: 'reveal',
      label,
      reason: insp.outcome.reason,
    };
  }
  return { signal: 'unknown', label: 'Unbekannt', reason: 'Keine Regel' };
}

export function addRelationEdge(
  db: DatalogState,
  rel: string,
  from: string,
  to: string,
  symmetric: boolean,
  nodeId: string,
): void {
  if (!symmetric) {
    db.relations = db.relations.filter((e) => !(e.rel === rel && !e.symmetric && e.from === from));
  }
  db.relations.push({ rel, from, to, symmetric, nodeId });
}

export function getRelationTargets(db: DatalogState, rel: string, playerId: string): string[] {
  const result = new Set<string>();
  for (const e of db.relations) {
    if (e.rel !== rel) continue;
    if (e.from === playerId) result.add(e.to);
    else if (e.symmetric && e.to === playerId) result.add(e.from);
  }
  return Array.from(result);
}

export function getLivingRelationTargets(
  db: DatalogState,
  rel: string,
  playerId: string,
): string[] {
  return getRelationTargets(db, rel, playerId).filter((id) => db.playersMap.get(id)?.alive);
}

export function getDirectedRelationSource(
  db: DatalogState,
  rel: string,
  targetId: string,
): string | undefined {
  for (const e of db.relations) {
    if (e.rel === rel && !e.symmetric && e.to === targetId) {
      const fromPlayer = db.playersMap.get(e.from);
      if (fromPlayer?.alive) return e.from;
    }
  }
  return undefined;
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

export function classifyEmitCategory(
  emits: readonly EmitSpec[],
  ir: CompiledProgram,
): NightEdge['category'] {
  const first = emits[0];
  if (!first) return 'relation';
  if (first.kind === 'drug') return 'drug';
  if (first.kind === 'move' || first.kind === 'pull') return 'visit';
  if (first.kind === 'link') return 'relation';
  if (isSubtype(ir.types, first.effectType, 'Kill')) return 'attack';
  if (isSubtype(ir.types, first.effectType, 'Defense')) return 'defense';
  if (isSubtype(ir.types, first.effectType, 'Info')) return 'inspect';
  return 'relation';
}

function findPromptMetaForEdge(
  ir: CompiledProgram,
  promptId: string,
): { readonly icon: string; readonly color: string; readonly isGroupScope: boolean } | undefined {
  for (const faction of Object.values(ir.factions)) {
    const prompt = faction.prompts.find((p) => p.id === promptId);
    if (prompt) {
      return {
        icon: faction.icon,
        color: faction.color,
        isGroupScope: prompt.scope.kind === 'group',
      };
    }
  }
  for (const role of Object.values(ir.roles)) {
    const prompt = role.prompts.find((p) => p.id === promptId);
    if (prompt) {
      const originFaction = prompt.originFactionId ? ir.factions[prompt.originFactionId] : undefined;
      return {
        icon: originFaction?.icon ?? role.icon,
        color: originFaction?.color ?? role.color,
        isGroupScope: prompt.scope.kind === 'group',
      };
    }
  }
  return undefined;
}

export function buildNightEdge(
  db: DatalogState,
  ir: CompiledProgram,
  occupancy: Readonly<Record<string, readonly string[]>>,
  f: GroundFact & { kind: 'ActionLogged' },
): NightEdge {
  const firstEffect = f.emits.find((e) => e.kind === 'effect');
  const meta = findPromptMetaForEdge(ir, f.promptId);

  let subjectPlayerId: string | undefined;
  let pullAnchorHouseId: string | undefined;
  let effectiveTargetIds: readonly string[] = f.targetIds;
  for (const em of f.emits) {
    if (em.kind === 'move') {
      if (em.subject === 'self') {
        subjectPlayerId = f.actorId;
      } else if (em.subject === 'target') {
        if (f.targetIds.length >= 2) {
          subjectPlayerId = f.targetIds[0];
          effectiveTargetIds = [f.targetIds[1]!];
        }
      } else {
        subjectPlayerId = getLivingRelationTargets(db, em.subject.rel, f.actorId)[0];
      }
    } else if (em.kind === 'pull') {
      if (em.anchor === 'self') {
        pullAnchorHouseId = findHouseOfPlayer(occupancy, f.actorId) ?? f.actorId;
      } else {
        const relTarget = getLivingRelationTargets(db, em.anchor.rel, f.actorId)[0];
        if (relTarget) {
          pullAnchorHouseId = findHouseOfPlayer(occupancy, relTarget) ?? relTarget;
        }
      }
    }
  }

  return {
    id: `edge_${f.id}`,
    at: f.at,
    fromPlayerId: f.actorId,
    toTargetIds: effectiveTargetIds,
    effectType: f.effectType,
    targetMode: firstEffect ? (ir.targetModes[firstEffect.effectType] ?? 'ByHouse') : 'ByPlayer',
    category: classifyEmitCategory(f.emits, ir),
    label: f.effectType,
    isGroupScope: meta?.isGroupScope,
    groupIcon: meta?.icon,
    groupColor: meta?.color,
    subjectPlayerId,
    pullAnchorHouseId,
  };
}

export function formatEmitsSummary(emits: readonly EmitSpec[]): string {
  return emits
    .map((e) => {
      if (e.kind === 'effect') return e.effectType;
      if (e.kind === 'move') {
        const sub = e.subject === 'self' ? 'self' : e.subject === 'target' ? 'target' : e.subject.rel;
        return e.toLocation ? `Move(${sub}, location)` : `Move(${sub})`;
      }
      if (e.kind === 'pull') {
        const anc = e.anchor === 'self' ? 'self' : e.anchor.rel;
        return e.scope === 'player' ? `Pull(${anc}, player)` : `Pull(${anc})`;
      }
      if (e.kind === 'link') return `Link(${e.rel})`;
      return 'Drug';
    })
    .join(' + ');
}

export function dispatchDrugEffects(
  db: DatalogState,
  ir: CompiledProgram,
  day: number,
  drugsAlreadyDispatched: Set<number>,
): void {
  if (drugsAlreadyDispatched.has(day)) return;
  drugsAlreadyDispatched.add(day);

  const druggedList = db.druggedByDay.get(day) ?? [];
  for (const dEntry of druggedList) {
    const player = db.playersMap.get(dEntry.playerId);
    if (!player || !player.alive) continue;

    for (const roleId of player.roles) {
      const disp = dispatchMethod('on_drug', [roleId], ir.rules, ir.types);
      if (!disp.ok) continue;

      const out = disp.outcome;
      const reason = 'reason' in out ? out.reason : roleId;
      const dispatchNodeId = assertFact(db, {
        kind: 'DrugDispatch',
        stratum: 2,
        at: { day, stage: 'Night' },
        playerId: player.playerId,
        summary: `on_drug(${roleId}): ${reason}`,
        ruleId: disp.winner.id,
        ruleLayer: disp.winner.layer,
        overriddenRuleIds: disp.overridden.map((r) => r.id),
        parents: [dEntry.nodeId],
      });

      if (out.kind === 'GrantDefense') {
        const defNodeId = assertFact(db, {
          kind: 'DefenseGranted',
          stratum: 2,
          at: { day, stage: 'Night' },
          playerId: player.playerId,
          summary: `Schutz aktiviert: ${out.defenseType} (${out.reason})`,
          parents: [dispatchNodeId],
        });
        db.grantedDefenses.push({
          id: `gd_${day}_${player.playerId}_${out.defenseType}_${db.grantedDefenses.length + 1}`,
          playerId: player.playerId,
          defenseType: out.defenseType,
          grantedDay: day,
          nodeId: defNodeId,
        });
      } else if (out.kind === 'GrantBuff') {
        const buffNodeId = assertFact(db, {
          kind: 'BuffGranted',
          stratum: 2,
          at: { day, stage: 'Night' },
          playerId: player.playerId,
          summary: `Buff aktiviert: ${out.buffKind} (${out.reason})`,
          parents: [dispatchNodeId],
        });
        db.buffs.push({
          id: `buff_${day}_${player.playerId}_${out.buffKind}_${db.buffs.length + 1}`,
          playerId: player.playerId,
          kind: out.buffKind,
          grantedDay: day,
          persistent: false,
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

function createHomeOccupancy(db: DatalogState): Record<string, string[]> {
  const occ: Record<string, string[]> = {};
  for (const p of Array.from(db.playersMap.values()).sort((a, b) => a.seatIndex - b.seatIndex)) {
    occ[p.playerId] = p.alive ? [p.playerId] : [];
  }
  return occ;
}

/**
 * Linear Step 1 (Positions):
 * 1a. All `Move` actions (self or relation target)
 * 1b. All `Pull` actions (self or relation anchor)
 * Pure when `emitProvenance === false` (used for Night live UI preview without duplicate DAG writes).
 */
export function computeNightPositions(
  db: DatalogState,
  day: number,
  nightActions: readonly LoggedActionEntry[],
  emitProvenance: boolean,
): Record<string, string[]> {
  const occ = createHomeOccupancy(db);

  // 1a. Moves: explicit `forced` (relation subject) > `self` priority regardless of wake order
  type ResolvedMove = {
    readonly subjectId: string;
    readonly actorId: string;
    readonly targetHouseId: string;
    readonly isForced: boolean;
    readonly entryNodeId: string;
    readonly at: PhaseTime;
    readonly overriddenVoluntary: boolean;
  };
  const winningMoveBySubject = new Map<string, ResolvedMove>();

  for (const entry of nightActions) {
    const f = entry.fact;
    if (f.skipped || f.targetIds.length === 0) continue;
    for (const em of f.emits) {
      if (em.kind !== 'move' || em.toLocation) continue;
      if (em.subject === 'target' && f.targetIds.length < 2) continue;
      const isForced = em.subject !== 'self';
      const subjectId =
        em.subject === 'self'
          ? f.actorId
          : em.subject === 'target'
            ? f.targetIds[0]
            : getLivingRelationTargets(db, em.subject.rel, f.actorId)[0];
      if (!subjectId) continue;

      const subject = db.playersMap.get(subjectId);
      const targetHouseId = em.subject === 'target' ? f.targetIds[1]! : f.targetIds[0]!;
      if (!subject || !subject.alive) continue;

      const existing = winningMoveBySubject.get(subjectId);
      if (existing && existing.isForced && !isForced) {
        // Guarded invariant: voluntary Move(self) cannot override an earlier forced Move(rel)
        continue;
      }

      winningMoveBySubject.set(subjectId, {
        subjectId,
        actorId: f.actorId,
        targetHouseId,
        isForced,
        entryNodeId: entry.nodeId,
        at: f.at,
        overriddenVoluntary:
          Boolean(existing && !existing.isForced && isForced) ||
          Boolean(existing?.overriddenVoluntary),
      });
    }
  }

  const forcedMoveSubjects = new Set<string>();
  for (const mv of winningMoveBySubject.values()) {
    if (mv.isForced) forcedMoveSubjects.add(mv.subjectId);
    const oldHouse = findHouseOfPlayer(occ, mv.subjectId);
    if (oldHouse) {
      occ[oldHouse] = (occ[oldHouse] ?? []).filter((id) => id !== mv.subjectId);
    }
    if (!occ[mv.targetHouseId]) occ[mv.targetHouseId] = [];
    occ[mv.targetHouseId]!.push(mv.subjectId);

    if (emitProvenance) {
      assertFact(db, {
        kind: 'InHouse',
        stratum: 1,
        at: mv.at,
        playerId: mv.subjectId,
        houseId: mv.targetHouseId,
        summary: !mv.isForced
          ? `${mv.subjectId} übernachtet im Haus von ${mv.targetHouseId}`
          : mv.overriddenVoluntary
            ? `${mv.subjectId} (von ${mv.actorId} geschickt, überschreibt freiwilligen Besuch) übernachtet im Haus von ${mv.targetHouseId}`
            : `${mv.subjectId} (von ${mv.actorId} geschickt) übernachtet im Haus von ${mv.targetHouseId}`,
        parents: [mv.entryNodeId],
      });
    }
  }

  // 1a'. Location-following Moves (e.g. Move(self, location)): move to target player's current house
  for (const entry of nightActions) {
    const f = entry.fact;
    if (f.skipped || f.targetIds.length === 0) continue;
    for (const em of f.emits) {
      if (em.kind !== 'move' || !em.toLocation) continue;
      if (em.subject === 'target' && f.targetIds.length < 2) continue;
      const isForced = em.subject !== 'self';
      const subjectId =
        em.subject === 'self'
          ? f.actorId
          : em.subject === 'target'
            ? f.targetIds[0]
            : getLivingRelationTargets(db, em.subject.rel, f.actorId)[0];
      if (!subjectId) continue;
      if (!isForced && forcedMoveSubjects.has(subjectId)) continue;

      const subject = db.playersMap.get(subjectId);
      const rawTargetId = em.subject === 'target' ? f.targetIds[1]! : f.targetIds[0]!;
      if (!subject || !subject.alive) continue;

      const destHouseId = findHouseOfPlayer(occ, rawTargetId) ?? rawTargetId;
      const oldHouse = findHouseOfPlayer(occ, subjectId);
      if (oldHouse !== destHouseId) {
        if (oldHouse) {
          occ[oldHouse] = (occ[oldHouse] ?? []).filter((id) => id !== subjectId);
        }
        if (!occ[destHouseId]) occ[destHouseId] = [];
        occ[destHouseId]!.push(subjectId);
      }

      if (emitProvenance) {
        assertFact(db, {
          kind: 'InHouse',
          stratum: 1,
          at: f.at,
          playerId: subjectId,
          houseId: destHouseId,
          summary: `${subjectId} begleitet ${rawTargetId} in Haus ${destHouseId}`,
          parents: [entry.nodeId],
        });
      }
    }
  }

  // 1b. House Pulls (pull all current occupants of the chosen house)
  for (const entry of nightActions) {
    const f = entry.fact;
    if (f.skipped || f.targetIds.length === 0) continue;
    for (const em of f.emits) {
      if (em.kind !== 'pull' || em.scope === 'player') continue;
      const anchorId =
        em.anchor === 'self'
          ? f.actorId
          : getLivingRelationTargets(db, em.anchor.rel, f.actorId)[0];
      if (!anchorId) continue;

      const anchorHouseId = findHouseOfPlayer(occ, anchorId) ?? anchorId;
      if (!occ[anchorHouseId]) occ[anchorHouseId] = [];

      for (const pulledHouseId of f.targetIds) {
        if (pulledHouseId === anchorHouseId) continue;
        const occupants = [...(occ[pulledHouseId] ?? [])];
        if (occupants.length === 0) {
          if (emitProvenance) {
            assertFact(db, {
              kind: 'EmptyHouseMiss',
              stratum: 2,
              at: { day, stage: f.at.stage },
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
          if (emitProvenance) {
            assertFact(db, {
              kind: 'HousePull',
              stratum: 2,
              at: { day, stage: f.at.stage },
              playerId: guestId,
              houseId: anchorHouseId,
              summary: `${guestId} wird aus Haus ${pulledHouseId} in Haus ${anchorHouseId} gezogen`,
              parents: [entry.nodeId],
            });
          }
        }
      }
    }
  }

  // 1c. Player Pulls (Pull(..., player): fetch specific person regardless of where they are)
  for (const entry of nightActions) {
    const f = entry.fact;
    if (f.skipped || f.targetIds.length === 0) continue;
    for (const em of f.emits) {
      if (em.kind !== 'pull' || em.scope !== 'player') continue;
      const anchorId =
        em.anchor === 'self'
          ? f.actorId
          : getLivingRelationTargets(db, em.anchor.rel, f.actorId)[0];
      if (!anchorId) continue;

      const anchorHouseId = findHouseOfPlayer(occ, anchorId) ?? anchorId;
      if (!occ[anchorHouseId]) occ[anchorHouseId] = [];

      for (const targetPlayerId of f.targetIds) {
        const targetPlayer = db.playersMap.get(targetPlayerId);
        if (!targetPlayer || !targetPlayer.alive) continue;
        const curHouse = findHouseOfPlayer(occ, targetPlayerId);
        if (curHouse === anchorHouseId) continue;

        if (curHouse) {
          occ[curHouse] = (occ[curHouse] ?? []).filter((id) => id !== targetPlayerId);
        }
        if (!occ[anchorHouseId]!.includes(targetPlayerId)) {
          occ[anchorHouseId]!.push(targetPlayerId);
        }

        if (emitProvenance) {
          assertFact(db, {
            kind: 'HousePull',
            stratum: 2,
            at: { day, stage: f.at.stage },
            playerId: targetPlayerId,
            houseId: anchorHouseId,
            summary: `${targetPlayerId} wird persönlich von ${f.actorId} aus Haus ${curHouse ?? targetPlayerId} in Haus ${anchorHouseId} geholt`,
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

function consumeDefenseRecord(
  db: DatalogState,
  playerId: string,
  defKind: string,
  fromGrantedId?: string,
): void {
  if (fromGrantedId) {
    db.grantedDefenses = db.grantedDefenses.filter((gd) => gd.id !== fromGrantedId);
  } else {
    db.consumedIntrinsicDefenses.add(`${playerId}:${defKind}`);
  }
}

/**
 * Linear Step 2: Expand all `Kill`, `Defense`, and `Info` effects on the single final house occupancy,
 * plus materialize passive (`intrinsic_defense`) and granted (`GrantDefense`) defenses.
 */
export function expandCycleClaimsAndDefenses(
  db: DatalogState,
  ir: CompiledProgram,
  day: number,
  nightActions: readonly LoggedActionEntry[],
  finalOcc: Record<string, string[]>,
  emptyMissesOut: { houseId: string; effectType: string; nodeId: string }[],
  edgesOut: NightEdge[],
): void {
  for (const p of db.playersMap.values()) {
    p.protectedBy = undefined;
  }

  // Materialize passive intrinsic defenses & granted defenses for alive players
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
          roleId: rId,
        });
      }
    }
    for (const gd of db.grantedDefenses) {
      if (gd.playerId === p.playerId) {
        db.defenses.push({
          id: `granted_${day}_${gd.id}`,
          originDay: day,
          kind: gd.defenseType,
          sourcePlayerId: p.playerId,
          targetPlayerId: p.playerId,
          nodeId: gd.nodeId,
          passive: true,
          roleId: p.roles[0],
          fromGrantedId: gd.id,
        });
      }
    }
  }

  for (const entry of nightActions) {
    const f = entry.fact;
    if (f.skipped || f.targetIds.length === 0) continue;

    edgesOut.push(buildNightEdge(db, ir, finalOcc, f));

    for (const em of f.emits) {
      if (em.kind !== 'effect') continue;
      const effectType = em.effectType;
      const mode = ir.targetModes[effectType] ?? 'ByHouse';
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
            summary: `${effectType} trifft leeres Haus von ${resolvedHouseId} (niemand anwesend)`,
            parents: missParents,
          });
          emptyMissesOut.push({ houseId: resolvedHouseId, effectType, nodeId: missId });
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
            summary: `${effectType} (${rawTargetId}) findet keine Insassen in Haus ${resolvedHouseId}`,
            parents: [entry.nodeId],
          });
          emptyMissesOut.push({ houseId: resolvedHouseId, effectType, nodeId: missId });
          continue;
        }
        targetPlayerIds = [...occ];
      } else if (mode === 'ByActorLocation') {
        resolvedHouseId = findHouseOfPlayer(finalOcc, f.actorId);
        if (!resolvedHouseId) continue;
        const occ = finalOcc[resolvedHouseId] ?? [];
        if (occ.length === 0) continue;
        targetPlayerIds = [...occ];
      } else {
        const p = db.playersMap.get(rawTargetId);
        if (p && p.alive) targetPlayerIds = [rawTargetId];
      }

      if (isSubtype(ir.types, effectType, 'Info')) {
        for (const tpId of targetPlayerIds) {
          const tp = db.playersMap.get(tpId);
          if (!tp) continue;
          const auraStruct = getAuraStructForPlayer(tp, ir);
          const insp = dispatchMethod('inspect', [effectType, auraStruct], ir.rules, ir.types);
          const sig = resolveInspectionOutcome(insp, tp, ir);
          tp.lastInspection = {
            byPlayerId: f.actorId,
            lens: effectType,
            signal: sig.signal,
            label: sig.label,
            at: f.at,
          };
          const inspNodeId = assertFact(db, {
            kind: 'InspectResult',
            stratum: 3,
            at: f.at,
            playerId: tpId,
            summary: `${effectType}(${tpId}) → ${sig.label} (${sig.reason})`,
            ruleId: insp.ok ? insp.winner.id : undefined,
            ruleLayer: insp.ok ? insp.winner.layer : undefined,
            overriddenRuleIds: insp.ok ? insp.overridden.map((r) => r.id) : undefined,
            parents: [entry.nodeId],
          });
          linkPlayerOutcome(db, f.actorId, inspNodeId);
        }
        continue;
      }

      // Check role triggers for deferred stage (e.g. Nightfall bite)
      let dueStage: 'Dawn' | 'Nightfall' = 'Dawn';
      const actorPlayer = db.playersMap.get(f.actorId);
      if (actorPlayer) {
        for (const rId of actorPlayer.roles) {
          const rDef = ir.roles[rId];
          if (!rDef) continue;
          for (const tr of rDef.triggers) {
            if (tr.kind === 'defer_effect' && tr.effectType === effectType && tr.stage === 'Nightfall') {
              dueStage = 'Nightfall';
            }
          }
        }
      }

      for (const tpId of targetPlayerIds) {
        const parents = [entry.nodeId];
        const locNode = findLastLocationNode(db, tpId, day);
        if (locNode) parents.push(locNode);

        if (isSubtype(ir.types, effectType, 'Kill')) {
          if (dueStage === 'Nightfall') {
            const tp = db.playersMap.get(tpId);
            if (tp) tp.bittenPending = true;
          }
          const kindTag: ProvenanceKind = dueStage === 'Nightfall' ? 'DeferredTrigger' : 'KillClaim';
          const cNodeId = assertFact(db, {
            kind: kindTag,
            stratum: 3,
            at: f.at,
            playerId: tpId,
            houseId: resolvedHouseId,
            summary:
              dueStage === 'Nightfall'
                ? `${effectType} auf ${tpId} in Haus ${resolvedHouseId ?? tpId} (fällig Nightfall ${day})`
                : resolvedHouseId
                  ? `KillClaim(${effectType}) von ${f.actorId} auf Haus ${resolvedHouseId} → trifft ${tpId}`
                  : `KillClaim(${effectType}) von ${f.actorId} gegen ${tpId}`,
            parents,
          });
          db.claims.push({
            id: `claim_${f.id}_${effectType}_${tpId}`,
            originDay: day,
            dueStage,
            kind: effectType,
            sourcePlayerId: f.actorId,
            sourceFactId: f.id,
            targetPlayerId: tpId,
            nodeId: cNodeId,
            resolved: false,
          });
        } else if (isSubtype(ir.types, effectType, 'Defense')) {
          const tp = db.playersMap.get(tpId);
          if (tp) tp.protectedBy = effectType;
          const sNodeId = assertFact(db, {
            kind: 'SaveClaim',
            stratum: 3,
            at: f.at,
            playerId: tpId,
            houseId: resolvedHouseId,
            summary: `SaveClaim(${effectType}) von ${f.actorId} für ${tpId}${resolvedHouseId ? ` (Haus ${resolvedHouseId})` : ''}`,
            parents,
          });
          db.defenses.push({
            id: `def_${f.id}_${effectType}_${tpId}`,
            originDay: day,
            kind: effectType,
            sourcePlayerId: f.actorId,
            targetPlayerId: tpId,
            nodeId: sNodeId,
            passive: false,
          });
        }
      }
    }
  }
}

function resolveDefenseIcon(
  ir: CompiledProgram,
  db: DatalogState,
  defenseType: string,
  sourcePlayerId: string,
  roleId?: string,
): { readonly icon: string; readonly label: string } {
  if (roleId && ir.roles[roleId]) {
    const def = ir.roles[roleId]!;
    return { icon: def.icon, label: def.name };
  }
  const actor = db.playersMap.get(sourcePlayerId);
  if (actor) {
    for (const rId of actor.roles) {
      const def = ir.roles[rId];
      if (!def) continue;
      if (
        def.intrinsicDefense === defenseType ||
        def.prompts.some((p) =>
          p.emits.some((e) => e.kind === 'effect' && e.effectType === defenseType),
        )
      ) {
        return { icon: def.icon, label: def.name };
      }
    }
    const first = actor.roles[0] ? ir.roles[actor.roles[0]] : undefined;
    if (first) return { icon: first.icon, label: first.name };
  }
  return { icon: '🛡️', label: defenseType };
}

/**
 * Linear Steps 3 & 4:
 * - Step 3: Resolve non-GiftAngriff Kills vs. Defenses
 * - Step 4: Resolve GiftAngriff Kills last & consolidate sacrificing/collateral defender fates
 */
export function resolveCycleClaimsStratum3(
  db: DatalogState,
  ir: CompiledProgram,
  day: number,
  at: PhaseTime,
  savedOut: { playerId: string; by: string; nodeId: string }[],
  edgeBlocksOut?: Map<string, NonNullable<NightEdge['blockedBy']>>,
): void {
  const cycleClaims = db.claims
    .filter((c) => c.originDay === day && !c.resolved)
    .sort((a, b) => {
      const pa = isSubtype(ir.types, a.kind, 'GiftAngriff') ? 1 : 0;
      const pb = isSubtype(ir.types, b.kind, 'GiftAngriff') ? 1 : 0;
      return pa - pb;
    });
  const cycleDefenses = db.defenses.filter((d) => d.originDay === day);

  const defenderEvents = new Map<
    string,
    { sacrificeKills: { kind: string; nodeId: string }[]; collateralKills: { kind: string; nodeId: string }[] }
  >();
  const factBlockStats = new Map<
    string,
    {
      blocked: number;
      pierced: number;
      defender?: NonNullable<NightEdge['blockedBy']>;
      defenderActive?: boolean;
    }
  >();
  const recordBlockStat = (
    claim: ClaimFact,
    didBlock: boolean,
    defender?: NonNullable<NightEdge['blockedBy']>,
    isActiveDefense?: boolean,
  ): void => {
    if (!edgeBlocksOut || !claim.sourceFactId) return;
    const cur = factBlockStats.get(claim.sourceFactId) ?? { blocked: 0, pierced: 0 };
    if (didBlock) {
      cur.blocked += 1;
      if (defender && (!cur.defender || (Boolean(isActiveDefense) && !cur.defenderActive))) {
        cur.defender = defender;
        cur.defenderActive = Boolean(isActiveDefense);
      }
    } else {
      cur.pierced += 1;
    }
    factBlockStats.set(claim.sourceFactId, cur);
  };

  for (const claim of cycleClaims) {
    const targetDefs = cycleDefenses
      .filter((d) => d.targetPlayerId === claim.targetPlayerId)
      .sort((a, b) => Number(a.passive) - Number(b.passive));

    const evaluated = targetDefs
      .filter((def) => {
        if (def.fromGrantedId && !db.grantedDefenses.some((gd) => gd.id === def.fromGrantedId)) {
          return false;
        }
        if (
          def.passive &&
          !def.fromGrantedId &&
          db.consumedIntrinsicDefenses.has(`${claim.targetPlayerId}:${def.kind}`)
        ) {
          return false;
        }
        return true;
      })
      .map((def) => {
        const disp = dispatchMethod('resolve', [claim.kind, def.kind], ir.rules, ir.types);
        return { def, disp };
      });

    let prevented = false;

    // Pass A: Direct blocks (Block, ConsumeAndBlock, RevealAndBlock)
    for (const { def, disp } of evaluated) {
      if (!disp.ok) continue;
      const outcomeKind = disp.outcome.kind;
      if (
        outcomeKind !== 'Block' &&
        outcomeKind !== 'ConsumeAndBlock' &&
        outcomeKind !== 'RevealAndBlock'
      ) {
        continue;
      }

      const reason = 'reason' in disp.outcome ? disp.outcome.reason : 'Geschützt';
      const parents =
        def.passive && !def.fromGrantedId ? [claim.nodeId] : [claim.nodeId, def.nodeId];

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

      if (outcomeKind === 'ConsumeAndBlock' || outcomeKind === 'RevealAndBlock') {
        consumeDefenseRecord(db, claim.targetPlayerId, def.kind, def.fromGrantedId);
      }

      claim.resolved = true;
      prevented = true;
      const defVis = resolveDefenseIcon(ir, db, def.kind, def.sourcePlayerId, def.roleId);
      recordBlockStat(
        claim,
        true,
        {
          defenseType: def.kind,
          sourcePlayerId: def.sourcePlayerId,
          icon: defVis.icon,
          label: defVis.label,
        },
        !def.passive,
      );
      const tp = db.playersMap.get(claim.targetPlayerId);
      if (tp && claim.dueStage === 'Nightfall') tp.bittenPending = false;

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

    if (prevented) continue;

    // Pass B: Sacrifice / Collateral outcomes (e.g. ByLocation Guardian) & Pierced logs
    for (const { def, disp } of evaluated) {
      const outcomeKind = disp.ok ? disp.outcome.kind : 'Pierce';
      const reason = disp.ok && 'reason' in disp.outcome ? disp.outcome.reason : 'Durchbrochen';
      const parents =
        def.passive && !def.fromGrantedId ? [claim.nodeId] : [claim.nodeId, def.nodeId];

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

      if (
        disp.ok &&
        (disp.outcome.kind === 'SacrificeDefender' || disp.outcome.kind === 'CollateralDefender')
      ) {
        linkPlayerOutcome(db, def.sourcePlayerId, resId);
        if (!defenderEvents.has(def.sourcePlayerId)) {
          defenderEvents.set(def.sourcePlayerId, { sacrificeKills: [], collateralKills: [] });
        }
        const ev = defenderEvents.get(def.sourcePlayerId)!;

        if (disp.outcome.kind === 'SacrificeDefender') {
          claim.resolved = true;
          prevented = true;
          const defVis = resolveDefenseIcon(ir, db, def.kind, def.sourcePlayerId, def.roleId);
          recordBlockStat(
            claim,
            true,
            {
              defenseType: def.kind,
              sourcePlayerId: def.sourcePlayerId,
              icon: defVis.icon,
              label: defVis.label,
            },
            !def.passive,
          );
          const tp = db.playersMap.get(claim.targetPlayerId);
          if (tp && claim.dueStage === 'Nightfall') tp.bittenPending = false;
          ev.sacrificeKills.push({ kind: disp.outcome.selfKillType, nodeId: resId });

          const survId = assertFact(db, {
            kind: 'Survived',
            stratum: 3,
            at,
            playerId: claim.targetPlayerId,
            summary: `${claim.targetPlayerId} durch ${def.kind} (${def.sourcePlayerId}) gerettet`,
            parents: [resId],
          });
          savedOut.push({
            playerId: claim.targetPlayerId,
            by: `${def.kind} (${def.sourcePlayerId})`,
            nodeId: survId,
          });
          break;
        } else {
          ev.collateralKills.push({ kind: disp.outcome.selfKillType, nodeId: resId });
        }
      }
    }

    if (!prevented) {
      recordBlockStat(claim, false);
    }
  }

  if (edgeBlocksOut) {
    for (const [factId, st] of factBlockStats.entries()) {
      if (st.blocked > 0 && st.pierced === 0 && st.defender) {
        edgeBlocksOut.set(`edge_${factId}`, st.defender);
      }
    }
  }

  // Consolidate all sacrifice/collateral events per defender into ONE KillClaim resolved at Dawn
  for (const [defenderId, ev] of defenderEvents.entries()) {
    const allEvs = [...ev.collateralKills, ...ev.sacrificeKills];
    if (allEvs.length === 0) continue;

    const killKind = allEvs[0]!.kind;
    const causeNodes = allEvs.map((x) => x.nodeId);
    const cId = assertFact(db, {
      kind: 'KillClaim',
      stratum: 3,
      at,
      playerId: defenderId,
      summary: `${defenderId} trägt Beschützer-Konsequenz (${killKind})`,
      parents: causeNodes,
    });
    db.claims.push({
      id: `defender_fate_${day}_${defenderId}`,
      originDay: day,
      dueStage: 'Dawn',
      kind: killKind,
      sourcePlayerId: defenderId,
      targetPlayerId: defenderId,
      nodeId: cId,
      resolved: false,
    });
  }
}

export function annotateAttackEdgesWithBlocks(
  edges: readonly NightEdge[],
  edgeBlocks: ReadonlyMap<string, NonNullable<NightEdge['blockedBy']>>,
): NightEdge[] {
  return edges.map((edge) => {
    const blockedBy = edgeBlocks.get(edge.id);
    if (!blockedBy || edge.category !== 'attack') return edge;
    return { ...edge, blockedBy };
  });
}

export function computeSpeculativeNightEdgeBlocks(
  db: DatalogState,
  ir: CompiledProgram,
  day: number,
  nightActions: readonly LoggedActionEntry[],
  finalOcc: Record<string, string[]>,
): Map<string, NonNullable<NightEdge['blockedBy']>> {
  const scratchDb: DatalogState = {
    playersMap: new Map(
      Array.from(db.playersMap.entries()).map(([id, p]) => [
        id,
        {
          ...p,
          roles: [...p.roles],
          tags: [...p.tags],
        },
      ]),
    ),
    provenance: {},
    provenanceOrder: [],
    playerOutcomeNodes: {},
    relations: db.relations.map((r) => ({ ...r })),
    grantedDefenses: db.grantedDefenses.map((gd) => ({ ...gd })),
    druggedByDay: new Map(
      Array.from(db.druggedByDay.entries()).map(([d, list]) => [d, [...list]]),
    ),
    buffs: db.buffs.map((b) => ({ ...b })),
    voteQuotaByDay: new Map(db.voteQuotaByDay),
    announcementsByDay: new Map(),
    claims: [],
    defenses: [],
    consumedIntrinsicDefenses: new Set(db.consumedIntrinsicDefenses),
    nodeSeq: 0,
  };

  dispatchDrugEffects(scratchDb, ir, day, new Set<number>());
  expandCycleClaimsAndDefenses(scratchDb, ir, day, nightActions, finalOcc, [], []);
  const edgeBlocks = new Map<string, NonNullable<NightEdge['blockedBy']>>();
  resolveCycleClaimsStratum3(
    scratchDb,
    ir,
    day,
    { day, stage: 'Dawn' },
    [],
    edgeBlocks,
  );
  return edgeBlocks;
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

      // Collect all active passive / granted defenses of this player
      const candidateDefs: {
        kind: string;
        roleId: string;
        fromGrantedId?: string;
        nodeId?: string;
      }[] = [];

      for (const rId of player.roles) {
        const rDef = ir.roles[rId];
        if (
          rDef?.intrinsicDefense &&
          !db.consumedIntrinsicDefenses.has(`${player.playerId}:${rDef.intrinsicDefense}`)
        ) {
          candidateDefs.push({ kind: rDef.intrinsicDefense, roleId: rId });
        }
      }
      for (const gd of db.grantedDefenses) {
        if (gd.playerId === player.playerId) {
          candidateDefs.push({
            kind: gd.defenseType,
            roleId: player.roles[0] ?? 'Defense',
            fromGrantedId: gd.id,
            nodeId: gd.nodeId,
          });
        }
      }

      let blocked = false;
      for (const cDef of candidateDefs) {
        const disp = dispatchMethod('resolve', [claim.kind, cDef.kind], ir.rules, ir.types);
        if (
          disp.ok &&
          (disp.outcome.kind === 'Block' ||
            disp.outcome.kind === 'ConsumeAndBlock' ||
            disp.outcome.kind === 'RevealAndBlock')
        ) {
          const parents = cDef.nodeId ? [claim.nodeId, cDef.nodeId] : [claim.nodeId];
          const resId = assertFact(db, {
            kind: 'Resolution',
            stratum: 4,
            at,
            playerId: player.playerId,
            summary: `${disp.outcome.kind}: ${claim.kind} vs. ${cDef.kind} (${disp.outcome.reason})`,
            ruleId: disp.winner.id,
            ruleLayer: disp.winner.layer,
            overriddenRuleIds: disp.overridden.map((r) => r.id),
            parents,
          });

          if (
            disp.outcome.kind === 'ConsumeAndBlock' ||
            disp.outcome.kind === 'RevealAndBlock'
          ) {
            consumeDefenseRecord(db, player.playerId, cDef.kind, cDef.fromGrantedId);
          }

          if (disp.outcome.kind === 'RevealAndBlock') {
            const roleDef = ir.roles[cDef.roleId];
            const tagName = `${cDef.roleId}-enthüllt`;
            if (!player.tags.includes(tagName)) {
              player.tags.push(tagName);
            }
            const annText = `${roleDef?.icon ?? '👑'} ${player.name} outet sich als ${roleDef?.name ?? cDef.roleId} und überlebt diese Abstimmung!`;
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
            summary: `${player.playerId} überlebt ${claim.kind} durch ${cDef.kind}`,
            parents: [resId],
          });
          report.saved?.push({
            playerId: player.playerId,
            by: `${cDef.kind} (${cDef.roleId})`,
            nodeId: survId,
          });
          if (claim.dueStage === 'Nightfall') player.bittenPending = false;
          blocked = true;
          break;
        }
      }

      if (blocked) continue;

      const d = dispatchMethod('resolve', [claim.kind, 'KeinSchutz'], ir.rules, ir.types);
      const reason = d.ok && 'reason' in d.outcome ? d.outcome.reason : 'Unaufhaltsam';
      const resId = assertFact(db, {
        kind: 'Resolution',
        stratum: 4,
        at,
        playerId: player.playerId,
        summary: `Pierce: ${claim.kind} → ${player.playerId} (${reason})`,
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

      // 1. Role win condition check (win_on trigger + optional day/buff)
      const winnerDisplayName = deadPlayer.name.trim() || `#${deadPlayer.seatIndex + 1}`;
      for (const rId of deadPlayer.roles) {
        const roleDef = ir.roles[rId];
        if (!roleDef) continue;
        const wc = roleDef.winCondition;
        if (wc && wc.triggerCause === dead.cause) {
          const dayMatches = wc.day === undefined || at.day === wc.day;
          const buffMatches = wc.buff
            ? Boolean(hasActiveBuff(db, dead.playerId, wc.buff, at.day))
            : false;
          if (dayMatches || buffMatches) {
            const msg = `${winnerDisplayName} (${roleDef.name}) gewinnt solo durch ${dead.cause} an Tag ${at.day}!`;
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
          const msg = `${winnerDisplayName} (${roleDef.name}) gewinnt durch ${dead.cause}!`;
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

      // 2. Generic trigger evaluation (`on rel(...) died => kill(...)` and `on self died => prompt(...)`)
      // 2a. Relation-death triggers:
      // - symmetric relations trigger the rule defined in active packs for `edge.rel`
      // - directed relations (`from -> to`) trigger if living `from` has a role with matching `on_rel_died`
      for (const edge of db.relations) {
        let affectedId: string | undefined;
        if (edge.from === dead.playerId) {
          if (edge.symmetric) affectedId = edge.to;
        } else if (edge.to === dead.playerId) {
          affectedId = edge.from;
        }
        if (!affectedId) continue;

        const affected = db.playersMap.get(affectedId);
        if (!affected || !affected.alive) continue;

        const matchingTriggers = edge.symmetric
          ? Object.values(ir.roles).flatMap((r) => r.triggers)
          : affected.roles.flatMap((rId) => ir.roles[rId]?.triggers ?? []);

        const seenKillKinds = new Set<string>();
        for (const trig of matchingTriggers) {
          if (trig.kind !== 'on_rel_died' || trig.rel !== edge.rel) continue;
          if (seenKillKinds.has(trig.killKind)) continue;
          seenKillKinds.add(trig.killKind);

          const kcId = assertFact(db, {
            kind: 'KillClaim',
            stratum: 4,
            at,
            playerId: affected.playerId,
            summary: `Relations-Kaskade (${trig.rel}): ${affected.playerId} verliert ${dead.playerId}`,
            parents: [dead.diedNodeId, edge.nodeId],
          });
          nextWave.push({
            id: `rel_kill_${trig.rel}_${dead.playerId}_${affected.playerId}_${trig.killKind}_${at.day}_${at.stage}`,
            originDay: at.day,
            dueStage: (at.stage === 'Night'
              ? 'Dawn'
              : at.stage) as ClaimFact['dueStage'],
            kind: trig.killKind,
            sourcePlayerId: dead.playerId,
            targetPlayerId: affected.playerId,
            nodeId: kcId,
            resolved: false,
          });
        }
      }

      // 2b. Self-death reactive prompt triggers (e.g. Jäger)
      for (const rId of deadPlayer.roles) {
        const roleDef = ir.roles[rId];
        if (!roleDef) continue;
        for (const trig of roleDef.triggers) {
          if (trig.kind !== 'on_self_died') continue;
          const promptDef = roleDef.prompts.find((p) => p.id === trig.promptId);
          if (!promptDef) continue;
          const answered = log.some(
            (f) =>
              f.kind === 'ActionLogged' &&
              f.promptId === trig.promptId &&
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
            const hasAnyAssigned = Array.from(db.playersMap.values()).some((p) => p.roles.length > 0);
            const allowedTargetIds = Array.from(db.playersMap.values())
              .sort((a, b) => a.seatIndex - b.seatIndex)
              .filter(
                (cand) =>
                  cand.alive &&
                  (!hasAnyAssigned || cand.roles.length > 0) &&
                  cand.playerId !== dead.playerId,
              )
              .map((cand) => cand.playerId);
            reactivePromptsOut.push({
              promptId: trig.promptId,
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

    wave = nextWave;
  }

  // Prune reactive prompts that no longer have any living assigned targets (e.g., mutual death leaves 0 alive)
  const hasAnyAssignedPost = Array.from(db.playersMap.values()).some((p) => p.roles.length > 0);
  for (let i = reactivePromptsOut.length - 1; i >= 0; i -= 1) {
    const rp = reactivePromptsOut[i]!;
    const filteredTargets = Array.from(db.playersMap.values())
      .sort((a, b) => a.seatIndex - b.seatIndex)
      .filter(
        (cand) =>
          cand.alive &&
          (!hasAnyAssignedPost || cand.roles.length > 0) &&
          cand.playerId !== rp.actorId,
      )
      .map((cand) => cand.playerId);
    if (filteredTargets.length === 0) {
      reactivePromptsOut.splice(i, 1);
    } else {
      reactivePromptsOut[i] = { ...rp, allowedTargetIds: filteredTargets };
    }
  }
}
