import type { CompiledProgram } from '../dsl/ir.ts';
import type { EvaluationResult, PlayerRuntimeState } from './types.ts';

export type SoleWinner = {
  readonly icon: string;
  readonly label: string;
};

export type GameOutcome = {
  readonly kind: 'win' | 'draw';
  readonly icon: string;
  readonly label: string;
  readonly detail?: string;
  readonly isShortVictory?: boolean;
};

type WinningParty = {
  readonly key: string;
  readonly icon: string;
  readonly label: string;
};

function getPlayerWinningParty(ir: CompiledProgram, p: PlayerRuntimeState): WinningParty | null {
  if (p.roles.length === 0) return null;
  let soloRoleId: string | undefined;
  const targetFactions: string[] = [];

  for (const rId of p.roles) {
    const def = ir.roles[rId];
    if (!def) continue;
    if (def.winsWith.kind === 'self') {
      soloRoleId = soloRoleId ?? def.id;
    } else {
      targetFactions.push(def.winsWith.factionId);
    }
  }

  if (soloRoleId) {
    const def = ir.roles[soloRoleId]!;
    return {
      key: `solo:${p.playerId}`,
      icon: def.icon,
      label: `${def.name} gewinnt!`,
    };
  }

  if (targetFactions.length === 0) return null;
  const uniqueFactions = Array.from(new Set(targetFactions));
  const chosen =
    uniqueFactions.find((fId) => (ir.factions[fId]?.prompts.length ?? 0) > 0) ?? uniqueFactions[0]!;
  const faction = ir.factions[chosen];
  const factionLabel = faction?.label ?? chosen;
  return {
    key: `faction:${chosen}`,
    icon: faction?.icon ?? '🏆',
    label: factionLabel === 'Dorf' ? 'Dorf gewinnt!' : `${factionLabel} gewinnen!`,
  };
}

function detectSoleWinningFactionFromList(
  ir: CompiledProgram,
  group: readonly PlayerRuntimeState[],
): SoleWinner | null {
  const assigned = group.filter((p) => p.roles.length > 0);
  if (assigned.length === 0) return null;

  if (assigned.length === 2 && assigned[0]!.loversWith.includes(assigned[1]!.playerId)) {
    const pa = getPlayerWinningParty(ir, assigned[0]!);
    const pb = getPlayerWinningParty(ir, assigned[1]!);
    if (pa && pb && pa.key !== pb.key) {
      return { icon: '💘', label: 'Liebespaar gewinnt!' };
    }
  }

  const parties = assigned
    .map((p) => getPlayerWinningParty(ir, p))
    .filter((party): party is WinningParty => party !== null);
  if (parties.length !== assigned.length) return null;

  const uniqueKeys = new Set(parties.map((party) => party.key));
  if (uniqueKeys.size !== 1) return null;

  const sole = parties[0]!;
  return { icon: sole.icon, label: sole.label };
}

export function detectSoleWinningFaction(
  ir: CompiledProgram,
  players: readonly PlayerRuntimeState[],
): SoleWinner | null {
  return detectSoleWinningFactionFromList(
    ir,
    players.filter((p) => p.alive && p.roles.length > 0),
  );
}

function areAllLivingDoomedByDeferredKill(living: readonly PlayerRuntimeState[]): boolean {
  const doomed = new Set(living.filter((p) => p.bittenPending).map((p) => p.playerId));
  if (doomed.size === 0) return false;

  const livingIds = new Set(living.map((p) => p.playerId));
  let changed = true;
  while (changed) {
    changed = false;
    for (const p of living) {
      if (doomed.has(p.playerId)) continue;
      if (p.loversWith.some((partnerId) => livingIds.has(partnerId) && doomed.has(partnerId))) {
        doomed.add(p.playerId);
        changed = true;
      }
    }
  }

  return doomed.size === living.length;
}

export function detectGameOutcome(
  ir: CompiledProgram,
  evaluation: EvaluationResult,
): GameOutcome | null {
  if (
    evaluation.currentPhase.day <= 0 ||
    evaluation.players.length === 0 ||
    evaluation.reactivePrompts.length > 0
  ) {
    return null;
  }

  const sameDayWinAlerts = evaluation.phaseReports
    .filter((r) => r.at.day === evaluation.currentPhase.day)
    .flatMap((r) => r.winAlerts);

  if (sameDayWinAlerts.length > 0) {
    const uniqueMessages: string[] = [];
    for (const alert of sameDayWinAlerts) {
      if (!uniqueMessages.includes(alert.message)) {
        uniqueMessages.push(alert.message);
      }
    }
    const firstRole = sameDayWinAlerts[0]!.roleId;
    const icon = ir.roles[firstRole]?.icon ?? '🏆';
    return {
      kind: 'win',
      icon,
      label: uniqueMessages.join(' · '),
    };
  }

  const living = evaluation.players.filter((p) => p.alive);
  if (living.length === 0) {
    if (evaluation.currentPhase.stage === 'Nightfall') {
      const nightfallVictims = evaluation.players.filter(
        (p) =>
          p.diedAt?.day === evaluation.currentPhase.day && p.diedAt?.stage === 'Nightfall',
      );
      if (nightfallVictims.length > 0) {
        const sole = detectSoleWinningFactionFromList(ir, nightfallVictims);
        if (sole !== null) {
          return {
            kind: 'win',
            icon: sole.icon,
            label: sole.label,
            detail: 'Kurzer Sieg — letzte Überlebende sterben danach in der Abenddämmerung',
            isShortVictory: true,
          };
        }
      }
    }
    return {
      kind: 'draw',
      icon: '💀',
      label: 'Unentschieden — Alle sind gestorben!',
    };
  }

  if (evaluation.currentPhase.stage === 'Night' && evaluation.currentPhase.day === 1) {
    return null;
  }

  const hasAnyAssignedRole = evaluation.players.some((p) => p.roles.length > 0);
  if (!hasAnyAssignedRole) return null;

  const livingAssigned = living.filter((p) => p.roles.length > 0);
  if (livingAssigned.length === 0) {
    if (evaluation.currentPhase.stage === 'Nightfall') {
      const nightfallVictims = evaluation.players.filter(
        (p) =>
          p.roles.length > 0 &&
          p.diedAt?.day === evaluation.currentPhase.day &&
          p.diedAt?.stage === 'Nightfall',
      );
      if (nightfallVictims.length > 0) {
        const sole = detectSoleWinningFactionFromList(ir, nightfallVictims);
        if (sole !== null) {
          return {
            kind: 'win',
            icon: sole.icon,
            label: sole.label,
            detail: 'Kurzer Sieg — letzte Überlebende sterben danach in der Abenddämmerung',
            isShortVictory: true,
          };
        }
      }
    }
    return {
      kind: 'draw',
      icon: '💀',
      label: 'Unentschieden — Alle sind gestorben!',
    };
  }

  const sole = detectSoleWinningFactionFromList(ir, livingAssigned);
  if (sole === null) return null;

  if (areAllLivingDoomedByDeferredKill(livingAssigned)) {
    return {
      kind: 'win',
      icon: sole.icon,
      label: sole.label,
      detail: 'Kurzer Sieg — letzte Überlebende sterben noch am Abend',
      isShortVictory: true,
    };
  }

  return {
    kind: 'win',
    icon: sole.icon,
    label: sole.label,
  };
}
