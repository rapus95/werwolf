import { getAuraStructForPlayer, resolveInspectionOutcome } from '../engine/datalog.ts';
import { dispatchMethod, isSubtype } from '../engine/dispatch.ts';
import { getCausalSpotlightForPlayer } from '../engine/evaluator.ts';
import { detectGameOutcome } from '../engine/outcome.ts';
import { areRolelessSeatsDisabled } from '../engine/scheduler.ts';
import type {
  EvaluationResult,
  NightEdge,
  PhaseReport,
  PlayerRuntimeState,
  ScheduledPrompt,
} from '../engine/types.ts';
import {
  computeCircleSeatPos,
  computeGroupSeatWorldPositions,
  getGroupBoxDimensions,
  getPlayerDisplayName,
  getSeatNodeRadius,
  getSeatStep,
  rotatePointAroundCenter,
  type SeatGroup,
  type StoreState,
} from '../store/gameStore.ts';

export type CircleCallbacks = {
  readonly onSelectPlayer: (playerId: string) => void;
  readonly onInspectPlayer: (playerId: string) => void;
  readonly onToggleInspectMode: () => void;
  readonly onSkipPrompt?: () => void;
  readonly onCommitPrompt?: () => void;
  readonly onCancelInspectSelection?: () => void;
  readonly onSkipLynch?: () => void;
  readonly onSetInfoRole?: (roleId: string | null) => void;
  readonly onSwapSeats: (playerA: string, playerB: string) => void;
  readonly onJoinSeatGroup: (
    playerId: string,
    targetGroupId: string,
    insertIndex: number,
  ) => void;
  readonly onMoveSeatToFreeSpace: (playerId: string, x: number, y: number) => void;
  readonly onMoveSeatGroup: (groupId: string, x: number, y: number) => void;
  readonly onSetSeatGroupRotation: (groupId: string, degrees: number) => void;
  readonly onSelectSeatGroup: (groupId: string | null) => void;
  readonly onDropSlotOnPlayer: (playerId: string, slotId: string) => void;
  readonly onSpatialDrop: (targetIds: readonly string[], commitImmediately: boolean) => void;
  readonly onConfirmAssignReassign?: () => void;
  readonly onConfirmAssignKeepBoth?: () => void;
  readonly onCancelAssignConflict?: () => void;
  readonly onPickReassignHolder?: (playerId: string) => void;
};

type Point = { readonly x: number; readonly y: number };

const EDGE_COLOR: Readonly<Record<NightEdge['category'], string>> = {
  visit: '#facc15',    // Gelb: Besuch / Pull
  drug: '#ec4899',     // Pink: Drogen
  defense: '#22c55e',  // Grün: Schutz / Heilung
  attack: '#ef4444',   // Rot: Angriff
  inspect: '#38bdf8',  // Cyan: Prüfung
  relation: '#a855f7', // Violett: Verliebt / Designiert
};

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clientToSvg(svg: SVGSVGElement, clientX: number, clientY: number): Point {
  const ctm = svg.getScreenCTM();
  if (ctm) {
    const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: pt.x, y: pt.y };
  }
  const rect = svg.getBoundingClientRect();
  const size = Math.min(Math.max(rect.width, 1), Math.max(rect.height, 1));
  const ox = rect.left + (rect.width - size) / 2;
  const oy = rect.top + (rect.height - size) / 2;
  return {
    x: ((clientX - ox) / size) * 540,
    y: ((clientY - oy) / size) * 540,
  };
}

function curvedEdgePath(
  from: Point,
  to: Point,
  curveOffset: number,
  padStart: number,
  padEnd: number,
): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const clampedStart = Math.min(padStart, len * 0.35);
  const clampedEnd = Math.min(padEnd, len * 0.35);
  const sx = from.x + (dx / len) * clampedStart;
  const sy = from.y + (dy / len) * clampedStart;
  const ex = to.x - (dx / len) * clampedEnd;
  const ey = to.y - (dy / len) * clampedEnd;

  const mx = (sx + ex) / 2;
  const my = (sy + ey) / 2;
  const nx = -dy / len;
  const ny = dx / len;
  const cx = mx + nx * curveOffset;
  const cy = my + ny * curveOffset;
  return `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`;
}

export type CirclePreviewContext = {
  readonly evaluation: EvaluationResult;
  readonly allowedTargetIds?: readonly string[];
  readonly isTimeTravel?: boolean;
  readonly isLynch?: boolean;
};

export type WakeOverlayModel = {
  readonly phaseLabel: string;
  readonly badgeText?: string;
  readonly icons: string;
  readonly roleTitle: string;
  readonly promptLabel: string;
  readonly accentColor: string;
  readonly isDeadBluff?: boolean;
};

export type CircleDisplayOptions = {
  readonly compassDeltaDeg?: number;
  readonly swapMode?: boolean;
  readonly swapFirstId?: string | null;
  readonly wakeOverlay?: WakeOverlayModel | null;
  readonly onDismissWakeOverlay?: () => void;
};

