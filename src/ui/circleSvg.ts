import { getCausalSpotlightForPlayer } from '../engine/evaluator.ts';
import type { NightEdge, PlayerRuntimeState, ScheduledPrompt } from '../engine/types.ts';
import type { StoreState } from '../store/gameStore.ts';

export type CircleCallbacks = {
  readonly onSelectPlayer: (playerId: string) => void;
  readonly onInspectPlayer: (playerId: string) => void;
  readonly onSwapSeats: (playerA: string, playerB: string) => void;
  readonly onDropSlotOnPlayer: (playerId: string, slotId: string) => void;
  readonly onSpatialDrop: (targetId: string, commitImmediately: boolean) => void;
};

type Point = { readonly x: number; readonly y: number };

const EDGE_COLOR: Readonly<Record<NightEdge['category'], string>> = {
  visit: '#f472b6',
  route: '#fb923c',
  attack: '#ef4444',
  defense: '#22c55e',
  inspect: '#818cf8',
  relation: '#ec4899',
  drug: '#10b981',
};

const STAGE_LABEL: Readonly<Record<string, string>> = {
  Night: 'Nacht',
  Junkie: 'Junkie-Phase',
  Dawn: 'Morgengrauen',
  Day: 'Tag',
  Vote: 'Abstimmung',
  PostVote: 'Nach Abstimmung',
};

