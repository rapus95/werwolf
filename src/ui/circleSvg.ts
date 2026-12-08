import { getCausalSpotlightForPlayer } from '../engine/evaluator.ts';
import type { EvaluationResult, NightEdge, PlayerRuntimeState, ScheduledPrompt } from '../engine/types.ts';
import {
  computeCircleSeatPos,
  computeGroupSeatWorldPositions,
  getGroupBoxDimensions,
  getPlayerDisplayName,
  getSeatNodeRadius,
  getSeatStep,
  type SeatGroup,
  type StoreState,
} from '../store/gameStore.ts';

export type CircleCallbacks = {
  readonly onSelectPlayer: (playerId: string) => void;
  readonly onInspectPlayer: (playerId: string) => void;
  readonly onToggleInspectMode: () => void;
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
  readonly onSpatialDrop: (targetId: string, commitImmediately: boolean) => void;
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

function curvedEdgePath(from: Point, to: Point, curveOffset: number, nodeRadius: number): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const padStart = nodeRadius + 2;
  const padEnd = nodeRadius + 5;
  const sx = from.x + (dx / len) * padStart;
  const sy = from.y + (dy / len) * padStart;
  const ex = to.x - (dx / len) * padEnd;
  const ey = to.y - (dy / len) * padEnd;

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

export function renderCircleSvg(
  container: HTMLElement,
  state: StoreState,
  activePrompt: ScheduledPrompt | null,
  cb: CircleCallbacks,
  preview?: CirclePreviewContext,
): void {
  const activeEval = preview?.evaluation ?? state.evaluation;
  const { players, currentPhase, edges } = activeEval;
  const isTimeTravel = Boolean(preview?.isTimeTravel);
  const isSeatEdit = state.activeView === 'seats';
  const isSetupView = isSeatEdit || currentPhase.day === 0;
  const count = players.length;
  const nodeR = getSeatNodeRadius(count);
  const step = getSeatStep(nodeR);
  const innerR = nodeR - 4;
  const worldPositions = computeGroupSeatWorldPositions(state.roomLayout.groups, count);
  const posById = new Map<string, Point>();
  players.forEach((p, idx) => {
    const pos = worldPositions[p.playerId] ?? computeCircleSeatPos(idx, count);
    posById.set(p.playerId, pos);
  });

  const spotlight = state.inspectedPlayerId
    ? getCausalSpotlightForPlayer(activeEval, state.inspectedPlayerId)
    : null;

  const allowedTargets = preview?.allowedTargetIds ?? activePrompt?.allowedTargetIds ?? [];
  const hasFilterPrompt = isTimeTravel
    ? allowedTargets.length > 0
    : Boolean(activePrompt && !activePrompt.isDeadBluff && !activePrompt.isRevealOnly);
  const allowedSet = new Set(allowedTargets);
  const selectedSet = new Set(
    preview?.isLynch || (!activePrompt && currentPhase.stage === 'Vote')
      ? state.selectedLynchIds
      : state.selectedTargetIds,
  );
  const activeActorSet = new Set(isTimeTravel ? [] : activePrompt?.actorIds ?? []);
  const delegatedSubjectId =
    !isTimeTravel && activePrompt?.subjectPlayerId && !activeActorSet.has(activePrompt.subjectPlayerId)
      ? activePrompt.subjectPlayerId
      : undefined;
  const anchorHouseId = isTimeTravel ? undefined : activePrompt?.anchorHouseId;
  const hasMoveEmit = !isTimeTravel && (activePrompt?.prompt.emits.some((e) => e.kind === 'move') ?? false);
  const hasPullEmit = !isTimeTravel && (activePrompt?.prompt.emits.some((e) => e.kind === 'pull') ?? false);

  const aliveCount = players.filter((p) => p.alive).length;
  const centerSub = spotlight
    ? `Fokus: ${getPlayerDisplayName(players, state.inspectedPlayerId!)}`
    : isTimeTravel
      ? '⏪ Vorschau'
      : state.inspectMode
        ? '🔍 Prüf-Modus'
        : hasMoveEmit || hasPullEmit
          ? hasMoveEmit
            ? '✋ Auf Ziel ziehen'
            : '✋ Zur Party ziehen'
          : `${aliveCount}/${count} lebend`;

  const edgesMarkup = edges
    .map((edge, idx) => {
      const fromPt = posById.get(edge.fromPlayerId);
      if (!fromPt) return '';
      const color = EDGE_COLOR[edge.category];
      const dash =
        edge.category === 'visit'
          ? 'stroke-dasharray="6 4"'
          : edge.category === 'inspect'
            ? 'stroke-dasharray="3 4"'
            : '';

      const isCausal = spotlight ? spotlight.edgeIds.has(edge.id) : true;
      const edgeOpacity = spotlight ? (isCausal ? '1' : '0.07') : '0.9';
      const strokeWidth = spotlight && isCausal ? '3.2' : '2.2';

      return edge.toTargetIds
        .map((targetId, tIdx) => {
          const toPt = posById.get(targetId);
          if (!toPt) return '';
          const offset = (idx % 2 === 0 ? 1 : -1) * (18 + tIdx * 14);
          const d = curvedEdgePath(fromPt, toPt, offset, nodeR);
          return `<path data-edge-id="${escapeXml(edge.id)}" data-causal="${isCausal ? 'true' : 'false'}" d="${d}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" ${dash} opacity="${edgeOpacity}" marker-end="url(#arrow-${edge.category})" />`;
        })
        .join('');
    })
    .join('');

  const sofaMarkup = `<g class="sofa-layer">
    ${state.roomLayout.groups
      .filter((g) => g.seatIds.length >= 2)
      .map((g) => {
        const isSel = isSeatEdit && state.selectedGroupId === g.id;
        const { width: boxW, height: boxH } = getGroupBoxDimensions(g.seatIds.length, nodeR);
        const stroke = isSel ? '#38bdf8' : '#64748b';
        const strokeWidth = isSel ? 2.5 : 1.5;
        return `
          <g class="sofa-group ${isSel ? 'is-selected' : ''}"
             data-group-id="${escapeXml(g.id)}"
             data-orig-x="${g.x}"
             data-orig-y="${g.y}"
             data-rot="${g.rotation}"
             transform="translate(${g.x}, ${g.y}) rotate(${g.rotation})"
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
      const isTargetSelected = selectedSet.has(p.playerId);
      const isTargetAllowed = hasFilterPrompt ? allowedSet.has(p.playerId) : true;
      const isActiveActor = activeActorSet.has(p.playerId);
      const isDelegated = delegatedSubjectId === p.playerId;
      const isAnchor = anchorHouseId === p.playerId;
      const isInspected = !isSeatEdit && state.inspectedPlayerId === p.playerId;
      const isSpotlightRelevant = spotlight ? spotlight.playerIds.has(p.playerId) : true;
      const isDimmed =
        (spotlight && !isSpotlightRelevant) ||
        (!spotlight &&
          hasFilterPrompt &&
          !isTargetAllowed &&
          !isTargetSelected &&
          !isActiveActor &&
          !isDelegated &&
          !isAnchor);
      const isHouseEmpty = !isSetupView && p.alive && p.inHouseId !== p.playerId;

      const trimmedName = p.name.trim();
      const hasName = trimmedName.length > 0;
      const showRolesOnSeat = !isSeatEdit || currentPhase.day > 0;
      const roleIcons = showRolesOnSeat
        ? p.roles.map((rId) => state.ir.roles[rId]?.icon ?? '🎭').join('')
        : '';
      const roleText =
        showRolesOnSeat && p.roles.length > 0 ? p.roles.join('+') : isSetupView ? '' : '–';

      const statusBadges: string[] = [];
      if (!p.alive) statusBadges.push('💀');
      if (p.druggedDay === currentPhase.day) statusBadges.push('💊');
      if (p.buffs.includes('GuardExtraLife')) statusBadges.push('✨');
      if (p.pimpId) statusBadges.push('⛓️');
      if (p.bittenPending) statusBadges.push('🩸');
      if (p.protectedBy) statusBadges.push('🛡️');
      if (p.loversWith.length > 0) statusBadges.push('💘');

      const ringStroke = isInspected
        ? '#38bdf8'
        : isTargetSelected
          ? '#f8fafc'
          : isActiveActor || isDelegated
            ? '#f8fafc'
            : isAnchor
              ? '#facc15'
              : isSetupSelected
                ? '#38bdf8'
                : isTargetAllowed && hasFilterPrompt
                  ? '#34d399'
                  : '#475569';
      const ringWidth =
        isInspected || isTargetSelected || isSetupSelected || isActiveActor || isDelegated || isAnchor
          ? 3.2
          : 1.6;
      const outlineDash = isDelegated
        ? 'stroke-dasharray="5 3"'
        : isHouseEmpty
          ? 'stroke-dasharray="4 3"'
          : '';

      const glowHalo =
        isActiveActor || isInspected
          ? `<circle r="${nodeR + 6}" fill="none" stroke="${isInspected ? '#38bdf8' : '#f8fafc'}" stroke-width="2" class="glow-pulse" />`
          : isDelegated
            ? `<circle r="${nodeR + 6}" fill="none" stroke="#f8fafc" stroke-width="2" stroke-dasharray="4 3" class="glow-pulse" />`
            : isAnchor
              ? `<circle r="${nodeR + 6}" fill="none" stroke="#facc15" stroke-width="2" stroke-dasharray="4 3" class="glow-pulse" />`
              : isTargetSelected
                ? `<circle r="${nodeR + 5}" fill="none" stroke="#f8fafc" stroke-width="1.8" />`
                : '';

      const guestChips = p.guestsInOwnHouse
        .map((guestId, gIdx) => {
          const gx = -30 + gIdx * 60;
          const gy = nodeR + 10;
          const guestLabel = getPlayerDisplayName(players, guestId);
          return `
            <g transform="translate(${gx}, ${gy})">
              <rect x="-28" y="-8" width="56" height="16" rx="8" fill="#422006" stroke="#facc15" stroke-width="1.1"/>
              <text x="0" y="3" text-anchor="middle" fill="#fef08a" font-size="9" font-weight="600">🏠 ${escapeXml(guestLabel.slice(0, 7))}</text>
            </g>
          `;
        })
        .join('');

      const emptyTag = isHouseEmpty
        ? `<g transform="translate(0, ${nodeR + 10})"><rect x="-20" y="-7.5" width="40" height="15" rx="7.5" fill="#1e293b" stroke="#64748b" stroke-width="1"/><text x="0" y="3" text-anchor="middle" fill="#94a3b8" font-size="8.5">leer</text></g>`
        : '';

      const nameSize = count <= 8 ? 11.5 : 10;
      const roleSize = count <= 8 ? 8.2 : 7.4;

      return `
        <g class="seat-node ${!p.alive ? 'is-dead' : ''} ${isDimmed ? 'is-dimmed' : ''}"
           data-player-id="${escapeXml(p.playerId)}"
           data-orig-x="${pt.x}"
           data-orig-y="${pt.y}"
           transform="translate(${pt.x}, ${pt.y})"
           style="${isSeatEdit ? 'cursor: grab; touch-action: none;' : 'cursor: pointer;'}">
          ${glowHalo}
          <circle r="${nodeR}" fill="#0f172a" fill-opacity="0.96" stroke="${ringStroke}" stroke-width="${ringWidth}" ${outlineDash} />
          <circle r="${innerR}" fill="${p.alive ? '#1e293b' : '#18181b'}" opacity="${p.alive ? '0.94' : '0.62'}" />
          ${
            hasName
              ? `<text x="0" y="${-nodeR * 0.34}" text-anchor="middle" fill="#cbd5e1" font-size="9.5" font-weight="600">#${idx + 1}${roleIcons ? ` ${escapeXml(roleIcons)}` : ''}</text>
                 <text x="0" y="3" text-anchor="middle" fill="${p.alive ? '#f8fafc' : '#94a3b8'}" font-size="${nameSize}" font-weight="700" ${!p.alive ? 'text-decoration="line-through"' : ''}>${escapeXml(trimmedName.slice(0, 10))}</text>`
              : `${roleIcons ? `<text x="0" y="${-nodeR * 0.34}" text-anchor="middle" fill="#cbd5e1" font-size="10">${escapeXml(roleIcons)}</text>` : ''}
                 <text x="0" y="${roleIcons ? 4 : 4}" text-anchor="middle" fill="${p.alive ? '#f8fafc' : '#94a3b8'}" font-size="${nameSize + 1.5}" font-weight="700" ${!p.alive ? 'text-decoration="line-through"' : ''}>#${idx + 1}</text>`
          }
          ${roleText ? `<text x="0" y="${nodeR * 0.48}" text-anchor="middle" fill="#94a3b8" font-size="${roleSize}" font-weight="500">${escapeXml(roleText.slice(0, 13))}</text>` : ''}
          ${
            statusBadges.length > 0
              ? `<text x="${nodeR * 0.72}" y="${-nodeR * 0.65}" text-anchor="middle" font-size="11">${statusBadges.join('')}</text>`
              : ''
          }
          ${guestChips || emptyTag}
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
    !isSeatEdit && !isTimeTravel && (Boolean(activePrompt) || currentPhase.stage === 'Vote');
  const inspectToggleMarkup = showInspectToggle
    ? `<g class="room-mode-toggle" data-toggle-inspect-mode="true" transform="translate(426, 20)" style="cursor: pointer;">
         <rect x="0" y="0" width="94" height="26" rx="8" fill="${state.inspectMode ? '#0c4a6e' : '#0f172a'}" fill-opacity="0.94" stroke="${state.inspectMode ? '#38bdf8' : '#475569'}" stroke-width="1.2" />
         <text x="47" y="16.5" text-anchor="middle" fill="${state.inspectMode ? '#e0f2fe' : '#cbd5e1'}" font-size="10.5" font-weight="700">${state.inspectMode ? '🔍 Prüfen' : '🎯 Wählen'}</text>
       </g>`
    : '';
  const hudPillMarkup = !isSeatEdit
    ? `<g class="room-hud" transform="translate(20, 20)" style="pointer-events: none;">
         <rect x="0" y="0" width="136" height="26" rx="8" fill="#0f172a" fill-opacity="0.9" stroke="${isTimeTravel ? '#38bdf8' : '#334155'}" stroke-width="1" />
         <text x="10" y="16.5" id="room-hud-sub" fill="${isTimeTravel ? '#7dd3fc' : '#e2e8f0'}" font-size="10.5" font-weight="600">${escapeXml(centerSub)}</text>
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

  const showLegend = !isSeatEdit && edgesMarkup.trim().length > 0;
  container.innerHTML = `
    <div class="circle-wrap">
      <svg class="circle-svg" viewBox="0 0 540 540" role="img" aria-label="Werwolf DM Sitzplan">
        <defs>
          ${markerDefs}
        </defs>
        ${backdropMarkup}
        ${sofaMarkup}
        ${edgesMarkup}
        ${nodesMarkup}
        <g id="drop-preview-layer" style="pointer-events: none;"></g>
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
  `;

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
          const curSvg = clientToSvg(svg, moveEv.clientX, moveEv.clientY);
          const rawDeg = (Math.atan2(curSvg.y - origY, curSvg.x - origX) * 180) / Math.PI + 90;
          curRot = (Math.round((((rawDeg % 360) + 360) % 360) / 5) * 5) % 360;

          groupEl.setAttribute('transform', `translate(${origX}, ${origY}) rotate(${curRot})`);
          const rad = (curRot * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          for (const m of memberEls) {
            const localX = (m.idx - (n - 1) / 2) * step;
            const wx = Math.round(origX + localX * cos);
            const wy = Math.round(origY + localX * sin);
            m.el.setAttribute('transform', `translate(${wx}, ${wy})`);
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
          groupEl.setAttribute('transform', `translate(${origX}, ${origY}) rotate(${origRot})`);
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
        const startSvg = clientToSvg(svg, ev.clientX, ev.clientY);
        const origX = groupObj.x;
        const origY = groupObj.y;
        const rot = groupObj.rotation;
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
          const curSvg = clientToSvg(svg, moveEv.clientX, moveEv.clientY);
          const dx = Math.round(Math.max(44, Math.min(496, origX + (curSvg.x - startSvg.x)))) - origX;
          const dy = Math.round(Math.max(44, Math.min(496, origY + (curSvg.y - startSvg.y)))) - origY;
          curX = origX + dx;
          curY = origY + dy;
          groupEl.setAttribute('transform', `translate(${curX}, ${curY}) rotate(${rot})`);
          for (const m of memberEls) {
            m.el.setAttribute('transform', `translate(${m.origPt.x + dx}, ${m.origPt.y + dy})`);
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
          groupEl.setAttribute('transform', `translate(${origX}, ${origY}) rotate(${rot})`);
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
      const sourceGroup = state.roomLayout.groups.find((g) => g.seatIds.includes(playerId));
      let freeX = origX;
      let freeY = origY;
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
          freeX = Math.round(Math.max(36, Math.min(504, origX + (curSvg.x - startSvg.x))));
          freeY = Math.round(Math.max(36, Math.min(504, origY + (curSvg.y - startSvg.y))));
          node.setAttribute('transform', `translate(${freeX}, ${freeY})`);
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
          if (hasMoveEmit) {
            const expectedSubject = activePrompt?.subjectPlayerId;
            if (playerId === expectedSubject && allowedSet.has(targetId)) {
              cb.onSpatialDrop(targetId, true);
            }
            return;
          }
          if (hasPullEmit) {
            if (targetId === anchorHouseId && allowedSet.has(playerId)) {
              cb.onSpatialDrop(playerId, false);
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