export function renderCircleSvg(
  container: HTMLElement,
  state: StoreState,
  activePrompt: ScheduledPrompt | null,
  cb: CircleCallbacks,
  preview?: CirclePreviewContext,
  displayOpts?: CircleDisplayOptions,
): void {
  const activeEval = preview?.evaluation ?? state.evaluation;
  const { players, currentPhase, edges } = activeEval;
  const isTimeTravel = Boolean(preview?.isTimeTravel);
  const isSeatEdit = state.activeView === 'seats';
  const isSetupView = isSeatEdit || currentPhase.day === 0;
  const baseRoomRot = state.roomLayout.roomRotation ?? 0;
  const compassDelta = isSeatEdit ? 0 : (displayOpts?.compassDeltaDeg ?? 0);
  const effectiveRotation = ((Math.round(baseRoomRot + compassDelta) % 360) + 360) % 360;
  const swapMode = Boolean(isSeatEdit && displayOpts?.swapMode);
  const swapFirstId = swapMode ? (displayOpts?.swapFirstId ?? null) : null;
  const count = players.length;
  const nodeR = getSeatNodeRadius(count);
  const step = getSeatStep(nodeR);
  const innerR = nodeR - 4;
  const worldPositions = computeGroupSeatWorldPositions(
    state.roomLayout.groups,
    count,
    effectiveRotation,
  );
  const posById = new Map<string, Point>();
  players.forEach((p, idx) => {
    const pos = worldPositions[p.playerId] ?? computeCircleSeatPos(idx, count);
    posById.set(p.playerId, pos);
  });

  const spotlight = state.inspectedPlayerId
    ? getCausalSpotlightForPlayer(activeEval, state.inspectedPlayerId)
    : null;

  const rolelessDisabled =
    !isSetupView && areRolelessSeatsDisabled(state.ir, activeEval, state.setupDeck);
  const gameOutcome =
    !isSetupView && !isTimeTravel ? detectGameOutcome(state.ir, activeEval) : null;
  const pendingReassign = !isSeatEdit && !isTimeTravel ? state.pendingRoleReassign : null;
  const isPickingReassignHolder = pendingReassign?.step === 'pick_new_holder';
  const isLiveVote = !isTimeTravel && !gameOutcome && !activePrompt && currentPhase.stage === 'Vote';
  const allowedTargets = isPickingReassignHolder
    ? pendingReassign!.allowedNewHolderIds
    : (preview?.allowedTargetIds ??
      activePrompt?.allowedTargetIds ??
      (isLiveVote
        ? players
            .filter((p) => p.alive && (!rolelessDisabled || p.roles.length > 0))
            .map((p) => p.playerId)
        : []));
  const hasFilterPrompt = isPickingReassignHolder
    ? true
    : isTimeTravel
      ? allowedTargets.length > 0
      : Boolean(activePrompt && !activePrompt.isDeadBluff && !activePrompt.isRevealOnly) || isLiveVote;
  const allowedSet = new Set(allowedTargets);
  const selectedSet = new Set(
    preview?.isLynch || (!activePrompt && currentPhase.stage === 'Vote')
      ? state.selectedLynchIds
      : state.selectedTargetIds,
  );
  const activeActorSet = new Set(isTimeTravel ? [] : activePrompt?.actorIds ?? []);
  const hasFreeMoveEmit =
    !isTimeTravel &&
    (activePrompt?.prompt.emits.some((e) => e.kind === 'move' && e.subject === 'target') ?? false);
  const delegatedSubjectId =
    !isTimeTravel && activePrompt?.subjectPlayerId && !activeActorSet.has(activePrompt.subjectPlayerId)
      ? activePrompt.subjectPlayerId
      : !isTimeTravel && hasFreeMoveEmit && state.selectedTargetIds.length === 1
        ? state.selectedTargetIds[0]
        : undefined;
  const anchorHouseId = isTimeTravel ? undefined : activePrompt?.anchorHouseId;
  const hasMoveEmit = !isTimeTravel && (activePrompt?.prompt.emits.some((e) => e.kind === 'move') ?? false);
  const hasPullEmit = !isTimeTravel && (activePrompt?.prompt.emits.some((e) => e.kind === 'pull') ?? false);

  const stageReport: PhaseReport | null = !isSetupView
    ? (() => {
        if (currentPhase.stage === 'Dawn') {
          return (
            [...activeEval.phaseReports]
              .reverse()
              .find((r) => r.at.day === currentPhase.day && r.at.stage === 'Dawn') ?? null
          );
        }
        if (currentPhase.stage === 'Nightfall') {
          return (
            [...activeEval.phaseReports]
              .reverse()
              .find((r) => r.at.day === currentPhase.day && r.at.stage === 'Nightfall') ?? null
          );
        }
        if ((isTimeTravel || Boolean(gameOutcome)) && currentPhase.stage === 'Vote') {
          return (
            [...activeEval.phaseReports]
              .reverse()
              .find((r) => r.at.day === currentPhase.day && r.at.stage === 'Vote') ?? null
          );
        }
        return null;
      })()
    : null;

  const freshDeathByPlayer = new Map<string, string[]>();
  const freshSavedByPlayer = new Map<string, string[]>();
  const freshMissByHouse = new Map<string, string[]>();
  if (stageReport) {
    for (const d of stageReport.deaths) {
      const list = freshDeathByPlayer.get(d.playerId) ?? [];
      if (!list.includes(d.cause)) list.push(d.cause);
      freshDeathByPlayer.set(d.playerId, list);
    }
    for (const s of stageReport.saved) {
      const list = freshSavedByPlayer.get(s.playerId) ?? [];
      if (!list.includes(s.by)) list.push(s.by);
      freshSavedByPlayer.set(s.playerId, list);
    }
    for (const m of stageReport.emptyMisses) {
      const list = freshMissByHouse.get(m.houseId) ?? [];
      if (!list.includes(m.effectType)) list.push(m.effectType);
      freshMissByHouse.set(m.houseId, list);
    }
  }

  const auraReveal: {
    readonly targetId: string;
    readonly targetLabel: string;
    readonly signal: string;
    readonly label: string;
    readonly icon: string;
    readonly outerFill: string;
    readonly innerFill: string;
    readonly ringColor: string;
    readonly accentColor: string;
    readonly isHouseMode: boolean;
    readonly emptyHouse?: boolean;
    readonly revealCards?: readonly {
      readonly icon: string;
      readonly name: string;
      readonly color: string;
    }[];
  } | null = (() => {
    if (
      isSetupView ||
      isTimeTravel ||
      !activePrompt ||
      activePrompt.prompt.hint.kind !== 'aura_inspect' ||
      state.selectedTargetIds.length !== 1
    ) {
      return null;
    }
    const targetId = state.selectedTargetIds[0]!;
    const targetPlayer = players.find((pl) => pl.playerId === targetId);
    if (!targetPlayer) return null;

    const lens = activePrompt.prompt.hint.lens;
    const targetMode = state.ir.targetModes[lens] ?? 'ByPlayer';
    const isHouseMode = targetMode === 'ByHouse' || targetMode === 'ByLocation';
    const houseId = targetMode === 'ByLocation' ? targetPlayer.inHouseId : targetId;
    const houseLabel = `Haus ${getPlayerDisplayName(players, houseId)}`;
    const occupants = isHouseMode
      ? (activeEval.houseOccupancy[houseId] ?? [])
          .map((id) => players.find((pl) => pl.playerId === id))
          .filter((pl): pl is PlayerRuntimeState => Boolean(pl))
      : [targetPlayer];

    const isRevealLens = Boolean(state.ir.types[lens] && isSubtype(state.ir.types, lens, 'RevealInfo'));

    if (isHouseMode && isRevealLens) {
      if (occupants.length === 0) {
        return {
          targetId,
          targetLabel: houseLabel,
          signal: 'reveal',
          label: 'Niemand zuhause',
          icon: '🏚️',
          outerFill: '#1e293b',
          innerFill: '#334155',
          ringColor: '#94a3b8',
          accentColor: '#94a3b8',
          isHouseMode: true,
          emptyHouse: true,
          revealCards: [],
        };
      }

      const revealCards = occupants
        .map((occ) => {
          const defs = occ.roles
            .map((rId) => state.ir.roles[rId])
            .filter((d): d is NonNullable<typeof d> => Boolean(d));
          return {
            icon: defs.map((d) => d.icon).join('') || '🎭',
            name: defs.map((d) => d.name).join(' + ') || 'Ohne Rolle',
            color: defs[0]?.color ?? '#38bdf8',
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name, 'de'));

      return {
        targetId,
        targetLabel: houseLabel,
        signal: 'reveal',
        label: revealCards.map((c) => c.name).join(' · '),
        icon: revealCards[0]!.icon,
        outerFill: '#0c4a6e',
        innerFill: '#0369a1',
        ringColor: '#38bdf8',
        accentColor: revealCards.length === 1 ? revealCards[0]!.color : '#38bdf8',
        isHouseMode: true,
        emptyHouse: false,
        revealCards,
      };
    }

    if (isHouseMode) {
      if (occupants.length === 0) {
        return {
          targetId,
          targetLabel: houseLabel,
          signal: 'empty',
          label: 'Haus leer',
          icon: '🏚️',
          outerFill: '#1e293b',
          innerFill: '#334155',
          ringColor: '#94a3b8',
          accentColor: '#94a3b8',
          isHouseMode: true,
          emptyHouse: true,
        };
      }

      const signals = occupants
        .map((occ) => {
          const aura = getAuraStructForPlayer(
            {
              playerId: occ.playerId,
              name: occ.name,
              seatIndex: occ.seatIndex,
              alive: occ.alive,
              roles: [...occ.roles],
              tags: [...occ.tags],
            },
            state.ir,
          );
          const res = dispatchMethod('inspect', [lens, aura], state.ir.rules, state.ir.types);
          return res.ok ? resolveInspectionOutcome(res, occ, state.ir) : null;
        })
        .filter((s): s is NonNullable<typeof s> => Boolean(s));

      if (signals.length === 0) return null;
      const countSuffix = occupants.length > 1 ? ` (${occupants.length})` : '';
      const hasVamp = signals.some((s) => s.signal === 'vampire');
      const hasEvil = signals.some((s) => s.signal === 'evil');
      const allGood = signals.every((s) => s.signal === 'good');
      if (hasVamp || hasEvil) {
        return {
          targetId,
          targetLabel: houseLabel,
          signal: hasVamp ? 'vampire' : 'evil',
          label: `Böse${countSuffix}`,
          icon: hasVamp ? '🧛' : '🐺',
          outerFill: '#7f1d1d',
          innerFill: '#b91c1c',
          ringColor: '#ff4d4f',
          accentColor: '#ef4444',
          isHouseMode: true,
        };
      }
      if (allGood) {
        return {
          targetId,
          targetLabel: houseLabel,
          signal: 'good',
          label: `Gut${countSuffix}`,
          icon: '🏘️',
          outerFill: '#065f46',
          innerFill: '#15803d',
          ringColor: '#4ade80',
          accentColor: '#22c55e',
          isHouseMode: true,
        };
      }
      return {
        targetId,
        targetLabel: houseLabel,
        signal: 'neutral',
        label: `Neutral${countSuffix}`,
        icon: '👁️',
        outerFill: '#78350f',
        innerFill: '#b45309',
        ringColor: '#fbbf24',
        accentColor: '#f59e0b',
        isHouseMode: true,
      };
    }

    const aura = getAuraStructForPlayer(
      {
        playerId: targetPlayer.playerId,
        name: targetPlayer.name,
        seatIndex: targetPlayer.seatIndex,
        alive: targetPlayer.alive,
        roles: [...targetPlayer.roles],
        tags: [...targetPlayer.tags],
      },
      state.ir,
    );
    const res = dispatchMethod(
      'inspect',
      [lens, aura],
      state.ir.rules,
      state.ir.types,
    );
    if (!res.ok) return null;

    const targetLabel = getPlayerDisplayName(players, targetId);
    const resolved = resolveInspectionOutcome(res, targetPlayer, state.ir);
    if (resolved.signal === 'reveal') {
      const primaryRole = targetPlayer.roles[0] ? state.ir.roles[targetPlayer.roles[0]] : undefined;
      return {
        targetId,
        targetLabel,
        signal: resolved.signal,
        label: resolved.label,
        icon: primaryRole?.icon ?? '👁️',
        outerFill: '#0c4a6e',
        innerFill: '#0369a1',
        ringColor: '#38bdf8',
        accentColor: primaryRole?.color ?? '#38bdf8',
        isHouseMode: false,
      };
    }
    if (resolved.signal === 'good') {
      return {
        targetId,
        targetLabel,
        signal: resolved.signal,
        label: resolved.label,
        icon: '🏘️',
        outerFill: '#065f46',
        innerFill: '#15803d',
        ringColor: '#4ade80',
        accentColor: '#22c55e',
        isHouseMode: false,
      };
    }
    if (resolved.signal === 'evil' || resolved.signal === 'vampire') {
      return {
        targetId,
        targetLabel,
        signal: resolved.signal,
        label: resolved.label,
        icon: resolved.signal === 'vampire' ? '🧛' : '🐺',
        outerFill: '#7f1d1d',
        innerFill: '#b91c1c',
        ringColor: '#ff4d4f',
        accentColor: '#ef4444',
        isHouseMode: false,
      };
    }
    return {
      targetId,
      targetLabel,
      signal: resolved.signal,
      label: resolved.label,
      icon: '👁️',
      outerFill: '#78350f',
      innerFill: '#b45309',
      ringColor: '#fbbf24',
      accentColor: '#f59e0b',
      isHouseMode: false,
    };
  })();

  let hudPrimaryRole: string | null = null;
  const activeHudLabel: string | null = (() => {
    if (isSeatEdit || isTimeTravel || spotlight || state.inspectMode) return null;
    if (activePrompt) {
      if (activePrompt.isRoleAssign) {
        const roles = activePrompt.assignRoles ?? [activePrompt.roleId];
        hudPrimaryRole = roles[0] ?? activePrompt.roleId;
        const icons = roles.map((r) => state.ir.roles[r]?.icon ?? '🎭').join('');
        const max = activePrompt.prompt.select.max;
        return `➕ ${icons} ${roles.join('+')} (${state.selectedTargetIds.length}/${max})`;
      }
      hudPrimaryRole = activePrompt.roleId;
      const roleIcon = state.ir.roles[activePrompt.roleId]?.icon ?? '🎭';
      if (activePrompt.isDeadBluff) {
        return `${roleIcon} ${activePrompt.roleId} (tot 💀)`;
      }
      if (activePrompt.isRevealOnly) {
        return `👁️ ${activePrompt.roleId}`;
      }
      const prefix = activePrompt.promptId.startsWith('on_drug:') ? '💊' : roleIcon;
      const max = activePrompt.prompt.select.max;
      return `${prefix} ${activePrompt.roleId}${max > 1 ? ` (${state.selectedTargetIds.length}/${max})` : ''}`;
    }
    if (currentPhase.stage === 'Vote') {
      const q = Math.max(1, activeEval.voteQuota);
      const u = activeEval.lynchesUsedToday;
      return `⚖️ Abstimmung${q > 1 ? ` ${Math.min(q, u + 1)}/${q}` : ''}`;
    }
    return null;
  })();

  const aliveCount = players.filter((p) => p.alive).length;
  const centerSub = isPickingReassignHolder
    ? `🔄 ${pendingReassign!.prevRoles.join('+')} → neuen Platz wählen`
    : spotlight
      ? `Fokus: ${getPlayerDisplayName(players, state.inspectedPlayerId!)}`
    : isTimeTravel
      ? '⏪ Vorschau'
      : gameOutcome
        ? `${gameOutcome.kind === 'win' ? '🏆 ' : ''}${gameOutcome.icon} ${gameOutcome.label}`
        : state.inspectMode
          ? '🔍 Prüf-Modus'
          : hasFreeMoveEmit
            ? state.selectedTargetIds.length === 1
              ? `🎯 Zielhaus für ${getPlayerDisplayName(players, state.selectedTargetIds[0]!)}`
              : '✋ Person → Zielhaus'
            : hasMoveEmit || hasPullEmit
              ? hasMoveEmit
                ? '✋ Auf Ziel ziehen'
                : '✋ Mitnehmen / Ziehen'
              : activeHudLabel
              ? activeHudLabel
              : currentPhase.stage === 'Dawn' || currentPhase.stage === 'Nightfall'
                ? freshDeathByPlayer.size > 0
                  ? `💀 ${freshDeathByPlayer.size} gestorben`
                  : '✓ Niemand gestorben'
                : `${aliveCount}/${count} lebend`;

  const miniR = count <= 10 ? 12.5 : 10.5;
  const packBadgeR = 13.5;

  const guestBubblePos = new Map<string, Point>();
  const guestBubblesList: {
    readonly hostId: string;
    readonly guestId: string;
    readonly x: number;
    readonly y: number;
    readonly label: string;
    readonly title: string;
    readonly isDimmed: boolean;
  }[] = [];

  if (!isSetupView) {
    const idxById = new Map<string, number>();
    players.forEach((pl, i) => idxById.set(pl.playerId, i));
    const byId = new Map<string, PlayerRuntimeState>(players.map((pl) => [pl.playerId, pl]));

    for (const host of players) {
      if (host.guestsInOwnHouse.length === 0) continue;
      const hostPt = posById.get(host.playerId);
      if (!hostPt) continue;
      const guests = host.guestsInOwnHouse;
      guests.forEach((guestId, gIdx) => {
        const guest = byId.get(guestId);
        const guestPt = posById.get(guestId) ?? { x: 270, y: 270 };
        const baseAngle = Math.atan2(guestPt.y - hostPt.y, guestPt.x - hostPt.x);
        const spread = guests.length > 1 ? (gIdx - (guests.length - 1) / 2) * 0.56 : 0;
        const angle = baseAngle + spread;
        const bx = Math.round(Math.max(18, Math.min(522, hostPt.x + Math.cos(angle) * (nodeR + 1))));
        const by = Math.round(Math.max(18, Math.min(522, hostPt.y + Math.sin(angle) * (nodeR + 1))));
        guestBubblePos.set(`${guestId}@${host.playerId}`, { x: bx, y: by });

        const gRoleIcon = guest?.roles[0] ? state.ir.roles[guest.roles[0]]?.icon : undefined;
        const gNum = (idxById.get(guestId) ?? 0) + 1;
        const label = gRoleIcon ?? `#${gNum}`;
        const guestName = getPlayerDisplayName(players, guestId);
        const isRelSpotlight = spotlight
          ? spotlight.playerIds.has(host.playerId) || spotlight.playerIds.has(guestId)
          : true;

        guestBubblesList.push({
          hostId: host.playerId,
          guestId,
          x: bx,
          y: by,
          label,
          title: `${guestName} im Haus von ${getPlayerDisplayName(players, host.playerId)}`,
          isDimmed: Boolean(spotlight && !isRelSpotlight),
        });
      });
    }
  }

  const packAttackByTarget = new Map<
    string,
    { readonly edge: NightEdge; readonly isCausal: boolean }[]
  >();
  if (!isSetupView) {
    for (const edge of edges) {
      if (edge.isGroupScope && edge.category === 'attack') {
        const isCausal = spotlight ? spotlight.edgeIds.has(edge.id) : true;
        for (const tId of edge.toTargetIds) {
          const list = packAttackByTarget.get(tId) ?? [];
          list.push({ edge, isCausal });
          packAttackByTarget.set(tId, list);
        }
      }
    }
  }

  const defenseContactDefs: string[] = [];
  const defenseContactItems: string[] = [];
  const seatsWithDefenseContact = new Set<string>();
  let defenseUidSeq = 0;

  const pushDefenseContactVisual = (
    targetId: string,
    targetPt: Point,
    ang: number,
    blockedBy: NonNullable<NightEdge['blockedBy']>,
    opacity: string,
  ): void => {
    seatsWithDefenseContact.add(targetId);
    defenseUidSeq += 1;
    const uid = defenseUidSeq;
    const px = targetPt.x + Math.cos(ang) * nodeR;
    const py = targetPt.y + Math.sin(ang) * nodeR;
    const glowR = (nodeR * 0.78).toFixed(1);
    const arcGradR = (nodeR * 0.85).toFixed(1);

    defenseContactDefs.push(`
      <clipPath id="def-clip-${uid}">
        <circle cx="${targetPt.x}" cy="${targetPt.y}" r="${nodeR}" />
      </clipPath>
      <radialGradient id="def-grad-${uid}" gradientUnits="userSpaceOnUse" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${glowR}">
        <stop offset="0%" stop-color="#6ee7b7" stop-opacity="0.45" />
        <stop offset="48%" stop-color="#34d399" stop-opacity="0.16" />
        <stop offset="100%" stop-color="#34d399" stop-opacity="0" />
      </radialGradient>
      <radialGradient id="def-arc-grad-${uid}" gradientUnits="userSpaceOnUse" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${arcGradR}">
        <stop offset="0%" stop-color="#a7f3d0" stop-opacity="0.92" />
        <stop offset="55%" stop-color="#34d399" stop-opacity="0.42" />
        <stop offset="100%" stop-color="#34d399" stop-opacity="0" />
      </radialGradient>`);

    const span = 0.68;
    const ax1 = targetPt.x + Math.cos(ang - span) * nodeR;
    const ay1 = targetPt.y + Math.sin(ang - span) * nodeR;
    const ax2 = targetPt.x + Math.cos(ang + span) * nodeR;
    const ay2 = targetPt.y + Math.sin(ang + span) * nodeR;

    const innerDist = Math.max(8, nodeR - 9.5);
    const ix = targetPt.x + Math.cos(ang) * innerDist;
    const iy = targetPt.y + Math.sin(ang) * innerDist;

    defenseContactItems.push(`
      <g class="defense-contact-entry" opacity="${opacity}">
        <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${glowR}" fill="url(#def-grad-${uid})" clip-path="url(#def-clip-${uid})" />
        <path d="M ${ax1.toFixed(1)} ${ay1.toFixed(1)} A ${nodeR} ${nodeR} 0 0 1 ${ax2.toFixed(1)} ${ay2.toFixed(1)}" fill="none" stroke="url(#def-arc-grad-${uid})" stroke-width="2.6" stroke-linecap="round" />
        <g class="defense-contact-badge" data-blocked-by="${escapeXml(blockedBy.defenseType)}" transform="translate(${ix.toFixed(1)}, ${iy.toFixed(1)})">
          <title>Abgewehrt durch ${escapeXml(blockedBy.label)} (${escapeXml(blockedBy.defenseType)})</title>
          <circle r="8.5" fill="#064e3b" fill-opacity="0.94" stroke="#6ee7b7" stroke-width="1.15" />
          <text x="0" y="3.2" text-anchor="middle" font-size="9.5">${escapeXml(blockedBy.icon)}</text>
        </g>
      </g>`);
  };

  const edgesMarkup = edges
    .map((edge, idx) => {
      if (!isSetupView && edge.isGroupScope && edge.category === 'attack') {
        return '';
      }
      const isBlockedAttack = !isSetupView && edge.category === 'attack' && Boolean(edge.blockedBy);
      const color = EDGE_COLOR[edge.category];
      const dash =
        edge.category === 'visit'
          ? 'stroke-dasharray="6 4"'
          : edge.category === 'inspect'
            ? 'stroke-dasharray="3 4"'
            : isBlockedAttack
              ? 'stroke-dasharray="4 3"'
              : '';

      const isCausal = spotlight ? spotlight.edgeIds.has(edge.id) : true;
      const edgeOpacity = spotlight
        ? (isCausal ? '1' : '0.07')
        : isBlockedAttack
          ? '0.62'
          : '0.9';
      const strokeWidth = spotlight && isCausal ? '3.2' : isBlockedAttack ? '1.9' : '2.2';

      if (!isSetupView && edge.category === 'visit') {
        const subjectId = edge.subjectPlayerId ?? edge.fromPlayerId;
        return edge.toTargetIds
          .map((targetId, tIdx) => {
            const originId = edge.pullAnchorHouseId ? targetId : subjectId;
            const hostId = edge.pullAnchorHouseId ?? targetId;
            const fromPt = posById.get(originId);
            const bubblePt = guestBubblePos.get(`${originId}@${hostId}`);
            const toPt = bubblePt ?? posById.get(hostId);
            if (!fromPt || !toPt) return '';
            const offset = (idx % 2 === 0 ? 1 : -1) * (16 + tIdx * 12);
            const d = curvedEdgePath(fromPt, toPt, offset, nodeR + 2, bubblePt ? miniR + 3 : nodeR + 5);
            return `<path data-edge-id="${escapeXml(edge.id)}" data-causal="${isCausal ? 'true' : 'false'}" d="${d}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" ${dash} opacity="${edgeOpacity}" marker-end="url(#arrow-${edge.category})" />`;
          })
          .join('');
      }

      const fromPt = posById.get(edge.fromPlayerId);
      if (!fromPt) return '';

      return edge.toTargetIds
        .map((targetId, tIdx) => {
          const toPt = posById.get(targetId);
          if (!toPt) return '';
          const offset = (idx % 2 === 0 ? 1 : -1) * (18 + tIdx * 14);
          const padEnd = isBlockedAttack ? nodeR + 5 : nodeR + 2;
          const d = curvedEdgePath(fromPt, toPt, offset, nodeR + 2, padEnd);
          if (isBlockedAttack && edge.blockedBy) {
            const dx = toPt.x - fromPt.x;
            const dy = toPt.y - fromPt.y;
            const len = Math.hypot(dx, dy) || 1;
            const ctrlX = (fromPt.x + toPt.x) / 2 + (-dy / len) * offset;
            const ctrlY = (fromPt.y + toPt.y) / 2 + (dx / len) * offset;
            const ang = Math.atan2(ctrlY - toPt.y, ctrlX - toPt.x);
            pushDefenseContactVisual(
              targetId,
              toPt,
              ang,
              edge.blockedBy,
              spotlight ? (isCausal ? '1' : '0.15') : '1',
            );
          }
          return `<path data-edge-id="${escapeXml(edge.id)}" data-causal="${isCausal ? 'true' : 'false'}" ${isBlockedAttack ? `data-attack-blocked="true" data-blocked-by="${escapeXml(edge.blockedBy!.defenseType)}"` : ''} d="${d}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" ${dash} opacity="${edgeOpacity}" marker-end="url(#arrow-${edge.category})" />`;
        })
        .join('');
    })
    .join('');

  const guestBubblesMarkup = `<g class="guest-bubbles-layer" style="pointer-events: none;">
    ${guestBubblesList
      .map(
        (gb) => `
      <g class="guest-mini-bubble"
         data-guest-id="${escapeXml(gb.guestId)}"
         data-host-id="${escapeXml(gb.hostId)}"
         transform="translate(${gb.x}, ${gb.y})"
         opacity="${gb.isDimmed ? '0.25' : '1'}">
        <title>${escapeXml(gb.title)}</title>
        <circle r="${miniR}" fill="#422006" stroke="#facc15" stroke-width="1.6" />
        <text x="0" y="4" text-anchor="middle" fill="#fef08a" font-size="11" font-weight="700">${escapeXml(gb.label)}</text>
      </g>`,
      )
      .join('')}
  </g>`;

  const packAttackMarkup = `<g class="pack-attack-layer" style="pointer-events: none;">
    ${Array.from(packAttackByTarget.entries())
      .map(([targetId, list]) => {
        const targetPt = posById.get(targetId);
        if (!targetPt) return '';
        const dx = targetPt.x - 270;
        const dy = targetPt.y - 270;
        const outAngle = Math.hypot(dx, dy) < 8 ? -Math.PI / 2 : Math.atan2(dy, dx);
        return list
          .map((item, idx) => {
            const spread = list.length > 1 ? (idx - (list.length - 1) / 2) * 0.54 : 0;
            const ang = outAngle + spread;
            const isBlocked = Boolean(item.edge.blockedBy);
            const radialDist = isBlocked ? nodeR + packBadgeR + 1 : nodeR + 2;
            const bx = Math.round(
              Math.max(18, Math.min(522, targetPt.x + Math.cos(ang) * radialDist)),
            );
            const by = Math.round(
              Math.max(18, Math.min(522, targetPt.y + Math.sin(ang) * radialDist)),
            );
            const icon = item.edge.groupIcon ?? '⚔️';
            const badgeColor = item.edge.groupColor ?? '#ef4444';
            const op = spotlight ? (item.isCausal ? '1' : '0.15') : isBlocked ? '0.88' : '1';
            if (isBlocked && item.edge.blockedBy) {
              pushDefenseContactVisual(
                targetId,
                targetPt,
                ang,
                item.edge.blockedBy,
                spotlight ? (item.isCausal ? '1' : '0.15') : '1',
              );
            }
            const titleText =
              isBlocked && item.edge.blockedBy
                ? `${item.edge.label} — abgewehrt durch ${item.edge.blockedBy.label}`
                : item.edge.label;
            return `
              <g class="pack-attack-badge ${isBlocked ? 'is-blocked' : ''}"
                 data-edge-id="${escapeXml(item.edge.id)}"
                 data-pack-attack="true"
                 data-attack-blocked="${isBlocked ? 'true' : 'false'}"
                 ${isBlocked && item.edge.blockedBy ? `data-blocked-by="${escapeXml(item.edge.blockedBy.defenseType)}"` : ''}
                 data-causal="${item.isCausal ? 'true' : 'false'}"
                 transform="translate(${bx}, ${by})"
                 opacity="${op}">
                <title>${escapeXml(titleText)}</title>
                <circle r="${packBadgeR}" fill="#0f172a" stroke="${escapeXml(badgeColor)}" stroke-width="${isBlocked ? '1.5' : '2'}" ${isBlocked ? 'stroke-opacity="0.72"' : ''} />
                <circle r="${packBadgeR - 1}" fill="${escapeXml(badgeColor)}" fill-opacity="${isBlocked ? '0.18' : '0.32'}" />
                <text x="0" y="4.5" text-anchor="middle" fill="#f8fafc" font-size="12" font-weight="700">${escapeXml(icon)}</text>
              </g>`;
          })
          .join('');
      })
      .join('')}
  </g>`;

  const defenseContactMarkup =
    defenseContactItems.length > 0
      ? `<g class="defense-contact-layer" style="pointer-events: none;">${defenseContactItems.join('')}</g>`
      : '';

  const sofaMarkup = `<g class="sofa-layer">
    ${state.roomLayout.groups
      .filter((g) => g.seatIds.length >= 2)
      .map((g) => {
        const isSel = isSeatEdit && state.selectedGroupId === g.id;
        const { width: boxW, height: boxH } = getGroupBoxDimensions(g.seatIds.length, nodeR);
        const stroke = isSel ? '#38bdf8' : '#64748b';
        const strokeWidth = isSel ? 2.5 : 1.5;
        const rPos = rotatePointAroundCenter(g.x, g.y, effectiveRotation);
        const displayRot = ((Math.round(g.rotation + effectiveRotation) % 360) + 360) % 360;
        return `
          <g class="sofa-group ${isSel ? 'is-selected' : ''}"
             data-group-id="${escapeXml(g.id)}"
             data-orig-x="${g.x}"
             data-orig-y="${g.y}"
             data-rot="${g.rotation}"
             transform="translate(${rPos.x}, ${rPos.y}) rotate(${displayRot})"
             style="${isSeatEdit ? 'cursor: grab; touch-action: none;' : 'pointer-events: none; opacity: 0.85;'}">
            <rect x="${-boxW / 2}" y="${-boxH / 2 - 4}" width="${boxW}" height="${boxH + 4}" rx="18" fill="rgba(30, 41, 59, 0.72)" stroke="${stroke}" stroke-width="${strokeWidth}" />
            <rect x="${-boxW / 2 + 8}" y="${-boxH / 2 - 2}" width="${boxW - 16}" height="8" rx="4" fill="#334155" />
            <text x="${-boxW / 2 + 12}" y="${boxH / 2 - 4}" fill="#94a3b8" font-size="8.5" font-weight="700">${g.seatIds.length}er-Sofa</text>
            ${
              isSeatEdit
                ? `<line x1="0" y1="${-boxH / 2 - 4}" x2="0" y2="${-boxH / 2 - 14}" stroke="${stroke}" stroke-width="1.8" />
                   <g class="sofa-rotate-handle" data-rotate-handle="${escapeXml(g.id)}" transform="translate(0, ${-boxH / 2 - 20})" style="cursor: grab; touch-action: none;">
                     <circle r="18" fill="transparent" />
                     <circle class="handle-knob" r="10.5" fill="#0f172a" stroke="${isSel ? '#38bdf8' : '#94a3b8'}" stroke-width="1.6" />
                     <text x="0" y="3.5" text-anchor="middle" fill="#e0f2fe" font-size="10.5" font-weight="700">↻</text>
                   </g>`
                : ''
            }
          </g>
        `;
      })
      .join('')}
  </g>`;

  const nodesMarkup = players
    .map((p: PlayerRuntimeState, idx: number) => {
      const pt = posById.get(p.playerId)!;
      const isSetupSelected = isSeatEdit && state.selectedSetupPlayerId === p.playerId;
      const isSwapSelected =
        swapFirstId === p.playerId ||
        (isPickingReassignHolder && pendingReassign!.seatId === p.playerId);
      const isTargetSelected = selectedSet.has(p.playerId);
      const isTargetAllowed = hasFilterPrompt ? allowedSet.has(p.playerId) : true;
      const isActiveActor = activeActorSet.has(p.playerId);
      const isDelegated = delegatedSubjectId === p.playerId;
      const isAnchor = anchorHouseId === p.playerId;
      const isInspected = !isSeatEdit && state.inspectedPlayerId === p.playerId;
      const isSpotlightRelevant = spotlight ? spotlight.playerIds.has(p.playerId) : true;
      const isEmptyGeometrySeat = rolelessDisabled && p.alive && p.roles.length === 0;
      const isDimmed =
        (spotlight && !isSpotlightRelevant) ||
        (!spotlight &&
          hasFilterPrompt &&
          !isTargetAllowed &&
          !isTargetSelected &&
          !isActiveActor &&
          !isDelegated &&
          !isAnchor &&
          !isEmptyGeometrySeat);
      const isHouseEmpty = !isSetupView && p.alive && p.inHouseId !== p.playerId;

      const trimmedName = p.name.trim();
      const hasName = trimmedName.length > 0;
      const showRolesOnSeat = !isSeatEdit || currentPhase.day > 0;
      const roleIcons = showRolesOnSeat
        ? p.roles.map((rId) => state.ir.roles[rId]?.icon ?? '🎭').join('')
        : '';
      const roleText =
        showRolesOnSeat && p.roles.length > 0 ? p.roles.join('+') : isSetupView ? '' : '–';

      const hasDefenseContact = seatsWithDefenseContact.has(p.playerId);
      const isNightOrDawn = currentPhase.stage === 'Night' || currentPhase.stage === 'Dawn';

      const statusBadges: string[] = [];
      if (p.druggedDay === currentPhase.day) statusBadges.push('💊');
      if (p.buffs.includes('GuardExtraLeben') || p.buffs.includes('GuardExtraLife')) statusBadges.push('✨');
      if (p.pimpId) statusBadges.push('⛓️');
      if (p.bittenPending) statusBadges.push('🩸');
      if (p.protectedBy && isNightOrDawn && !hasDefenseContact) statusBadges.push('🛡️');
      if (p.loversWith.length > 0) statusBadges.push('💘');

      const isDead = !p.alive;
      const isAuraReveal = auraReveal?.targetId === p.playerId;
      const freshDeaths = freshDeathByPlayer.get(p.playerId);
      const isFreshDeath = Boolean(freshDeaths && freshDeaths.length > 0 && isDead);
      const freshSaves = freshSavedByPlayer.get(p.playerId);
      const isFreshSaved = Boolean(freshSaves && freshSaves.length > 0 && !isDead);
      const freshMisses = freshMissByHouse.get(p.playerId);
      const isFreshMiss = Boolean(freshMisses && freshMisses.length > 0 && !isDead);

      if (isFreshSaved && !hasDefenseContact && !statusBadges.includes('🛡️')) {
        statusBadges.push('🛡️');
      }

      const ringStroke = isAuraReveal
        ? auraReveal!.ringColor
        : isSwapSelected
          ? '#f59e0b'
          : isInspected
            ? '#38bdf8'
            : isTargetSelected
              ? '#f8fafc'
              : isActiveActor || isDelegated
                ? '#f8fafc'
                : isAnchor
                  ? '#facc15'
                  : isSetupSelected
                    ? '#38bdf8'
                    : isFreshDeath
                      ? '#ff4d4f'
                      : isFreshSaved
                        ? '#4ade80'
                        : isTargetAllowed && hasFilterPrompt
                          ? '#34d399'
                          : isFreshMiss
                            ? '#f59e0b'
                            : isDead
                              ? '#1e293b'
                              : isEmptyGeometrySeat
                                ? '#334155'
                                : '#475569';
      const ringWidth =
        isAuraReveal || isFreshDeath || isSwapSelected
          ? 3.8
          : isInspected ||
              isTargetSelected ||
              isSetupSelected ||
              isActiveActor ||
              isDelegated ||
              isAnchor
            ? 3.2
            : isFreshSaved
              ? 2.8
              : isFreshMiss
                ? 2.2
                : 1.6;
      const outlineDash = isDelegated
        ? 'stroke-dasharray="5 3"'
        : isHouseEmpty
          ? 'stroke-dasharray="4 3"'
          : isEmptyGeometrySeat
            ? 'stroke-dasharray="3 4"'
            : '';

      const glowHalo = isAuraReveal
        ? `<circle r="${nodeR + 7}" fill="none" stroke="${auraReveal!.ringColor}" stroke-width="2.6" class="glow-pulse" />`
        : isSwapSelected
          ? `<circle r="${nodeR + 7}" fill="rgba(245, 158, 11, 0.16)" stroke="#f59e0b" stroke-width="2.6" stroke-dasharray="5 3" class="glow-pulse" />`
          : isActiveActor || isInspected
            ? `<circle r="${nodeR + 6}" fill="none" stroke="${isInspected ? '#38bdf8' : '#f8fafc'}" stroke-width="2" class="glow-pulse" />`
            : isDelegated
              ? `<circle r="${nodeR + 6}" fill="none" stroke="#f8fafc" stroke-width="2" stroke-dasharray="4 3" class="glow-pulse" />`
              : isAnchor
                ? `<circle r="${nodeR + 6}" fill="none" stroke="#facc15" stroke-width="2" stroke-dasharray="4 3" class="glow-pulse" />`
                : isTargetSelected
                  ? `<circle r="${nodeR + 5}" fill="none" stroke="#f8fafc" stroke-width="1.8" />`
                  : isFreshDeath
                    ? `<circle r="${nodeR + 7}" fill="rgba(239, 68, 68, 0.28)" stroke="#ff4d4f" stroke-width="2.8" class="glow-pulse" />`
                    : isFreshSaved
                      ? `<circle r="${nodeR + 6}" fill="rgba(34, 197, 94, 0.2)" stroke="#4ade80" stroke-width="2.2" stroke-dasharray="4 3" />`
                      : '';

      const hasLargeRoleIcon = Boolean(!isAuraReveal && showRolesOnSeat && roleIcons);
      const roleIconSize = Math.round(
        nodeR * (p.roles.length > 2 ? 0.56 : p.roles.length > 1 ? 0.72 : 0.94),
      );
      const seatWatermark = isAuraReveal
        ? `<text class="seat-bg-icon is-aura-icon" x="0" y="${Math.round(nodeR * 0.44)}" text-anchor="middle" font-size="${Math.round(nodeR * 1.44)}" opacity="0.32" style="pointer-events: none;">${escapeXml(auraReveal!.icon)}</text>`
        : isHouseEmpty && !hasLargeRoleIcon
          ? `<text class="seat-bg-icon is-empty-house" x="0" y="${Math.round(nodeR * 0.4)}" text-anchor="middle" font-size="${Math.round(nodeR * 1.4)}" opacity="0.26" style="pointer-events: none;">🏚️</text>`
          : isHouseEmpty
            ? `<text class="seat-bg-icon is-empty-house" x="0" y="${Math.round(nodeR * 0.36)}" text-anchor="middle" font-size="${Math.round(nodeR * 1.24)}" opacity="0.18" style="pointer-events: none;">🏚️</text>`
            : '';

      const nameSize = count <= 8 ? 11.5 : 10;
      const roleSize = count <= 8 ? 8.2 : 7.4;
      const outerFill = isAuraReveal
        ? auraReveal!.outerFill
        : isFreshDeath
          ? '#7f1d1d'
          : isFreshSaved
            ? '#065f46'
            : isDead
              ? '#04060a'
              : '#0f172a';
      const innerFill = isAuraReveal
        ? auraReveal!.innerFill
        : isFreshDeath
          ? '#b91c1c'
          : isFreshSaved
            ? '#15803d'
            : isDead
              ? '#080b12'
              : isHouseEmpty || isEmptyGeometrySeat
                ? '#0b1222'
                : '#1e293b';
      const innerOpacity = isAuraReveal
        ? '0.96'
        : isFreshDeath
          ? '0.95'
          : isFreshSaved
            ? '0.92'
            : isDead
              ? '0.94'
              : isHouseEmpty
                ? '0.78'
                : '0.94';
      const topFill = isAuraReveal
        ? '#f8fafc'
        : isFreshDeath
          ? '#fee2e2'
          : isDead
            ? '#64748b'
            : '#cbd5e1';
      const mainFill =
        isAuraReveal || isFreshDeath
          ? '#ffffff'
          : isDead
            ? '#64748b'
            : isHouseEmpty
              ? '#94a3b8'
              : '#f8fafc';
      const bottomText = isAuraReveal
        ? '✓ Tippen'
        : isFreshDeath
          ? `💀 ${freshDeaths!.join(', ')}`
          : hasLargeRoleIcon
            ? ''
            : roleText;
      const bottomFill = isAuraReveal
        ? '#e2e8f0'
        : isFreshDeath
          ? '#fef2f2'
          : isDead
            ? '#475569'
            : '#94a3b8';
      const seatTooltipParts: string[] = [];
      if (isAuraReveal) {
        seatTooltipParts.push(`Prüfung: ${auraReveal!.label}`);
      }
      if (isFreshDeath && freshDeaths) {
        seatTooltipParts.push(`Gestorben: ${freshDeaths.join(', ')}`);
      }
      if (isFreshSaved && freshSaves) {
        seatTooltipParts.push(`Gerettet: ${freshSaves.join(', ')}`);
      }
      if (isFreshMiss && freshMisses) {
        seatTooltipParts.push(`Leeres Haus: ${freshMisses.join(', ')}`);
      }

      const auraMainLabel = isAuraReveal
        ? `${auraReveal!.icon} ${auraReveal!.label}`.slice(0, 13)
        : '';

      return `
        <g class="seat-node ${isDead ? 'is-dead' : ''} ${isEmptyGeometrySeat ? 'is-empty-seat' : ''} ${isFreshDeath ? 'is-fresh-death' : ''} ${isFreshSaved ? 'is-fresh-saved' : ''} ${isFreshMiss ? 'is-fresh-miss' : ''} ${isAuraReveal ? 'is-aura-reveal' : ''} ${isHouseEmpty ? 'is-empty-house' : ''} ${isDimmed ? 'is-dimmed' : ''}"
           data-player-id="${escapeXml(p.playerId)}"
           ${isEmptyGeometrySeat ? 'data-empty-seat="true"' : ''}
           ${isFreshDeath ? 'data-fresh-death="true"' : ''}
           ${isFreshSaved ? 'data-fresh-saved="true"' : ''}
           ${isFreshMiss ? 'data-fresh-miss="true"' : ''}
           ${isAuraReveal ? `data-aura-reveal="true" data-aura-label="${escapeXml(auraReveal!.label)}"` : ''}
           data-orig-x="${pt.x}"
           data-orig-y="${pt.y}"
           transform="translate(${pt.x}, ${pt.y})"
           style="${isSeatEdit ? 'cursor: grab; touch-action: none;' : 'cursor: pointer;'}">
          ${seatTooltipParts.length > 0 ? `<title>${escapeXml(seatTooltipParts.join(' · '))}</title>` : ''}
          ${glowHalo}
          <circle r="${nodeR}" fill="${outerFill}" fill-opacity="0.96" stroke="${ringStroke}" stroke-width="${ringWidth}" ${outlineDash} />
          <circle r="${innerR}" fill="${innerFill}" opacity="${innerOpacity}" />
          ${seatWatermark}
          ${
            isAuraReveal
              ? `<text x="0" y="${-nodeR * 0.34}" text-anchor="middle" fill="${topFill}" font-size="9.5" font-weight="600">#${idx + 1}${hasName ? ` ${escapeXml(trimmedName.slice(0, 8))}` : ''}</text>
                 <text x="0" y="3" text-anchor="middle" fill="${mainFill}" font-size="${nameSize - 0.5}" font-weight="700">${escapeXml(auraMainLabel)}</text>`
              : hasLargeRoleIcon
                ? `<text x="0" y="${Math.round(-nodeR * 0.44)}" text-anchor="middle" fill="${topFill}" font-size="${count <= 10 ? 9.5 : 8.5}" font-weight="700" ${isDead && !isFreshDeath ? 'text-decoration="line-through"' : ''}>#${idx + 1}${hasName ? ` ${escapeXml(trimmedName.slice(0, 7))}` : ''}</text>
                   <text class="seat-role-icon" x="0" y="${Math.round(nodeR * (isFreshDeath ? 0.16 : 0.24))}" text-anchor="middle" font-size="${roleIconSize}" opacity="${isDead && !isFreshDeath ? '0.46' : '1'}" style="pointer-events: none;">${escapeXml(roleIcons)}</text>`
                : hasName
                  ? `<text x="0" y="${-nodeR * 0.34}" text-anchor="middle" fill="${topFill}" font-size="9.5" font-weight="600">#${idx + 1}</text>
                     <text x="0" y="3" text-anchor="middle" fill="${mainFill}" font-size="${nameSize}" font-weight="700" ${isDead && !isFreshDeath ? 'text-decoration="line-through"' : ''}>${escapeXml(trimmedName.slice(0, 10))}</text>`
                  : `<text x="0" y="4" text-anchor="middle" fill="${mainFill}" font-size="${nameSize + 1.5}" font-weight="700" ${isDead && !isFreshDeath ? 'text-decoration="line-through"' : ''}>#${idx + 1}</text>`
          }
          ${bottomText ? `<text x="0" y="${nodeR * 0.48}" text-anchor="middle" fill="${bottomFill}" font-size="${roleSize}" font-weight="${isAuraReveal || isFreshDeath ? '600' : '500'}">${escapeXml(bottomText.slice(0, 13))}</text>` : ''}
          ${
            statusBadges.length > 0
              ? `<text x="${nodeR * 0.72}" y="${-nodeR * 0.65}" text-anchor="middle" font-size="11">${statusBadges.join('')}</text>`
              : ''
          }
        </g>
      `;
    })
    .join('');

  const markerDefs = Object.entries(EDGE_COLOR)
    .map(
      ([cat, color]) => `
      <marker id="arrow-${cat}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
        <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="${color}" />
      </marker>`,
    )
    .join('');

  const showCircleGuide = !state.roomLayout.customPositioned;
  const showInspectToggle =
    !isSeatEdit &&
    ((isTimeTravel && allowedTargets.length > 0) ||
      (!isTimeTravel && !gameOutcome && (Boolean(activePrompt) || currentPhase.stage === 'Vote')));
  const inspectToggleMarkup = showInspectToggle
    ? `<g class="room-mode-toggle" data-toggle-inspect-mode="true" transform="translate(426, 20)" style="cursor: pointer;">
         <rect x="0" y="0" width="94" height="26" rx="8" fill="${state.inspectMode ? '#0c4a6e' : '#0f172a'}" fill-opacity="0.94" stroke="${state.inspectMode ? '#38bdf8' : '#475569'}" stroke-width="1.2" />
         <text x="47" y="16.5" text-anchor="middle" fill="${state.inspectMode ? '#e0f2fe' : '#cbd5e1'}" font-size="10.5" font-weight="700">${state.inspectMode ? '🔍 Prüfen' : '🎯 Wählen'}</text>
       </g>`
    : '';
  const hudWidth = Math.min(
    showInspectToggle ? 340 : 480,
    Math.max(152, Math.round(centerSub.length * 6.8 + 24)),
  );
  const hudPillMarkup = !isSeatEdit
    ? `<g class="room-hud" transform="translate(20, 20)" style="pointer-events: none;">
         <rect x="0" y="0" width="${hudWidth}" height="26" rx="8" fill="#0f172a" fill-opacity="0.92" stroke="${isTimeTravel ? '#38bdf8' : '#334155'}" stroke-width="1" />
         <text x="10" y="16.5" id="room-hud-sub" fill="${isTimeTravel ? '#7dd3fc' : '#e2e8f0'}" font-size="10.5" font-weight="600">${escapeXml(centerSub)}</text>
       </g>
       ${
         hudPrimaryRole && cb.onSetInfoRole
           ? `<g class="svg-role-info-btn" data-svg-role-info="${escapeXml(hudPrimaryRole)}" transform="translate(${20 + hudWidth + 6}, 20)" style="cursor: pointer;">
                <rect x="0" y="0" width="26" height="26" rx="8" fill="${state.infoRoleId === hudPrimaryRole ? '#0c4a6e' : '#0f172a'}" fill-opacity="0.94" stroke="${state.infoRoleId === hudPrimaryRole ? '#38bdf8' : '#475569'}" stroke-width="1.2" />
                <text x="13" y="16.5" text-anchor="middle" fill="${state.infoRoleId === hudPrimaryRole ? '#e0f2fe' : '#cbd5e1'}" font-size="11" font-weight="700">?</text>
              </g>`
           : ''
       }`
    : swapMode
      ? `<g class="room-hud" id="seat-drag-hud" transform="translate(20, 20)" style="pointer-events: none;">
           <rect x="0" y="0" width="210" height="26" rx="8" fill="#0f172a" fill-opacity="0.94" stroke="#f59e0b" stroke-width="1.2" />
           <text x="10" y="16.5" id="room-hud-sub" fill="#fef3c7" font-size="10.5" font-weight="600">${escapeXml(
             swapFirstId
               ? `⇄ ${getPlayerDisplayName(players, swapFirstId)} → 2. Platz wählen`
               : '⇄ 1. Platz zum Tauschen wählen',
           )}</text>
         </g>`
      : `<g class="room-hud" id="seat-drag-hud" transform="translate(20, 20)" style="pointer-events: none; display: none;">
           <rect x="0" y="0" width="168" height="26" rx="8" fill="#0f172a" fill-opacity="0.92" stroke="#38bdf8" stroke-width="1" />
           <text x="10" y="16.5" id="room-hud-sub" fill="#e0f2fe" font-size="10.5" font-weight="600"></text>
         </g>`;
  const backdropMarkup = `
    <rect x="10" y="10" width="520" height="520" rx="18" fill="rgba(15, 23, 42, 0.35)" stroke="${isTimeTravel ? '#38bdf8' : '#334155'}" stroke-width="${isTimeTravel ? '1.8' : '1.1'}" stroke-dasharray="5 5" />
    ${
      showCircleGuide
        ? `<circle cx="270" cy="270" r="200" fill="none" stroke="#334155" stroke-width="1.1" stroke-dasharray="4 6" opacity="0.65" />`
        : ''
    }
    ${hudPillMarkup}
    ${inspectToggleMarkup}`;

  const svgOverlayActionsMarkup = (() => {
    if (isSeatEdit || isTimeTravel || Boolean(gameOutcome) || state.inspectMode) return '';
    const btns: string[] = [];
    if (isPickingReassignHolder) {
      btns.push(`
        <g class="svg-action-btn is-skip" data-svg-cancel-reassign="true" transform="translate(394, 492)" style="cursor: pointer;">
          <rect x="0" y="0" width="126" height="28" rx="9" fill="#1e293b" fill-opacity="0.96" stroke="#f59e0b" stroke-width="1.4" />
          <text x="63" y="18" text-anchor="middle" fill="#fef3c7" font-size="11" font-weight="700">✕ Abbrechen</text>
        </g>`);
      return `<g class="svg-overlay-controls">${btns.join('')}</g>`;
    }
    if (activePrompt && (activePrompt.isDeadBluff || activePrompt.isRevealOnly)) {
      btns.push(`
        <g class="svg-action-btn is-primary" data-svg-commit="true" transform="translate(394, 492)" style="cursor: pointer;">
          <rect x="0" y="0" width="126" height="28" rx="9" fill="#0c4a6e" fill-opacity="0.96" stroke="#38bdf8" stroke-width="1.4" />
          <text x="63" y="18" text-anchor="middle" fill="#e0f2fe" font-size="11" font-weight="700">✓ Weiter</text>
        </g>`);
    } else if (activePrompt && !activePrompt.completed) {
      const min = activePrompt.prompt.select.min;
      const max = activePrompt.prompt.select.max;
      const selCount = state.selectedTargetIds.length;
      if (max > 1 && selCount >= min && selCount > 0 && selCount < max) {
        btns.push(`
          <g class="svg-action-btn is-confirm" data-svg-commit="true" transform="translate(260, 492)" style="cursor: pointer;">
            <rect x="0" y="0" width="126" height="28" rx="9" fill="#14532d" fill-opacity="0.96" stroke="#4ade80" stroke-width="1.4" />
            <text x="63" y="18" text-anchor="middle" fill="#dcfce7" font-size="11" font-weight="700">✓ Bestätigen (${selCount}/${max})</text>
          </g>`);
      }
      btns.push(`
        <g class="svg-action-btn is-skip" data-svg-skip="true" transform="translate(394, 492)" style="cursor: pointer;">
          <rect x="0" y="0" width="126" height="28" rx="9" fill="#1e293b" fill-opacity="0.96" stroke="#475569" stroke-width="1.3" />
          <text x="63" y="18" text-anchor="middle" fill="#f8fafc" font-size="11" font-weight="700">⏭ Überspringen</text>
        </g>`);
    } else if (!activePrompt && currentPhase.stage === 'Vote') {
      btns.push(`
        <g class="svg-action-btn is-skip" data-svg-skip-lynch="true" transform="translate(394, 492)" style="cursor: pointer;">
          <rect x="0" y="0" width="126" height="28" rx="9" fill="#1e293b" fill-opacity="0.96" stroke="#475569" stroke-width="1.3" />
          <text x="63" y="18" text-anchor="middle" fill="#f8fafc" font-size="11" font-weight="700">⏭ Niemand</text>
        </g>`);
    }
    return btns.length > 0 ? `<g class="svg-overlay-controls">${btns.join('')}</g>` : '';
  })();

  const fullscreenRevealHtml = (() => {
    if (!auraReveal) return '';

    const actorRoleDef = activePrompt ? state.ir.roles[activePrompt.roleId] : undefined;
    const actorTitle = actorRoleDef
      ? `${actorRoleDef.icon} Für ${actorRoleDef.name}`
      : '🔮 Prüfung';
    const cancelLabel = auraReveal.isHouseMode ? '✕ Anderes Haus' : '✕ Andere Person';
    const metaBadge =
      auraReveal.isHouseMode && auraReveal.revealCards && auraReveal.revealCards.length > 1
        ? `${auraReveal.targetLabel} · ${auraReveal.revealCards.length} Rollen`
        : auraReveal.targetLabel;

    let bodyHtml = '';
    if (auraReveal.emptyHouse) {
      bodyHtml = `
        <div class="fullscreen-reveal-icon">🏚️</div>
        <div class="fullscreen-reveal-role">Niemand zuhause</div>
        <p class="muted small">Keine Rolle im Haus anwesend.</p>
      `;
    } else if (
      auraReveal.isHouseMode &&
      auraReveal.revealCards &&
      auraReveal.revealCards.length > 1
    ) {
      bodyHtml = `
        <div class="fullscreen-reveal-list">
          ${auraReveal.revealCards
            .map(
              (c) => `
            <div class="fullscreen-reveal-item" style="--card-color:${escapeXml(c.color)}">
              <span class="fullscreen-reveal-item-icon">${escapeXml(c.icon)}</span>
              <span class="fullscreen-reveal-item-name">${escapeXml(c.name)}</span>
            </div>`,
            )
            .join('')}
        </div>
        <p class="muted small">Ohne Zuordnung — alle Rollen im Haus (andere Plätze verdeckt).</p>
      `;
    } else {
      const subText =
        auraReveal.signal === 'reveal'
          ? 'Alle anderen Spieler-Rollen sind verdeckt.'
          : auraReveal.isHouseMode
            ? 'Gesamt-Aura des Hauses (andere Plätze verdeckt).'
            : 'Tippen zum Schließen & Weiter.';
      bodyHtml = `
        <div class="fullscreen-reveal-icon">${escapeXml(auraReveal.icon)}</div>
        <div class="fullscreen-reveal-role">${escapeXml(auraReveal.label)}</div>
        <p class="muted small">${subText}</p>
      `;
    }

    return `
      <div class="fullscreen-reveal-overlay" id="fullscreen-reveal-overlay" role="dialog" aria-modal="true" aria-label="Prüf-Ergebnis">
        <div class="fullscreen-reveal-card" style="--reveal-color:${escapeXml(auraReveal.accentColor)}">
          <div class="fullscreen-reveal-meta">
            <span>${escapeXml(actorTitle)}</span>
            <span class="badge">${escapeXml(metaBadge)}</span>
          </div>
          ${bodyHtml}
          <div class="fullscreen-reveal-actions">
            <button type="button" class="btn btn-primary btn-lg" id="fullscreen-reveal-confirm">✓ Gesehen &amp; Weiter</button>
            <button type="button" class="btn btn-ghost btn-sm" id="fullscreen-reveal-cancel">${cancelLabel}</button>
          </div>
        </div>
      </div>`;
  })();

  const assignConflictHtml = (() => {
    if (!pendingReassign || pendingReassign.step !== 'confirm') return '';
    const seatName = getPlayerDisplayName(players, pendingReassign.seatId);
    const prevLabel = pendingReassign.prevRoles.join(' + ');
    const curLabel = pendingReassign.currentAssignRoles.join(' + ');
    const prevIcons = pendingReassign.prevRoles
      .map((r) => state.ir.roles[r]?.icon ?? '🎭')
      .join(' ');
    const prevColor = state.ir.roles[pendingReassign.prevRoles[0] ?? '']?.color ?? '#f59e0b';
    const canReassign = pendingReassign.allowedNewHolderIds.length > 0;
    return `
      <div class="fullscreen-reveal-overlay is-conflict-overlay" id="assign-conflict-overlay" role="dialog" aria-modal="true" aria-label="Rollen-Konflikt">
        <div class="fullscreen-reveal-card" style="--reveal-color:${escapeXml(prevColor)}">
          <div class="fullscreen-reveal-meta">
            <span>⚠️ Bereits vergeben</span>
            <span class="badge">${escapeXml(seatName)}</span>
          </div>
          <div class="fullscreen-reveal-icon">${escapeXml(prevIcons)}</div>
          <div class="fullscreen-reveal-role">${escapeXml(seatName)} ist bereits ${escapeXml(prevLabel)}</div>
          <p class="muted small">Soll ${escapeXml(seatName)} stattdessen ${escapeXml(curLabel)} werden? Folge-Aktionen werden automatisch mitverschoben.</p>
          <div class="fullscreen-reveal-actions">
            <button type="button" class="btn btn-primary btn-lg" id="assign-conflict-reassign" ${canReassign ? '' : 'disabled'}>🔄 ${escapeXml(prevLabel)} umsetzen &amp; ${escapeXml(seatName)} → ${escapeXml(curLabel)}</button>
            <button type="button" class="btn btn-secondary" id="assign-conflict-keep-both">➕ Beide Rollen auf ${escapeXml(seatName)}</button>
            <button type="button" class="btn btn-ghost btn-sm" id="assign-conflict-cancel">✕ Abbrechen</button>
          </div>
        </div>
      </div>`;
  })();

  const wakeOverlay = !auraReveal && !pendingReassign ? (displayOpts?.wakeOverlay ?? null) : null;
  const fullscreenWakeHtml = wakeOverlay
    ? `
      <div class="fullscreen-reveal-overlay is-wake-overlay" id="fullscreen-wake-overlay" role="dialog" aria-modal="true" aria-label="Rolle erwacht">
        <div class="fullscreen-reveal-card" style="--reveal-color:${escapeXml(wakeOverlay.accentColor)}">
          <div class="fullscreen-reveal-meta">
            <span>${escapeXml(wakeOverlay.phaseLabel)}</span>
            ${wakeOverlay.badgeText ? `<span class="badge">${escapeXml(wakeOverlay.badgeText)}</span>` : ''}
          </div>
          <div class="fullscreen-reveal-icon">${escapeXml(wakeOverlay.icons)}</div>
          <div class="fullscreen-reveal-role">${escapeXml(wakeOverlay.roleTitle)}</div>
          <p class="muted small">${escapeXml(wakeOverlay.promptLabel)}</p>
          <div class="fullscreen-reveal-actions">
            <button type="button" class="btn btn-primary btn-lg" id="fullscreen-wake-confirm">
              ${wakeOverlay.isDeadBluff ? '✓ Weiter (tot)' : '✓ Tippen zum Fortfahren'}
            </button>
            ${
              wakeOverlay.isDeadBluff
                ? '<button type="button" class="btn btn-ghost btn-sm" id="fullscreen-wake-peek">👁️ Karte ansehen</button>'
                : ''
            }
          </div>
        </div>
      </div>`
    : '';

  const showLegend = !isSeatEdit && (edgesMarkup.trim().length > 0 || packAttackByTarget.size > 0);
  container.innerHTML = `
    <div class="circle-wrap">
      <svg class="circle-svg" viewBox="0 0 540 540" role="img" aria-label="Werwolf DM Sitzplan">
        <defs>
          ${markerDefs}
          ${defenseContactDefs.join('')}
        </defs>
        ${backdropMarkup}
        ${sofaMarkup}
        ${nodesMarkup}
        ${defenseContactMarkup}
        ${edgesMarkup}
        ${guestBubblesMarkup}
        ${packAttackMarkup}
        ${svgOverlayActionsMarkup}
        <g id="drop-preview-layer" transform="rotate(${effectiveRotation} 270 270)" style="pointer-events: none;"></g>
      </svg>
      ${
        showLegend
          ? `<div class="circle-legend">
               <span><i class="dot" style="background:#facc15"></i>Besuch</span>
               <span><i class="dot" style="background:#ec4899"></i>Drogen</span>
               <span><i class="dot" style="background:#ef4444"></i>Angriff</span>
               <span><i class="dot" style="background:#22c55e"></i>Schutz</span>
               <span><i class="dot" style="background:#38bdf8"></i>Prüfung</span>
               <span><i class="dot" style="background:#a855f7"></i>Bindung</span>
             </div>`
          : ''
      }
    </div>
    ${fullscreenRevealHtml}
    ${assignConflictHtml}
    ${fullscreenWakeHtml}
  `;

  container.querySelector('#assign-conflict-reassign')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    cb.onConfirmAssignReassign?.();
  });
  container.querySelector('#assign-conflict-keep-both')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    cb.onConfirmAssignKeepBoth?.();
  });
  container.querySelector('#assign-conflict-cancel')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    cb.onCancelAssignConflict?.();
  });
  container.querySelector('#assign-conflict-overlay')?.addEventListener('click', (ev) => {
    if (ev.target === ev.currentTarget) {
      cb.onCancelAssignConflict?.();
    }
  });

  container.querySelector('#fullscreen-reveal-cancel')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    cb.onCancelInspectSelection?.();
  });
  container.querySelector('#fullscreen-reveal-overlay')?.addEventListener('click', () => {
    cb.onCommitPrompt?.();
  });
  container.querySelector('#fullscreen-wake-peek')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    displayOpts?.onDismissWakeOverlay?.();
  });
  container.querySelector('#fullscreen-wake-overlay')?.addEventListener('click', () => {
    if (wakeOverlay?.isDeadBluff) {
      cb.onCommitPrompt?.();
    } else {
      displayOpts?.onDismissWakeOverlay?.();
    }
  });

  const svg = container.querySelector('svg');
  if (!svg) return;

  const previewLayer = svg.querySelector<SVGGElement>('#drop-preview-layer');
  const seatDragHud = svg.querySelector<SVGGElement>('#seat-drag-hud');
  const hudSubEl = svg.querySelector<SVGTextElement>('#room-hud-sub');
  const defaultHudSub = hudSubEl?.textContent ?? '';
  const showSeatHud = (text: string): void => {
    if (seatDragHud) seatDragHud.style.display = '';
    if (hudSubEl) hudSubEl.textContent = text;
  };
  const hideSeatHud = (): void => {
    if (seatDragHud) seatDragHud.style.display = 'none';
    if (hudSubEl) hudSubEl.textContent = defaultHudSub;
  };

  if (isSeatEdit) {
    svg.addEventListener('click', (ev) => {
      if (ev.target === svg || (ev.target as Element)?.tagName === 'rect') {
        if (state.selectedGroupId) cb.onSelectSeatGroup(null);
      }
    });
  }

  svg.querySelector('[data-toggle-inspect-mode]')?.addEventListener('pointerdown', (ev) => {
    ev.stopPropagation();
  });
  svg.querySelector('[data-toggle-inspect-mode]')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    cb.onToggleInspectMode();
  });

  svg.querySelectorAll<HTMLElement>('[data-svg-skip], [data-svg-commit], [data-svg-skip-lynch], [data-svg-role-info], [data-svg-cancel-reassign]').forEach((el) => {
    el.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    el.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (el.dataset.svgCancelReassign === 'true') {
        cb.onCancelAssignConflict?.();
      } else if (el.dataset.svgSkip === 'true') {
        cb.onSkipPrompt?.();
      } else if (el.dataset.svgCommit === 'true') {
        cb.onCommitPrompt?.();
      } else if (el.dataset.svgSkipLynch === 'true') {
        cb.onSkipLynch?.();
      } else if (el.dataset.svgRoleInfo) {
        cb.onSetInfoRole?.(el.dataset.svgRoleInfo);
      }
    });
  });

  // Direct SVG rotate drag handle (Phase 1 Sitzplan)
  if (isSeatEdit) {
    svg.querySelectorAll<SVGGElement>('[data-rotate-handle]').forEach((handleEl) => {
      const groupId = handleEl.dataset.rotateHandle;
      if (!groupId) return;
      const groupObj = state.roomLayout.groups.find((g) => g.id === groupId);
      const groupEl = handleEl.closest<SVGGElement>('.sofa-group');
      if (!groupObj || !groupEl) return;

      handleEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();

        const origX = groupObj.x;
        const origY = groupObj.y;
        const origRot = groupObj.rotation;
        const n = groupObj.seatIds.length;
        const memberEls = groupObj.seatIds
          .map((sId, idx) => ({
            el: svg.querySelector<SVGGElement>(
              `.seat-node[data-player-id="${sId.replace(/["\\]/g, '\\$&')}"]`,
            ),
            idx,
            origPt: posById.get(sId),
          }))
          .filter((m): m is { el: SVGGElement; idx: number; origPt: Point } => Boolean(m.el && m.origPt));

        let curRot = origRot;

        const onMove = (moveEv: PointerEvent): void => {
          const curScreen = clientToSvg(svg, moveEv.clientX, moveEv.clientY);
          const curSvg = rotatePointAroundCenter(curScreen.x, curScreen.y, -effectiveRotation);
          const rawDeg = (Math.atan2(curSvg.y - origY, curSvg.x - origX) * 180) / Math.PI + 90;
          curRot = (Math.round((((rawDeg % 360) + 360) % 360) / 5) * 5) % 360;

          const displayGroupPos = rotatePointAroundCenter(origX, origY, effectiveRotation);
          const displayRot = ((Math.round(curRot + effectiveRotation) % 360) + 360) % 360;
          groupEl.setAttribute(
            'transform',
            `translate(${displayGroupPos.x}, ${displayGroupPos.y}) rotate(${displayRot})`,
          );
          const rad = (curRot * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          for (const m of memberEls) {
            const localX = (m.idx - (n - 1) / 2) * step;
            const wx = Math.round(origX + localX * cos);
            const wy = Math.round(origY + localX * sin);
            const dPt = rotatePointAroundCenter(wx, wy, effectiveRotation);
            m.el.setAttribute('transform', `translate(${dPt.x}, ${dPt.y})`);
          }
          showSeatHud(`↻ ${curRot}°`);
        };

        const cleanup = (): void => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          hideSeatHud();
        };

        const onUp = (): void => {
          cleanup();
          cb.onSetSeatGroupRotation(groupId, curRot);
        };

        const onCancel = (): void => {
          cleanup();
          const displayGroupPos = rotatePointAroundCenter(origX, origY, effectiveRotation);
          const displayRot = ((Math.round(origRot + effectiveRotation) % 360) + 360) % 360;
          groupEl.setAttribute(
            'transform',
            `translate(${displayGroupPos.x}, ${displayGroupPos.y}) rotate(${displayRot})`,
          );
          for (const m of memberEls) {
            m.el.setAttribute('transform', `translate(${m.origPt.x}, ${m.origPt.y})`);
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });
    });

    svg.querySelectorAll<SVGGElement>('.sofa-group').forEach((groupEl) => {
      const groupId = groupEl.dataset.groupId;
      if (!groupId) return;
      const groupObj = state.roomLayout.groups.find((g) => g.id === groupId);
      if (!groupObj) return;

      groupEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        if ((ev.target as Element)?.closest('[data-rotate-handle]')) return;
        ev.preventDefault();
        ev.stopPropagation();

        const startClient: Point = { x: ev.clientX, y: ev.clientY };
        const startScreen = clientToSvg(svg, ev.clientX, ev.clientY);
        const startSvg = rotatePointAroundCenter(startScreen.x, startScreen.y, -effectiveRotation);
        const origX = groupObj.x;
        const origY = groupObj.y;
        const rot = groupObj.rotation;
        const displayRot = ((Math.round(rot + effectiveRotation) % 360) + 360) % 360;
        const memberEls = groupObj.seatIds
          .map((sId) => ({
            el: svg.querySelector<SVGGElement>(`.seat-node[data-player-id="${sId.replace(/["\\]/g, '\\$&')}"]`),
            origPt: posById.get(sId),
          }))
          .filter((m): m is { el: SVGGElement; origPt: Point } => Boolean(m.el && m.origPt));

        let curX = origX;
        let curY = origY;
        let moved = false;

        const onMove = (moveEv: PointerEvent): void => {
          if (Math.hypot(moveEv.clientX - startClient.x, moveEv.clientY - startClient.y) > 6) {
            moved = true;
          }
          const curScreen = clientToSvg(svg, moveEv.clientX, moveEv.clientY);
          const curSvg = rotatePointAroundCenter(curScreen.x, curScreen.y, -effectiveRotation);
          const dx = Math.round(Math.max(44, Math.min(496, origX + (curSvg.x - startSvg.x)))) - origX;
          const dy = Math.round(Math.max(44, Math.min(496, origY + (curSvg.y - startSvg.y)))) - origY;
          curX = origX + dx;
          curY = origY + dy;
          const dispPt = rotatePointAroundCenter(curX, curY, effectiveRotation);
          groupEl.setAttribute('transform', `translate(${dispPt.x}, ${dispPt.y}) rotate(${displayRot})`);
          const rad = (effectiveRotation * Math.PI) / 180;
          const rdx = Math.round(dx * Math.cos(rad) - dy * Math.sin(rad));
          const rdy = Math.round(dx * Math.sin(rad) + dy * Math.cos(rad));
          for (const m of memberEls) {
            m.el.setAttribute('transform', `translate(${m.origPt.x + rdx}, ${m.origPt.y + rdy})`);
          }
        };

        const cleanup = (): void => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
        };

        const onUp = (): void => {
          cleanup();
          if (moved) {
            cb.onMoveSeatGroup(groupId, curX, curY);
          } else {
            cb.onSelectSeatGroup(groupId);
          }
        };

        const onCancel = (): void => {
          cleanup();
          const dispPt = rotatePointAroundCenter(origX, origY, effectiveRotation);
          groupEl.setAttribute('transform', `translate(${dispPt.x}, ${dispPt.y}) rotate(${displayRot})`);
          for (const m of memberEls) {
            m.el.setAttribute('transform', `translate(${m.origPt.x}, ${m.origPt.y})`);
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });
    });
  }

  type DropCandidate = {
    readonly group: SeatGroup;
    readonly withoutSelf: readonly string[];
    readonly insertIndex: number;
    readonly slotLocalX: number;
  };

  const findDropCandidate = (playerId: string, curX: number, curY: number): DropCandidate | null => {
    let best: { dist: number; cand: DropCandidate } | null = null;
    for (const g of state.roomLayout.groups) {
      const withoutSelf = g.seatIds.filter((id) => id !== playerId);
      if (withoutSelf.length === 0) continue;

      const dx = curX - g.x;
      const dy = curY - g.y;
      const rad = (-g.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;

      let hit = false;
      if (g.seatIds.length === 1) {
        hit = Math.hypot(lx, ly) <= nodeR * 1.95;
      } else {
        const dims = getGroupBoxDimensions(g.seatIds.length, nodeR);
        hit =
          Math.abs(lx) <= dims.width / 2 + nodeR * 0.85 &&
          Math.abs(ly) <= dims.height / 2 + nodeR * 0.85;
      }
      if (!hit) continue;

      const m = withoutSelf.length;
      let insertIndex = 0;
      for (let i = 0; i < m; i += 1) {
        const memberLocalX = (i - (m - 1) / 2) * step;
        if (memberLocalX < lx) insertIndex += 1;
      }
      const slotLocalX = (insertIndex - m / 2) * step;
      const dist = Math.hypot(lx, ly);
      if (!best || dist < best.dist) {
        best = {
          dist,
          cand: { group: g, withoutSelf, insertIndex, slotLocalX },
        };
      }
    }
    return best ? best.cand : null;
  };

  svg.querySelectorAll<SVGGElement>('.seat-node').forEach((node) => {
    const playerId = node.dataset.playerId;
    if (!playerId) return;

    node.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      node.classList.add('is-drop-hover');
    });
    node.addEventListener('dragleave', () => {
      node.classList.remove('is-drop-hover');
    });
    node.addEventListener('drop', (ev) => {
      ev.preventDefault();
      node.classList.remove('is-drop-hover');
      const slotId = ev.dataTransfer?.getData('text/werwolf-slot');
      if (slotId) {
        cb.onDropSlotOnPlayer(playerId, slotId);
      }
    });

    node.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if (isSeatEdit) {
        ev.preventDefault();
        ev.stopPropagation();
      }
      const startPt: Point = { x: ev.clientX, y: ev.clientY };
      const startSvg = clientToSvg(svg, ev.clientX, ev.clientY);
      const origX = Number(node.dataset.origX ?? '270');
      const origY = Number(node.dataset.origY ?? '270');
      const origUnrot = rotatePointAroundCenter(origX, origY, -effectiveRotation);
      const sourceGroup = state.roomLayout.groups.find((g) => g.seatIds.includes(playerId));
      let freeX = origUnrot.x;
      let freeY = origUnrot.y;
      let movedEnough = false;
      let longPressTriggered = false;
      let longPressTimer: number | null = !isSeatEdit
        ? window.setTimeout(() => {
            longPressTimer = null;
            if (!movedEnough) {
              longPressTriggered = true;
              cb.onInspectPlayer(playerId);
            }
          }, 380)
        : null;
      let activeCandidate: DropCandidate | null = null;
      let hoveredNode: SVGGElement | null = null;

      const clearHover = (): void => {
        if (hoveredNode) {
          hoveredNode.classList.remove('is-drop-hover');
          hoveredNode = null;
        }
      };

      const clearPreview = (): void => {
        if (previewLayer) previewLayer.innerHTML = '';
        hideSeatHud();
      };

      const renderPreview = (cand: DropCandidate | null): void => {
        if (!previewLayer) return;
        if (!cand) {
          previewLayer.innerHTML = '';
          if (sourceGroup && sourceGroup.seatIds.length >= 2) {
            showSeatHud('↗ Aus Sofa lösen');
          } else {
            hideSeatHud();
          }
          return;
        }
        const nextCount = cand.withoutSelf.length + 1;
        const dims = getGroupBoxDimensions(nextCount, nodeR);
        previewLayer.innerHTML = `
          <g transform="translate(${cand.group.x}, ${cand.group.y}) rotate(${cand.group.rotation})">
            <rect x="${-dims.width / 2}" y="${-dims.height / 2 - 4}" width="${dims.width}" height="${dims.height + 4}" rx="18"
                  fill="rgba(56, 189, 248, 0.14)" stroke="#38bdf8" stroke-width="2.4" stroke-dasharray="6 4" />
            <line x1="${cand.slotLocalX}" y1="${-nodeR - 12}" x2="${cand.slotLocalX}" y2="${nodeR + 12}"
                  stroke="#f59e0b" stroke-width="4.5" stroke-linecap="round" />
            <circle cx="${cand.slotLocalX}" cy="${-nodeR - 12}" r="4.5" fill="#f59e0b" />
            <circle cx="${cand.slotLocalX}" cy="${nodeR + 12}" r="4.5" fill="#f59e0b" />
          </g>
        `;
        showSeatHud(`🛋️ Platz ${cand.insertIndex + 1} (${nextCount}er-Sofa)`);
      };

      const onMove = (moveEv: PointerEvent): void => {
        if (Math.hypot(moveEv.clientX - startPt.x, moveEv.clientY - startPt.y) > 8) {
          movedEnough = true;
          if (longPressTimer !== null) {
            window.clearTimeout(longPressTimer);
            longPressTimer = null;
          }
        }
        if (isSeatEdit) {
          if (!movedEnough) return;
          node.classList.add('is-dragging-seat');
          const curSvg = clientToSvg(svg, moveEv.clientX, moveEv.clientY);
          const dispX = Math.round(Math.max(36, Math.min(504, origX + (curSvg.x - startSvg.x))));
          const dispY = Math.round(Math.max(36, Math.min(504, origY + (curSvg.y - startSvg.y))));
          const unrot = rotatePointAroundCenter(dispX, dispY, -effectiveRotation);
          freeX = Math.round(Math.max(36, Math.min(504, unrot.x)));
          freeY = Math.round(Math.max(36, Math.min(504, unrot.y)));
          node.setAttribute('transform', `translate(${dispX}, ${dispY})`);
          activeCandidate = findDropCandidate(playerId, freeX, freeY);
          renderPreview(activeCandidate);
          return;
        }

        clearHover();
        if (movedEnough) {
          const over = document.elementFromPoint(moveEv.clientX, moveEv.clientY);
          const overNode = over?.closest<SVGGElement>('.seat-node');
          if (overNode && overNode.dataset.playerId !== playerId) {
            overNode.classList.add('is-drop-hover');
            hoveredNode = overNode;
          }
        }
      };

      const cleanup = (): void => {
        if (longPressTimer !== null) {
          window.clearTimeout(longPressTimer);
          longPressTimer = null;
        }
        clearHover();
        clearPreview();
        node.classList.remove('is-dragging-seat');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
      };

      const onUp = (upEv: PointerEvent): void => {
        const finalCand = activeCandidate;
        cleanup();
        if (longPressTriggered) {
          return;
        }
        if (isSeatEdit) {
          if (!movedEnough) {
            cb.onSelectPlayer(playerId);
          } else if (finalCand) {
            cb.onJoinSeatGroup(playerId, finalCand.group.id, finalCand.insertIndex);
          } else {
            cb.onMoveSeatToFreeSpace(playerId, freeX, freeY);
          }
          return;
        }

        const el = document.elementFromPoint(upEv.clientX, upEv.clientY);
        const targetNode = el?.closest<SVGGElement>('.seat-node');
        const targetId = targetNode?.dataset.playerId ?? null;

        if (movedEnough && targetId && targetId !== playerId) {
          if (hasFreeMoveEmit) {
            if (allowedSet.has(playerId) && allowedSet.has(targetId)) {
              cb.onSpatialDrop([playerId, targetId], true);
            }
            return;
          }
          if (hasMoveEmit) {
            const expectedSubject = activePrompt?.subjectPlayerId;
            if (playerId === expectedSubject && allowedSet.has(targetId)) {
              cb.onSpatialDrop([targetId], true);
            }
            return;
          }
          if (hasPullEmit) {
            if (targetId === anchorHouseId && allowedSet.has(playerId)) {
              cb.onSpatialDrop([playerId], false);
            }
            return;
          }
        } else if (!movedEnough) {
          cb.onSelectPlayer(playerId);
        }
      };

      const onCancel = (): void => {
        cleanup();
        if (isSeatEdit) {
          node.setAttribute('transform', `translate(${origX}, ${origY})`);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    });
  });
}