function computeSeatPositions(count: number): Map<number, Point> {
  const map = new Map<number, Point>();
  const cx = 380;
  const cy = 320;
  const rx = 258;
  const ry = 224;
  for (let i = 0; i < count; i += 1) {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / Math.max(count, 1);
    map.set(i, {
      x: Math.round(cx + rx * Math.cos(angle)),
      y: Math.round(cy + ry * Math.sin(angle)),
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

function curvedEdgePath(from: Point, to: Point, curveOffset: number): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const padStart = 44;
  const padEnd = 46;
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
  const isSetup = currentPhase.day === 0;
  const posBySeat = computeSeatPositions(players.length);
  const posById = new Map<string, Point>();
  players.forEach((p, idx) => {
    posById.set(p.playerId, posBySeat.get(idx)!);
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
  const spatialMode = activePrompt?.prompt.spatial ?? 'none';

  const centerTitle = isSetup
    ? 'Setup-Modus'
    : `${STAGE_LABEL[currentPhase.stage] ?? currentPhase.stage} ${currentPhase.day}`;
  const aliveCount = players.filter((p) => p.alive).length;
  const centerSub =
    spotlight
      ? `Fokus: ${state.inspectedPlayerId}`
      : players.length === 0
        ? 'Deck wählen & Spieler anlegen'
        : isSetup
          ? `${players.length} Plätze · Ziehen zum Tauschen`
          : `${aliveCount} / ${players.length} lebend`;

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
      const edgeOpacity = spotlight ? (isCausal ? '1' : '0.07') : '0.88';
      const strokeWidth = spotlight && isCausal ? '3.3' : '2.4';

      return edge.toTargetIds
        .map((targetId, tIdx) => {
          const toPt = posById.get(targetId);
          if (!toPt) return '';
          const offset = (idx % 2 === 0 ? 1 : -1) * (24 + tIdx * 18);
          const d = curvedEdgePath(fromPt, toPt, offset);
          return `<path data-edge-id="${escapeXml(edge.id)}" data-causal="${isCausal ? 'true' : 'false'}" d="${d}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" ${dash} opacity="${edgeOpacity}" marker-end="url(#arrow-${edge.category})" />`;
        })
        .join('');
    })
    .join('');

  const nodesMarkup = players
    .map((p: PlayerRuntimeState, idx: number) => {
      const pt = posById.get(p.playerId)!;
      const isSetupSelected = isSetup && state.selectedSetupPlayerId === p.playerId;
      const isTargetSelected = selectedSet.has(p.playerId);
      const isTargetAllowed = activePrompt ? allowedSet.has(p.playerId) : true;
      const isActiveActor = activeActorSet.has(p.playerId);
      const isDelegated = delegatedSubjectId === p.playerId;
      const isAnchor = anchorHouseId === p.playerId;
      const isInspected = state.inspectedPlayerId === p.playerId;
      const isSpotlightRelevant = spotlight ? spotlight.playerIds.has(p.playerId) : true;
      const isDimmed =
        (spotlight && !isSpotlightRelevant) ||
        (!spotlight &&
          activePrompt &&
          !isTargetAllowed &&
          !isTargetSelected &&
          !isActiveActor &&
          !isDelegated &&
          !isAnchor);
      const isHouseEmpty = !isSetup && p.alive && p.inHouseId !== p.playerId;

      const primaryRole = p.roles[0] ? state.ir.roles[p.roles[0]] : undefined;
      const accent = primaryRole?.color ?? '#64748b';
      const roleIcons = p.roles
        .map((rId) => state.ir.roles[rId]?.icon ?? '🎭')
        .join(' ');
      const roleText =
        p.roles.length > 0 ? p.roles.join(' + ') : 'Ohne Rolle';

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
          ? '#f59e0b'
          : isDelegated
            ? '#e879f9'
            : isAnchor
              ? '#22d3ee'
              : isActiveActor
                ? '#fbbf24'
                : isSetupSelected
                  ? '#38bdf8'
                  : isTargetAllowed && activePrompt
                    ? '#22c55e'
                    : accent;
      const ringWidth =
        isInspected || isTargetSelected || isSetupSelected || isActiveActor || isDelegated || isAnchor
          ? 3.8
          : 2.2;
      const houseDash = isHouseEmpty ? 'stroke-dasharray="5 4"' : '';

      const glowHalo = isInspected
        ? `<circle r="50" fill="none" stroke="#38bdf8" stroke-width="2.6" class="glow-pulse" />`
        : isActiveActor
          ? `<circle r="50" fill="none" stroke="#fbbf24" stroke-width="2.5" stroke-opacity="0.7" class="glow-pulse" />`
          : isDelegated
            ? `<circle r="50" fill="none" stroke="#e879f9" stroke-width="2.8" stroke-dasharray="5 3" class="glow-pulse" />`
            : isAnchor
              ? `<circle r="50" fill="none" stroke="#22d3ee" stroke-width="2.5" stroke-dasharray="4 4" class="glow-pulse" />`
              : '';

      const guestChips = p.guestsInOwnHouse
        .map((guestId, gIdx) => {
          const gx = -38 + gIdx * 76;
          const gy = 52;
          return `
            <g transform="translate(${gx}, ${gy})">
              <rect x="-34" y="-10" width="68" height="20" rx="10" fill="#3b0764" stroke="#f472b6" stroke-width="1.2"/>
              <text x="0" y="3.5" text-anchor="middle" fill="#fbcfe8" font-size="10.5" font-weight="600">🛏️ ${escapeXml(guestId)}</text>
            </g>
          `;
        })
        .join('');

      const emptyTag = isHouseEmpty
        ? `<g transform="translate(0, 52)"><rect x="-26" y="-9" width="52" height="18" rx="9" fill="#1e293b" stroke="#64748b" stroke-width="1"/><text x="0" y="3" text-anchor="middle" fill="#94a3b8" font-size="9.5">leer</text></g>`
        : '';

      return `
        <g class="seat-node ${!p.alive ? 'is-dead' : ''} ${isDimmed ? 'is-dimmed' : ''}"
           data-player-id="${escapeXml(p.playerId)}"
           transform="translate(${pt.x}, ${pt.y})"
           style="cursor: pointer;">
          ${glowHalo}
          <circle r="42" fill="#0f172a" fill-opacity="0.94" stroke="${ringStroke}" stroke-width="${ringWidth}" ${houseDash} />
          <circle r="36" fill="${p.alive ? '#1e293b' : '#18181b'}" opacity="${p.alive ? '0.92' : '0.65'}" />
          <text x="0" y="-15" text-anchor="middle" fill="#cbd5e1" font-size="11" font-weight="600">#${idx + 1} ${escapeXml(roleIcons || '')}</text>
          <text x="0" y="3" text-anchor="middle" fill="${p.alive ? '#f8fafc' : '#94a3b8'}" font-size="13" font-weight="700" ${!p.alive ? 'text-decoration="line-through"' : ''}>${escapeXml(p.name)}</text>
          <text x="0" y="18" text-anchor="middle" fill="${accent}" font-size="8.8" font-weight="500">${escapeXml(roleText.slice(0, 15))}</text>
          ${
            statusBadges.length > 0
              ? `<text x="29" y="-26" text-anchor="middle" font-size="12.5">${statusBadges.join('')}</text>`
              : ''
          }
          <g class="seat-inspect-btn" data-inspect-id="${escapeXml(p.playerId)}" transform="translate(-30, -30)" style="cursor: zoom-in;">
            <circle r="11" fill="#1e293b" stroke="#475569" stroke-width="1.2"/>
            <text x="0" y="3.5" text-anchor="middle" fill="#cbd5e1" font-size="10">🔍</text>
          </g>
          ${guestChips || emptyTag}
        </g>
      `;
    })
    .join('');

  const markerDefs = Object.entries(EDGE_COLOR)
    .map(
      ([cat, color]) => `
      <marker id="arrow-${cat}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="${color}" />
      </marker>`,
    )
    .join('');

  container.innerHTML = `
    <div class="circle-wrap">
      <svg class="circle-svg" viewBox="0 0 760 640" role="img" aria-label="Stuhlkreis Sitzordnung">
        <defs>
          ${markerDefs}
        </defs>
        <ellipse cx="380" cy="320" rx="258" ry="224" fill="none" stroke="#334155" stroke-width="1.5" stroke-dasharray="4 6" />
        <g class="circle-center">
          <circle cx="380" cy="320" r="90" fill="#0f172a" fill-opacity="0.88" stroke="#334155" stroke-width="1.5" />
          <text x="380" y="308" text-anchor="middle" fill="#f8fafc" font-size="15.5" font-weight="700">${escapeXml(centerTitle)}</text>
          <text x="380" y="330" text-anchor="middle" fill="#94a3b8" font-size="11.5">${escapeXml(centerSub)}</text>
          ${
            spatialMode !== 'none' && !spotlight
              ? `<text x="380" y="352" text-anchor="middle" fill="#22d3ee" font-size="10.5">${
                  spatialMode === 'move_self' || spatialMode === 'move_designated'
                    ? '✋ Leuchtende Person aufs Zielhaus ziehen'
                    : '✋ Haus zur leuchtenden Party ziehen'
                }</text>`
              : ''
          }
        </g>
        ${edgesMarkup}
        ${nodesMarkup}
      </svg>
      <div class="circle-legend">
        <span><i class="dot" style="background:#10b981"></i>Drogen</span>
        <span><i class="dot" style="background:#f472b6"></i>Besuch/Pull</span>
        <span><i class="dot" style="background:#ef4444"></i>Angriff</span>
        <span><i class="dot" style="background:#22c55e"></i>Schutz/Heilung</span>
        <span><i class="dot" style="background:#818cf8"></i>Prüfung</span>
        <span><i class="dot" style="background:#fbbf24"></i>Aktiv</span>
        <span><i class="dot" style="background:#e879f9"></i>Designiert</span>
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

  let draggingId: string | null = null;
  let dragStart: Point | null = null;
  let movedEnough = false;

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
      const slotId = ev.dataTransfer?.getData('text/stuhlkreis-slot');
      if (slotId) {
        cb.onDropSlotOnPlayer(playerId, slotId);
      }
    });

    node.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      draggingId = playerId;
      dragStart = { x: ev.clientX, y: ev.clientY };
      movedEnough = false;
    });
  });

  const handlePointerMove = (ev: PointerEvent): void => {
    if (!draggingId || !dragStart) return;
    if (Math.hypot(ev.clientX - dragStart.x, ev.clientY - dragStart.y) > 12) {
      movedEnough = true;
    }
  };

  const handlePointerUp = (ev: PointerEvent): void => {
    if (!draggingId) return;
    const sourceId = draggingId;
    const wasDrag = movedEnough;
    draggingId = null;
    dragStart = null;
    movedEnough = false;

    const el = document.elementFromPoint(ev.clientX, ev.clientY);
    const targetNode = el?.closest<SVGGElement>('.seat-node');
    const targetId = targetNode?.dataset.playerId ?? null;

    if (wasDrag && targetId && targetId !== sourceId) {
      if (isSetup) {
        cb.onSwapSeats(sourceId, targetId);
        return;
      }
      if (spatialMode === 'move_self' || spatialMode === 'move_designated') {
        const expectedSubject = activePrompt?.subjectPlayerId;
        if (sourceId === expectedSubject && allowedSet.has(targetId)) {
          cb.onSpatialDrop(targetId, true);
        }
        return;
      }
      if (spatialMode === 'pull_to_self' || spatialMode === 'pull_to_designated') {
        if (targetId === anchorHouseId && allowedSet.has(sourceId)) {
          cb.onSpatialDrop(sourceId, false);
        }
        return;
      }
    } else if (!wasDrag) {
      cb.onSelectPlayer(sourceId);
    }
  };

  svg.addEventListener('pointermove', handlePointerMove);
  window.addEventListener('pointerup', handlePointerUp, { once: true });
}
