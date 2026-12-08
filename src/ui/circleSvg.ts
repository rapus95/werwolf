import { getCausalSpotlightForPlayer } from '../engine/evaluator.ts';
import type { NightEdge, PlayerRuntimeState, ScheduledPrompt } from '../engine/types.ts';
import {
  computeCircleSeatPos,
  getPlayerDisplayName,
  type RoomFurniture,
  type StoreState,
} from '../store/gameStore.ts';

export type CircleCallbacks = {
  readonly onSelectPlayer: (playerId: string) => void;
  readonly onInspectPlayer: (playerId: string) => void;
  readonly onSwapSeats: (playerA: string, playerB: string) => void;
  readonly onSetSeatPosition: (playerId: string, x: number, y: number) => void;
  readonly onSelectFurniture: (furnitureId: string | null) => void;
  readonly onMoveFurniture: (furnitureId: string, x: number, y: number) => void;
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

const STAGE_LABEL: Readonly<Record<string, string>> = {
  Night: 'Nacht',
  Junkie: 'Junkie',
  Dawn: 'Morgengrauen',
  Day: 'Tag',
  Vote: 'Abstimmung',
  PostVote: 'PostVote',
};

function computeSeatPositions(count: number): Map<number, Point> {
  const map = new Map<number, Point>();
  const cx = 270;
  const cy = 270;
  const r = 200;
  for (let i = 0; i < count; i += 1) {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(count, 1);
    map.set(i, {
      x: Math.round(cx + r * Math.cos(angle)),
      y: Math.round(cy + r * Math.sin(angle)),
    });
  }
  return map;
}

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

function renderFurnitureShape(f: RoomFurniture, isSelected: boolean): string {
  const stroke = isSelected ? '#38bdf8' : '#475569';
  const strokeWidth = isSelected ? 2.4 : 1.4;
  switch (f.kind) {
    case 'sofa3':
      return `
        <rect x="-78" y="-27" width="156" height="54" rx="12" fill="#1e293b" stroke="${stroke}" stroke-width="${strokeWidth}" />
        <rect x="-74" y="-23" width="148" height="14" rx="6" fill="#334155" />
        <rect x="-74" y="-12" width="14" height="35" rx="6" fill="#334155" />
        <rect x="60" y="-12" width="14" height="35" rx="6" fill="#334155" />
        <line x1="-21" y1="-9" x2="-21" y2="23" stroke="#0f172a" stroke-width="1.5" />
        <line x1="21" y1="-9" x2="21" y2="23" stroke="#0f172a" stroke-width="1.5" />
        <text x="0" y="13" text-anchor="middle" fill="#94a3b8" font-size="9" font-weight="600">3er-Sofa</text>
      `;
    case 'sofa2':
      return `
        <rect x="-56" y="-26" width="112" height="52" rx="11" fill="#1e293b" stroke="${stroke}" stroke-width="${strokeWidth}" />
        <rect x="-52" y="-22" width="104" height="13" rx="6" fill="#334155" />
        <rect x="-52" y="-11" width="13" height="33" rx="5" fill="#334155" />
        <rect x="39" y="-11" width="13" height="33" rx="5" fill="#334155" />
        <line x1="0" y1="-9" x2="0" y2="22" stroke="#0f172a" stroke-width="1.5" />
        <text x="0" y="12" text-anchor="middle" fill="#94a3b8" font-size="8.5" font-weight="600">2er-Sofa</text>
      `;
    case 'chair':
      return `
        <rect x="-23" y="-23" width="46" height="46" rx="11" fill="#1e293b" stroke="${stroke}" stroke-width="${strokeWidth}" />
        <rect x="-19" y="-19" width="38" height="11" rx="5" fill="#334155" />
        <rect x="-19" y="-9" width="8" height="28" rx="4" fill="#334155" />
        <rect x="11" y="-9" width="8" height="28" rx="4" fill="#334155" />
        <text x="0" y="12" text-anchor="middle" fill="#94a3b8" font-size="8" font-weight="600">Stuhl</text>
      `;
    case 'table':
      return `
        <rect x="-48" y="-25" width="96" height="50" rx="10" fill="#1c1917" fill-opacity="0.92" stroke="${isSelected ? '#38bdf8' : '#78716c'}" stroke-width="${strokeWidth}" />
        <text x="0" y="4" text-anchor="middle" fill="#a8a29e" font-size="9" font-weight="600">Tisch</text>
      `;
  }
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

export function renderCircleSvg(
  container: HTMLElement,
  state: StoreState,
  activePrompt: ScheduledPrompt | null,
  cb: CircleCallbacks,
): void {
  const { players, currentPhase, edges } = state.evaluation;
  const isSeatEdit = state.activeView === 'seats';
  const isFreeMode = state.roomLayout.mode === 'free';
  const isSetupView = isSeatEdit || currentPhase.day === 0;
  const count = players.length;
  const nodeR = count <= 8 ? 35 : count <= 12 ? 30 : 26;
  const innerR = nodeR - 4;
  const posBySeat = computeSeatPositions(count);
  const posById = new Map<string, Point>();
  players.forEach((p, idx) => {
    const pos = isFreeMode
      ? (state.roomLayout.seatPositions[p.playerId] ?? computeCircleSeatPos(idx, count))
      : posBySeat.get(idx)!;
    posById.set(p.playerId, pos);
  });

  const spotlight = state.inspectedPlayerId
    ? getCausalSpotlightForPlayer(state.evaluation, state.inspectedPlayerId)
    : null;

  const allowedSet = new Set(activePrompt?.allowedTargetIds ?? []);
  const selectedSet = new Set(state.selectedTargetIds);
  const activeActorSet = new Set(activePrompt?.actorIds ?? []);
  const delegatedSubjectId =
    activePrompt?.subjectPlayerId && !activeActorSet.has(activePrompt.subjectPlayerId)
      ? activePrompt.subjectPlayerId
      : undefined;
  const anchorHouseId = activePrompt?.anchorHouseId;
  const hasMoveEmit = activePrompt?.prompt.emits.some((e) => e.kind === 'move') ?? false;
  const hasPullEmit = activePrompt?.prompt.emits.some((e) => e.kind === 'pull') ?? false;

  const centerTitle =
    currentPhase.day === 0
      ? isFreeMode
        ? 'Raum-Layout'
        : 'Sitzkreis'
      : `${STAGE_LABEL[currentPhase.stage] ?? currentPhase.stage} ${currentPhase.day}`;
  const aliveCount = players.filter((p) => p.alive).length;
  const centerSub = spotlight
    ? `Fokus: ${getPlayerDisplayName(players, state.inspectedPlayerId!)}`
    : count === 0
      ? '+ drücken für Plätze'
      : currentPhase.day === 0
        ? `${count} Plätze`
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

  const furnitureMarkup = isFreeMode
    ? `<g class="room-furniture-layer">
        ${state.roomLayout.furniture
          .map((f) => {
            const isSel = isSeatEdit && state.selectedFurnitureId === f.id;
            return `
              <g class="furniture-item ${isSel ? 'is-selected' : ''}"
                 data-furniture-id="${escapeXml(f.id)}"
                 data-orig-x="${f.x}"
                 data-orig-y="${f.y}"
                 data-rot="${f.rotation}"
                 transform="translate(${f.x}, ${f.y}) rotate(${f.rotation})"
                 style="${isSeatEdit ? 'cursor: grab; touch-action: none;' : 'pointer-events: none; opacity: 0.72;'}">
                ${renderFurnitureShape(f, isSel)}
              </g>
            `;
          })
          .join('')}
      </g>`
    : '';

  const nodesMarkup = players
    .map((p: PlayerRuntimeState, idx: number) => {
      const pt = posById.get(p.playerId)!;
      const isSetupSelected = isSeatEdit && state.selectedSetupPlayerId === p.playerId;
      const isTargetSelected = selectedSet.has(p.playerId);
      const isTargetAllowed = activePrompt ? allowedSet.has(p.playerId) : true;
      const isActiveActor = activeActorSet.has(p.playerId);
      const isDelegated = delegatedSubjectId === p.playerId;
      const isAnchor = anchorHouseId === p.playerId;
      const isInspected = !isSeatEdit && state.inspectedPlayerId === p.playerId;
      const isSpotlightRelevant = spotlight ? spotlight.playerIds.has(p.playerId) : true;
      const isDimmed =
        (spotlight && !isSpotlightRelevant) ||
        (!spotlight &&
          activePrompt &&
          !activePrompt.isDeadBluff &&
          !activePrompt.isRevealOnly &&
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
                : isTargetAllowed && activePrompt && !activePrompt.isDeadBluff && !activePrompt.isRevealOnly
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
          ${
            !isSeatEdit
              ? `<g class="seat-inspect-btn" data-inspect-id="${escapeXml(p.playerId)}" transform="translate(${-nodeR * 0.72}, ${-nodeR * 0.72})" style="cursor: zoom-in;">
                  <circle r="9.5" fill="#1e293b" stroke="#475569" stroke-width="1"/>
                  <text x="0" y="3" text-anchor="middle" fill="#cbd5e1" font-size="8.5">🔍</text>
                </g>`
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

  const backdropMarkup = isFreeMode
    ? `<rect x="12" y="12" width="516" height="516" rx="18" fill="rgba(15, 23, 42, 0.35)" stroke="#334155" stroke-width="1.2" stroke-dasharray="5 5" />
       <g class="room-hud" transform="translate(22, 22)" style="pointer-events: none;">
         <rect x="0" y="0" width="166" height="32" rx="9" fill="#0f172a" fill-opacity="0.88" stroke="#334155" stroke-width="1" />
         <text x="10" y="14" fill="#f8fafc" font-size="11" font-weight="700">${escapeXml(centerTitle)}</text>
         <text x="10" y="26" fill="#94a3b8" font-size="9.5">${escapeXml(centerSub)}</text>
       </g>`
    : `<circle cx="270" cy="270" r="200" fill="none" stroke="#334155" stroke-width="1.2" stroke-dasharray="4 6" />
       <g class="circle-center">
         <circle cx="270" cy="270" r="64" fill="#0f172a" fill-opacity="0.9" stroke="#334155" stroke-width="1.2" />
         <text x="270" y="262" text-anchor="middle" fill="#f8fafc" font-size="13.5" font-weight="700">${escapeXml(centerTitle)}</text>
         <text x="270" y="281" text-anchor="middle" fill="#94a3b8" font-size="10.5">${escapeXml(centerSub)}</text>
         ${
           (hasMoveEmit || hasPullEmit) && !spotlight
             ? `<text x="270" y="299" text-anchor="middle" fill="#facc15" font-size="9">${
                 hasMoveEmit ? '✋ Auf Ziel ziehen' : '✋ Zur Party ziehen'
               }</text>`
             : ''
         }
       </g>`;

  container.innerHTML = `
    <div class="circle-wrap">
      <svg class="circle-svg" viewBox="0 0 540 540" role="img" aria-label="Werwolf DM Sitzordnung">
        <defs>
          ${markerDefs}
        </defs>
        ${backdropMarkup}
        ${furnitureMarkup}
        ${edgesMarkup}
        ${nodesMarkup}
      </svg>
      <div class="circle-legend">
        <span><i class="dot" style="background:#facc15"></i>Besuch</span>
        <span><i class="dot" style="background:#ec4899"></i>Drogen</span>
        <span><i class="dot" style="background:#ef4444"></i>Angriff</span>
        <span><i class="dot" style="background:#22c55e"></i>Schutz/Heilung</span>
        <span><i class="dot" style="background:#38bdf8"></i>Prüfung</span>
        <span><i class="dot" style="background:#a855f7"></i>Bindung</span>
      </div>
    </div>
  `;

  const svg = container.querySelector('svg');
  if (!svg) return;

  svg.querySelectorAll<SVGGElement>('[data-inspect-id]').forEach((btn) => {
    btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const id = btn.dataset.inspectId;
      if (id) cb.onInspectPlayer(id);
    });
  });

  // Free room furniture drag & select (Phase 2 only)
  if (isSeatEdit && isFreeMode) {
    svg.querySelectorAll<SVGGElement>('[data-furniture-id]').forEach((el) => {
      const furnId = el.dataset.furnitureId;
      if (!furnId) return;

      el.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        const startClient: Point = { x: ev.clientX, y: ev.clientY };
        const startSvg = clientToSvg(svg, ev.clientX, ev.clientY);
        const origX = Number(el.dataset.origX ?? '270');
        const origY = Number(el.dataset.origY ?? '270');
        const rot = Number(el.dataset.rot ?? '0');
        let curX = origX;
        let curY = origY;
        let moved = false;

        const onMove = (moveEv: PointerEvent): void => {
          if (Math.hypot(moveEv.clientX - startClient.x, moveEv.clientY - startClient.y) > 5) {
            moved = true;
          }
          const curSvg = clientToSvg(svg, moveEv.clientX, moveEv.clientY);
          curX = Math.round(Math.max(40, Math.min(500, origX + (curSvg.x - startSvg.x))));
          curY = Math.round(Math.max(40, Math.min(500, origY + (curSvg.y - startSvg.y))));
          el.setAttribute('transform', `translate(${curX}, ${curY}) rotate(${rot})`);
        };

        const cleanup = (): void => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
        };

        const onUp = (): void => {
          cleanup();
          if (moved) {
            cb.onMoveFurniture(furnId, curX, curY);
          } else {
            cb.onSelectFurniture(furnId);
          }
        };

        const onCancel = (): void => {
          cleanup();
          el.setAttribute('transform', `translate(${origX}, ${origY}) rotate(${rot})`);
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
      });
    });
  }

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
      }
      const startPt: Point = { x: ev.clientX, y: ev.clientY };
      const startSvg = clientToSvg(svg, ev.clientX, ev.clientY);
      const origX = Number(node.dataset.origX ?? '270');
      const origY = Number(node.dataset.origY ?? '270');
      let freeX = origX;
      let freeY = origY;
      let movedEnough = false;
      let hoveredNode: SVGGElement | null = null;

      const clearHover = (): void => {
        if (hoveredNode) {
          hoveredNode.classList.remove('is-drop-hover');
          hoveredNode = null;
        }
      };

      const onMove = (moveEv: PointerEvent): void => {
        if (Math.hypot(moveEv.clientX - startPt.x, moveEv.clientY - startPt.y) > 8) {
          movedEnough = true;
        }
        if (isSeatEdit && isFreeMode) {
          const curSvg = clientToSvg(svg, moveEv.clientX, moveEv.clientY);
          freeX = Math.round(Math.max(36, Math.min(504, origX + (curSvg.x - startSvg.x))));
          freeY = Math.round(Math.max(36, Math.min(504, origY + (curSvg.y - startSvg.y))));
          node.setAttribute('transform', `translate(${freeX}, ${freeY})`);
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
        clearHover();
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
      };

      const onUp = (upEv: PointerEvent): void => {
        cleanup();
        if (isSeatEdit && isFreeMode) {
          if (movedEnough) {
            cb.onSetSeatPosition(playerId, freeX, freeY);
          } else {
            cb.onSelectPlayer(playerId);
          }
          return;
        }

        const el = document.elementFromPoint(upEv.clientX, upEv.clientY);
        const targetNode = el?.closest<SVGGElement>('.seat-node');
        const targetId = targetNode?.dataset.playerId ?? null;

        if (movedEnough && targetId && targetId !== playerId) {
          if (isSeatEdit) {
            cb.onSwapSeats(playerId, targetId);
            return;
          }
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
        if (isSeatEdit && isFreeMode) {
          node.setAttribute('transform', `translate(${origX}, ${origY})`);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    });
  });
}
