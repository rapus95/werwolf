import { formatEmitsSummary, getAuraStructForPlayer } from '../engine/datalog.ts';
import { dispatchMethod } from '../engine/dispatch.ts';
import type { ScheduledPrompt } from '../engine/types.ts';
import {
  canRemoveSeatInGame,
  getPlayerDisplayName,
  willJunkieHavePrompts,
  type DmView,
  type SetupStep,
  type StoreState,
} from '../store/gameStore.ts';
import { computeAliveFactionSummary, renderRoleInfoBox } from './roleInfo.ts';

export type ActionBarCallbacks = {
  readonly onSetDmView: (view: DmView) => void;
  readonly onSetSetupStep: (step: SetupStep) => void;
  readonly onAddRoleFromCatalog: (roleId: string) => void;
  readonly onIncrementSlot: (slotId: string) => void;
  readonly onDecrementSlot: (slotId: string) => void;
  readonly onMergeDeckSlots: (sourceSlotId: string, targetSlotId: string) => void;
  readonly onMergeRoleIntoSlot: (roleId: string, slotId: string) => void;
  readonly onReorderDeckSlot: (
    fromSlotId: string,
    toSlotId: string,
    position?: 'before' | 'after',
  ) => void;
  readonly onMoveDeckSlot: (slotId: string, delta: -1 | 1) => void;
  readonly onToggleCallDeadRoles: () => void;
  readonly onToggleSinkInactive: () => void;
  readonly onLoadFreiburgDeck: () => void;
  readonly onClearDeck: () => void;
  readonly onOpenDslTab: () => void;
  readonly onAddSeat: () => void;
  readonly onRemoveLastSeat: () => void;
  readonly onMatchSeatsToDeck: () => void;
  readonly onRenamePlayer: (playerId: string, name: string) => void;
  readonly onResetSeatsToCircle: () => void;
  readonly onUngroupSeatGroup: (groupId: string) => void;
  readonly onAddPlayer: (name: string) => void;
  readonly onRemovePlayer: (playerId: string) => void;
  readonly onReorderSeat: (
    fromPlayerId: string,
    toPlayerId: string,
    position?: 'before' | 'after',
  ) => void;
  readonly onClearSeats: () => void;
  readonly onSelectSetupPlayer: (playerId: string) => void;
  readonly onAssignSlotToPlayer: (playerId: string, slotId: string) => void;
  readonly onRemoveRole: (playerId: string, roleId: string) => void;
  readonly onLoadPreset: () => void;
  readonly onResetGame: () => void;
  readonly onClearAllTable: () => void;
  readonly onUndoLayout: () => void;
  readonly onStartGame: () => void;
  readonly onAdvancePhase: () => void;
  readonly onAdvanceToVote: () => void;
  readonly onUndo: () => void;
  readonly onSelectPrompt: (promptKey: string) => void;
  readonly onClearCompletedPrompt: (promptKey: string) => void;
  readonly onToggleTarget: (targetId: string, maxTargets: number) => void;
  readonly onCommitPrompt: () => void;
  readonly onSkipPrompt: () => void;
  readonly onToggleLynch: (targetId: string) => void;
  readonly onCommitLynch: () => void;
  readonly onSkipLynch: () => void;
  readonly onInspectPlayer: (playerId: string) => void;
  readonly onSetInfoRole: (roleId: string | null) => void;
  readonly dayTimer: {
    readonly remainingSec: number;
    readonly running: boolean;
    readonly onSet: (sec: number) => void;
    readonly onToggle: () => void;
    readonly onReset: () => void;
  };
};

function formatTimerClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem.toString().padStart(2, '0')}`;
}

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderActionBar(
  container: HTMLElement,
  state: StoreState,
  activePrompt: ScheduledPrompt | null,
  cb: ActionBarCallbacks,
): void {
  const { currentPhase, players, latestReport, voteQuota, lynchesUsedToday, morningAnnouncements } =
    state.evaluation;
  const hasStarted = currentPhase.day > 0;

  if (state.activeView !== 'play') {
    const selectedPlayer =
      players.find((p) => p.playerId === state.selectedSetupPlayerId) ?? null;
    const diagCount = state.ir.errors.length + state.ir.ambiguities.length;
    const totalDeckCards = state.setupDeck.reduce((sum, s) => sum + s.count, 0);
    const revealSet = new Set(state.ir.wakeOrder.revealOnly);
    const activeDeckSlots = state.setupDeck.filter((s) => s.count > 0);
    const inactiveDeckSlots = state.setupDeck.filter((s) => s.count === 0);
    const canStartGame =
      players.length >= 2 &&
      diagCount === 0 &&
      (totalDeckCards > 0 || players.some((p) => p.roles.length > 0));
    const multiSofas = state.roomLayout.groups.filter((g) => g.seatIds.length >= 2);
    const sofaNumberByPlayer = new Map<string, number>();
    multiSofas.forEach((g, idx) => {
      for (const sId of g.seatIds) {
        sofaNumberByPlayer.set(sId, idx + 1);
      }
    });
    const selectedGroup = state.selectedGroupId
      ? multiSofas.find((g) => g.id === state.selectedGroupId) ?? null
      : null;

    const renderDeckRow = (slot: StoreState['setupDeck'][number], activeNum: number | null): string => {
      const icons = slot.roles.map((rId) => state.ir.roles[rId]?.icon ?? '🎭').join('');
      const label = slot.roles.join(' + ');
      const firstRole = slot.roles[0] ?? '';
      const firstColor = state.ir.roles[firstRole]?.color ?? '#64748b';
      const isPureReveal = slot.roles.every((r) => revealSet.has(r));
      const isInactive = slot.count === 0;
      const isInfoOpen = state.infoRoleId === firstRole;
      return `
        <div class="deck-row ${isInactive ? 'is-inactive' : 'is-active'} ${isPureReveal ? 'is-reveal-only' : ''}"
             style="--chip-color:${esc(firstColor)}"
             data-deck-slot="${esc(slot.id)}"
             data-slot-label="${esc(label)}">
          <span class="drag-handle" data-drag-handle="${esc(slot.id)}" aria-label="Ziehen zum Sortieren oder Mergen">☰</span>
          <span class="deck-row-idx">${activeNum !== null ? `${activeNum}.` : '·'}</span>
          <span class="deck-icon">${esc(icons)}</span>
          <span class="deck-row-name" title="${esc(label)}">
            ${esc(label)}
            ${isPureReveal ? '<small class="reveal-tag">👁️ N1</small>' : ''}
          </span>
          <span class="deck-count ${isInactive ? 'is-zero' : ''}">${slot.count}×</span>
          <button type="button"
                  class="btn-mini deck-info-btn ${isInfoOpen ? 'is-active' : ''}"
                  data-role-info="${esc(firstRole)}"
                  title="Rollen-Info &amp; Drogen-Regel">?</button>
        </div>
        ${isInfoOpen ? renderRoleInfoBox(state.ir, firstRole) : ''}`;
    };

    const orderedListHtml = state.sinkInactiveRoles
      ? [
          ...activeDeckSlots.map((slot, idx) => renderDeckRow(slot, idx + 1)),
          activeDeckSlots.length > 0 && inactiveDeckSlots.length > 0
            ? '<div class="deck-divider">Nicht im Deck (0×)</div>'
            : '',
          ...inactiveDeckSlots.map((slot) => renderDeckRow(slot, null)),
        ].join('')
      : (() => {
          let activeCounter = 0;
          return state.setupDeck
            .map((slot) => {
              const num = slot.count > 0 ? ++activeCounter : null;
              return renderDeckRow(slot, num);
            })
            .join('');
        })();

    container.innerHTML = `
      <div class="panel-stack">
        ${
          state.activeView === 'deck'
            ? `
          <section class="card">
            <div class="card-head">
              <h2>Rollen &amp; Reihenfolge (${totalDeckCards}${players.length > 0 ? ` / ${players.length} Plätze` : ' Karten'})</h2>
              <button type="button"
                      class="badge-btn ${diagCount === 0 ? 'badge-ok' : 'badge-err'}"
                      id="conflicts-pill-btn"
                      title="Statische Prüfung der .werwolf-DSL (Typ-Hierarchie &amp; Multiple-Dispatch-Ambiguitäten). Tippen zum Öffnen.">
                ${diagCount === 0 ? '✓ 0 Konflikte' : `⚠ ${diagCount} Konflikte`}
              </button>
            </div>
            ${
              players.length > 0
                ? `<div class="deck-match-bar ${totalDeckCards === players.length ? 'is-match' : ''}">
                    ${
                      totalDeckCards === players.length
                        ? `✓ Passend zum Sitzplan (${totalDeckCards}/${players.length} Plätze)`
                        : `Sitzplan: <strong>${players.length} Plätze</strong> · Gewählt: <strong>${totalDeckCards} Karten</strong>`
                    }
                  </div>`
                : ''
            }
            <div class="btn-row">
              <button type="button" class="btn btn-secondary btn-sm" id="load-freiburg-deck-btn">Freiburg-Deck</button>
            </div>
            <div class="toggle-group">
              <label class="toggle-row">
                <input type="checkbox" id="call-dead-roles-chk" ${state.callDeadRoles ? 'checked' : ''} />
                <span>Tote Rollen weiter zum Schein aufrufen</span>
              </label>
              <label class="toggle-row">
                <input type="checkbox" id="sink-inactive-chk" ${state.sinkInactiveRoles ? 'checked' : ''} />
                <span>Inaktive Rollen (0×) nach unten schieben</span>
              </label>
            </div>
            <p class="muted small">Tippen / → <strong>+1</strong> · ← <strong>−1</strong> · <strong>☰ Ziehen</strong>: Rand = Sortieren, Mitte = Kombi mergen · <strong>?</strong> = Regeln</p>
            <div class="deck-vertical-list" id="deck-vertical-list">
              ${orderedListHtml}
            </div>
          </section>

          <div class="danger-footer">
            <button type="button" class="btn btn-ghost btn-sm danger-link-btn" id="clear-deck-btn" ${totalDeckCards === 0 ? 'disabled' : ''}>🗑️ Deck leeren (alle auf 0×)</button>
          </div>
          `
            : `
          <section class="card">
            <div class="card-head">
              <h2>Sitzplan (${players.length} Plätze)</h2>
              <span class="muted small">${totalDeckCards} Karten im Deck</span>
            </div>

            <div class="seat-counter-bar">
              <button type="button"
                      class="btn btn-secondary counter-btn"
                      id="dec-seat-btn"
                      aria-label="Letzten Platz entfernen"
                      ${players.length === 0 || hasStarted ? 'disabled' : ''}>−</button>
              <div class="counter-readout">
                <strong>${players.length}</strong> Plätze
                ${totalDeckCards > 0 ? `<span class="muted small">(${totalDeckCards} Karten)</span>` : ''}
              </div>
              <button type="button"
                      class="btn btn-primary counter-btn"
                      id="inc-seat-btn"
                      aria-label="Neuen Platz hinzufügen">+</button>
            </div>

            <div class="seat-util-row">
              <button type="button"
                      class="btn btn-secondary btn-sm"
                      id="layout-undo-btn"
                      ${state.layoutUndoStack.length === 0 ? 'disabled' : ''}>↩ Layout Undo</button>
              <button type="button"
                      class="btn btn-secondary btn-sm"
                      id="reset-seats-circle-btn"
                      ${players.length === 0 ? 'disabled' : ''}>↺ Als Kreis</button>
              ${
                !hasStarted && totalDeckCards > 0
                  ? `<button type="button"
                             class="btn btn-secondary btn-sm"
                             id="match-deck-seats-btn"
                             ${players.length === totalDeckCards ? 'disabled' : ''}>= Deck (${totalDeckCards})</button>`
                  : ''
              }
            </div>

            ${
              selectedGroup
                ? `<div class="furniture-selected-bar">
                    <span class="muted small">🛋️ <strong>${selectedGroup.seatIds.length}er-Sofa</strong> (${esc(selectedGroup.seatIds.map((id) => getPlayerDisplayName(players, id)).join(', '))} · ${selectedGroup.rotation}°)</span>
                    <div class="btn-row-compact">
                      <button type="button" class="btn btn-danger btn-sm" id="ungroup-btn">↺ Auflösen</button>
                    </div>
                  </div>`
                : selectedPlayer
                  ? `<form class="seat-quick-name-bar" id="quick-name-form">
                      <span class="seat-row-idx">#${players.findIndex((pl) => pl.playerId === selectedPlayer.playerId) + 1}</span>
                      <input type="text"
                             id="quick-seat-name-input"
                             class="seat-name-input"
                             value="${esc(selectedPlayer.name)}"
                             placeholder="Name für Platz #${players.findIndex((pl) => pl.playerId === selectedPlayer.playerId) + 1}…"
                             autocomplete="off" />
                      <button type="submit" class="btn btn-primary btn-sm">✓</button>
                      <button type="button" class="btn btn-ghost btn-sm" id="quick-name-close-btn">✕</button>
                    </form>`
                  : ''
            }

            <p class="muted small">
              Sitz auf Sitz ziehen = <strong>Sofa</strong> · Aus Sofa rausziehen = schrumpft · Rahmen ziehen = verschieben · <strong>↻-Griff</strong> = drehen.
            </p>
            ${
              players.length > 0
                ? `<div class="seat-order-list" id="seat-order-list">
                    ${players
                      .map((p, idx) => {
                        const sofaNum = sofaNumberByPlayer.get(p.playerId);
                        const removable = canRemoveSeatInGame(state, p.playerId);
                        return `
                      <div class="seat-row ${selectedPlayer?.playerId === p.playerId ? 'is-active' : ''}"
                           data-seat-player="${esc(p.playerId)}"
                           data-seat-label="${esc(getPlayerDisplayName(players, p.playerId))}">
                        <span class="drag-handle" data-seat-drag-handle="${esc(p.playerId)}" aria-label="Sitzplatz verschieben">☰</span>
                        <span class="seat-row-idx">#${idx + 1}</span>
                        ${sofaNum ? `<span class="sofa-badge" title="Sofa ${sofaNum}">🛋️${sofaNum}</span>` : ''}
                        <input type="text"
                               class="seat-name-input"
                               value="${esc(p.name)}"
                               placeholder="Name (optional)…"
                               data-rename-player="${esc(p.playerId)}"
                               autocomplete="off" />
                        <button type="button"
                                class="pill-x"
                                data-remove-player="${esc(p.playerId)}"
                                title="${removable ? 'Platz entfernen' : 'Bereits im Spiel verwendet'}"
                                ${removable ? '' : 'disabled'}>×</button>
                      </div>`;
                      })
                      .join('')}
                  </div>`
                : '<p class="muted">Tippe oben auf <strong>+</strong>, um Plätze für die Runde anzulegen.</p>'
            }
          </section>

          <div class="danger-footer">
            <button type="button"
                    class="btn btn-ghost btn-sm danger-link-btn"
                    id="clear-all-btn"
                    ${players.length === 0 && state.log.length === 0 ? 'disabled' : ''}>
              🗑️ Alles löschen (Sitzplan &amp; Runde)
            </button>
          </div>
          `
        }
      </div>
    `;

    void canStartGame;
    container.querySelector('#conflicts-pill-btn')?.addEventListener('click', cb.onOpenDslTab);
    container.querySelector('#load-freiburg-deck-btn')?.addEventListener('click', cb.onLoadFreiburgDeck);
    container.querySelector('#clear-deck-btn')?.addEventListener('click', cb.onClearDeck);
    container.querySelector('#inc-seat-btn')?.addEventListener('click', cb.onAddSeat);
    container.querySelector('#dec-seat-btn')?.addEventListener('click', cb.onRemoveLastSeat);
    container.querySelector('#match-deck-seats-btn')?.addEventListener('click', cb.onMatchSeatsToDeck);
    container.querySelector('#layout-undo-btn')?.addEventListener('click', cb.onUndoLayout);
    container.querySelector('#clear-all-btn')?.addEventListener('click', cb.onClearAllTable);
    container.querySelector('#reset-seats-circle-btn')?.addEventListener('click', cb.onResetSeatsToCircle);
    container.querySelector('#ungroup-btn')?.addEventListener('click', () => {
      if (selectedGroup) cb.onUngroupSeatGroup(selectedGroup.id);
    });
    const quickForm = container.querySelector<HTMLFormElement>('#quick-name-form');
    const quickInput = container.querySelector<HTMLInputElement>('#quick-seat-name-input');
    quickForm?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (selectedPlayer && quickInput) {
        cb.onRenamePlayer(selectedPlayer.playerId, quickInput.value);
      }
    });
    container.querySelector('#quick-name-close-btn')?.addEventListener('click', () => {
      cb.onSelectSetupPlayer('');
    });
    container.querySelectorAll<HTMLElement>('[data-role-info]').forEach((btn) => {
      btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const rId = btn.dataset.roleInfo;
        if (rId) cb.onSetInfoRole(rId);
      });
    });
    container.querySelector('[data-close-role-info]')?.addEventListener('click', () => {
      cb.onSetInfoRole(null);
    });
    container.querySelector('#call-dead-roles-chk')?.addEventListener('change', cb.onToggleCallDeadRoles);
    container.querySelector('#sink-inactive-chk')?.addEventListener('change', cb.onToggleSinkInactive);

    // 1. Handle Drag: Reorder (top/bottom edge) + Kombi-Merge (center zone) + Smooth Edge Auto-Scroll
    container.querySelectorAll<HTMLElement>('[data-drag-handle]').forEach((handle) => {
      const sourceSlotId = handle.dataset.dragHandle;
      if (!sourceSlotId) return;

      handle.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0) return;
        downEv.preventDefault();
        downEv.stopPropagation();

        const sourceRow = handle.closest<HTMLElement>('[data-deck-slot]');
        const sourceLabel = sourceRow?.dataset.slotLabel ?? sourceSlotId;
        sourceRow?.classList.add('is-dragging');

        document.querySelectorAll('.drag-ghost').forEach((el) => el.remove());
        const ghost = document.createElement('div');
        ghost.className = 'drag-ghost';
        ghost.textContent = `☰ ${sourceLabel}`;
        ghost.style.left = `${downEv.clientX}px`;
        ghost.style.top = `${downEv.clientY}px`;
        document.body.appendChild(ghost);

        let active = true;
        let lastX = downEv.clientX;
        let lastY = downEv.clientY;
        let dropTargetId: string | null = null;
        let dropMode: 'before' | 'after' | 'merge' | null = null;
        let rafId = 0;

        const clearDropMarks = (): void => {
          container.querySelectorAll<HTMLElement>('[data-deck-slot]').forEach((r) => {
            r.classList.remove('drop-before', 'drop-after', 'drop-merge');
          });
        };

        const updateDropTarget = (clientX: number, clientY: number): void => {
          clearDropMarks();
          const el = document.elementFromPoint(clientX, clientY);
          const targetRow = el?.closest<HTMLElement>('[data-deck-slot]');
          const targetId = targetRow?.dataset.deckSlot ?? null;

          if (!targetRow || !targetId || targetId === sourceSlotId) {
            dropTargetId = null;
            dropMode = null;
            ghost.textContent = `☰ ${sourceLabel}`;
            ghost.classList.remove('is-merge');
            return;
          }

          const rect = targetRow.getBoundingClientRect();
          const relY = (clientY - rect.top) / Math.max(rect.height, 1);
          const targetLabel = targetRow.dataset.slotLabel ?? targetId;
          dropTargetId = targetId;

          if (relY < 0.28) {
            dropMode = 'before';
            targetRow.classList.add('drop-before');
            ghost.textContent = `↑ Vor ${targetLabel}`;
            ghost.classList.remove('is-merge');
          } else if (relY > 0.72) {
            dropMode = 'after';
            targetRow.classList.add('drop-after');
            ghost.textContent = `↓ Nach ${targetLabel}`;
            ghost.classList.remove('is-merge');
          } else {
            dropMode = 'merge';
            targetRow.classList.add('drop-merge');
            ghost.textContent = `⊕ Kombi: ${targetLabel} + ${sourceLabel}`;
            ghost.classList.add('is-merge');
          }
        };

        const tickEdgeScroll = (): void => {
          if (!active) return;
          const margin = 76;
          if (lastY < margin) {
            const step = Math.max(4, Math.round((margin - lastY) / 4));
            window.scrollBy(0, -step);
            updateDropTarget(lastX, lastY);
          } else if (lastY > window.innerHeight - margin) {
            const step = Math.max(4, Math.round((lastY - (window.innerHeight - margin)) / 4));
            window.scrollBy(0, step);
            updateDropTarget(lastX, lastY);
          }
          rafId = requestAnimationFrame(tickEdgeScroll);
        };

        const cleanupDrag = (): void => {
          active = false;
          cancelAnimationFrame(rafId);
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          sourceRow?.classList.remove('is-dragging');
          clearDropMarks();
          ghost.remove();
        };

        const onMove = (moveEv: PointerEvent): void => {
          if (!active) return;
          lastX = moveEv.clientX;
          lastY = moveEv.clientY;
          ghost.style.left = `${lastX}px`;
          ghost.style.top = `${lastY}px`;
          updateDropTarget(lastX, lastY);
        };

        const onUp = (upEv: PointerEvent): void => {
          if (!active) return;
          updateDropTarget(upEv.clientX, upEv.clientY);
          const finalTarget = dropTargetId;
          const finalMode = dropMode;
          cleanupDrag();

          if (finalTarget && finalMode === 'merge') {
            cb.onMergeDeckSlots(sourceSlotId, finalTarget);
          } else if (finalTarget && (finalMode === 'before' || finalMode === 'after')) {
            cb.onReorderDeckSlot(sourceSlotId, finalTarget, finalMode);
          }
        };

        const onCancel = (): void => {
          cleanupDrag();
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        rafId = requestAnimationFrame(tickEdgeScroll);
      });
    });

    // 2. Unified vertical Deck rows: Tap = +1, Swipe Right = +1, Swipe Left = -1 (vertical scroll yields cleanly!)
    container.querySelectorAll<HTMLElement>('[data-deck-slot]').forEach((row) => {
      const slotId = row.dataset.deckSlot;
      if (!slotId) return;

      let startX = 0;
      let startY = 0;
      let swiping = false;
      let abortedForScroll = false;
      let active = false;

      row.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        if ((ev.target as HTMLElement)?.closest('[data-drag-handle], [data-role-info]')) return;
        active = true;
        swiping = false;
        abortedForScroll = false;
        startX = ev.clientX;
        startY = ev.clientY;
      });

      row.addEventListener('pointermove', (ev) => {
        if (!active || abortedForScroll) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if (!swiping) {
          if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
            abortedForScroll = true;
            return;
          }
          if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
            swiping = true;
            try {
              row.setPointerCapture(ev.pointerId);
            } catch {
              // ignore pointer capture unavailability
            }
          }
        }

        if (swiping) {
          row.style.transform = `translateX(${dx * 0.4}px)`;
          row.classList.toggle('swipe-plus', dx > 28);
          row.classList.toggle('swipe-minus', dx < -28);
        }
      });

      row.addEventListener('pointerup', (ev) => {
        if (!active) return;
        active = false;
        const wasSwiping = swiping;
        const wasAborted = abortedForScroll;
        swiping = false;
        abortedForScroll = false;
        row.style.transform = '';
        row.classList.remove('swipe-plus', 'swipe-minus');

        if (wasAborted) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if (wasSwiping) {
          if (dx > 36) cb.onIncrementSlot(slotId);
          else if (dx < -36) cb.onDecrementSlot(slotId);
        } else if (Math.hypot(dx, dy) < 10) {
          cb.onIncrementSlot(slotId);
        }
      });

      row.addEventListener('pointercancel', () => {
        active = false;
        swiping = false;
        abortedForScroll = false;
        row.style.transform = '';
        row.classList.remove('swipe-plus', 'swipe-minus');
      });
    });

    container.querySelectorAll<HTMLInputElement>('[data-rename-player]').forEach((inp, idx, all) => {
      const pId = inp.dataset.renamePlayer;
      if (!pId) return;
      inp.addEventListener('click', (ev) => ev.stopPropagation());
      inp.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      inp.addEventListener('change', () => {
        cb.onRenamePlayer(pId, inp.value);
      });
      inp.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          const next = all[idx + 1];
          if (next) {
            next.focus();
          } else {
            inp.blur();
          }
          cb.onRenamePlayer(pId, inp.value);
        }
      });
    });

    container.querySelectorAll<HTMLElement>('[data-remove-player]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const id = btn.dataset.removePlayer;
        if (id) cb.onRemovePlayer(id);
      });
    });

    // 3. Seat list drag handle reorder (Phase 2)
    container.querySelectorAll<HTMLElement>('[data-seat-drag-handle]').forEach((handle) => {
      const sourceId = handle.dataset.seatDragHandle;
      if (!sourceId) return;

      handle.addEventListener('pointerdown', (downEv) => {
        if (downEv.button !== 0) return;
        downEv.preventDefault();
        downEv.stopPropagation();

        const sourceRow = handle.closest<HTMLElement>('[data-seat-player]');
        const sourceLabel = sourceRow?.dataset.seatLabel ?? sourceId;
        sourceRow?.classList.add('is-dragging');

        document.querySelectorAll('.drag-ghost').forEach((el) => el.remove());
        const ghost = document.createElement('div');
        ghost.className = 'drag-ghost';
        ghost.textContent = `☰ ${sourceLabel}`;
        ghost.style.left = `${downEv.clientX}px`;
        ghost.style.top = `${downEv.clientY}px`;
        document.body.appendChild(ghost);

        let active = true;
        let lastX = downEv.clientX;
        let lastY = downEv.clientY;
        let dropTargetId: string | null = null;
        let dropMode: 'before' | 'after' | null = null;
        let rafId = 0;

        const clearMarks = (): void => {
          container.querySelectorAll<HTMLElement>('[data-seat-player]').forEach((r) => {
            r.classList.remove('drop-before', 'drop-after');
          });
        };

        const updateDropTarget = (clientX: number, clientY: number): void => {
          clearMarks();
          const el = document.elementFromPoint(clientX, clientY);
          const targetRow = el?.closest<HTMLElement>('[data-seat-player]');
          const targetId = targetRow?.dataset.seatPlayer ?? null;

          if (!targetRow || !targetId || targetId === sourceId) {
            dropTargetId = null;
            dropMode = null;
            ghost.textContent = `☰ ${sourceLabel}`;
            return;
          }

          const rect = targetRow.getBoundingClientRect();
          const relY = (clientY - rect.top) / Math.max(rect.height, 1);
          const targetLabel = targetRow.dataset.seatLabel ?? targetId;
          dropTargetId = targetId;

          if (relY < 0.5) {
            dropMode = 'before';
            targetRow.classList.add('drop-before');
            ghost.textContent = `↑ Vor ${targetLabel}`;
          } else {
            dropMode = 'after';
            targetRow.classList.add('drop-after');
            ghost.textContent = `↓ Nach ${targetLabel}`;
          }
        };

        const tickEdgeScroll = (): void => {
          if (!active) return;
          const margin = 76;
          if (lastY < margin) {
            window.scrollBy(0, -Math.max(4, Math.round((margin - lastY) / 4)));
            updateDropTarget(lastX, lastY);
          } else if (lastY > window.innerHeight - margin) {
            window.scrollBy(
              0,
              Math.max(4, Math.round((lastY - (window.innerHeight - margin)) / 4)),
            );
            updateDropTarget(lastX, lastY);
          }
          rafId = requestAnimationFrame(tickEdgeScroll);
        };

        const cleanup = (): void => {
          active = false;
          cancelAnimationFrame(rafId);
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onCancel);
          sourceRow?.classList.remove('is-dragging');
          clearMarks();
          ghost.remove();
        };

        const onMove = (moveEv: PointerEvent): void => {
          if (!active) return;
          lastX = moveEv.clientX;
          lastY = moveEv.clientY;
          ghost.style.left = `${lastX}px`;
          ghost.style.top = `${lastY}px`;
          updateDropTarget(lastX, lastY);
        };

        const onUp = (upEv: PointerEvent): void => {
          if (!active) return;
          updateDropTarget(upEv.clientX, upEv.clientY);
          const finalTarget = dropTargetId;
          const finalMode = dropMode;
          cleanup();
          if (finalTarget && finalMode) {
            cb.onReorderSeat(sourceId, finalTarget, finalMode);
          }
        };

        const onCancel = (): void => {
          cleanup();
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onCancel);
        rafId = requestAnimationFrame(tickEdgeScroll);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-seat-player]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.seatPlayer;
        if (id) cb.onSelectSetupPlayer(id);
      });
    });
    return;
  }

  // Play Mode UI
  const stageTextMap: Record<string, string> = {
    Night: `Nacht ${currentPhase.day}`,
    Junkie: `Junkie-Phase ${currentPhase.day}`,
    Dawn: `Morgengrauen ${currentPhase.day}`,
    Day: `Tag ${currentPhase.day}`,
    Vote: `Abstimmung ${currentPhase.day}`,
    PostVote: `Nach Abstimmung ${currentPhase.day}`,
  };

  const reportStageNames: Record<string, string> = {
    Night: 'Nacht',
    Junkie: 'Junkie',
    Dawn: 'Morgengrauen',
    Day: 'Tag',
    Vote: 'Abstimmung',
    PostVote: 'Nach Abstimmung',
  };

  const junkieHasPrompts = willJunkieHavePrompts(state);
  const nextLabelMap: Record<string, string> = {
    Night: junkieHasPrompts
      ? `Junkie-Phase ${currentPhase.day} starten →`
      : `Morgengrauen ${currentPhase.day} auswerten →`,
    Junkie: `Morgengrauen ${currentPhase.day} auswerten →`,
    Dawn: `Tag ${currentPhase.day} starten →`,
    Day: `Zur Abstimmung ${currentPhase.day} →`,
    Vote: `Ohne Hinrichtung weiter →`,
    PostVote: `Nacht ${currentPhase.day + 1} starten →`,
  };
  const hasDayPrompts = players.some(
    (p) =>
      p.alive &&
      p.roles.some((rId) => state.ir.roles[rId]?.prompts.some((pr) => pr.at.phase === 'day')),
  );

  const firstOpenIdx = state.scheduledPrompts.findIndex((p) => !p.completed);
  const openPromptsCount = state.scheduledPrompts.filter((p) => !p.completed).length;

  const promptsQueueHtml =
    state.scheduledPrompts.length > 0
      ? `<div class="queue-list">
          ${state.scheduledPrompts
            .map((sp, idx) => {
              const key = `${sp.promptId}:${sp.actorId}`;
              const isActive =
                activePrompt &&
                !activePrompt.reactive &&
                `${activePrompt.promptId}:${activePrompt.actorId}` === key;
              const isLocked =
                currentPhase.stage === 'Night' &&
                firstOpenIdx >= 0 &&
                idx > firstOpenIdx &&
                !sp.completed;

              const statusIcon = sp.completed
                ? sp.skipped
                  ? '⏭'
                  : '✓'
                : sp.isRoleAssign
                  ? '🎭'
                  : sp.isDeadBluff
                    ? '💀'
                    : sp.isRevealOnly
                      ? '👁️'
                      : '•';

              const titleText = sp.isRoleAssign
                ? sp.completed && sp.loggedTargetIds && sp.loggedTargetIds.length > 0
                  ? `${(sp.assignRoles ?? [sp.roleId]).join(' + ')} → ${sp.loggedTargetIds.map((id) => getPlayerDisplayName(players, id)).join(', ')}`
                  : `Zuweisen: ${(sp.assignRoles ?? [sp.roleId]).join(' + ')}`
                : `${sp.roleId}: ${
                    sp.isDeadBluff
                      ? 'tot'
                      : sp.isRevealOnly
                        ? `N1 (${sp.actorIds.map((id) => getPlayerDisplayName(players, id)).join(', ')})`
                        : sp.actorIds.length > 1
                          ? `Rudel (${sp.actorIds.map((id) => getPlayerDisplayName(players, id)).join(', ')})`
                          : getPlayerDisplayName(players, sp.actorId)
                  }`;

              return `
                <button type="button"
                        class="queue-item ${isActive ? 'is-active' : ''} ${sp.completed ? 'is-done' : ''} ${sp.isDeadBluff || sp.isRevealOnly ? 'is-bluff' : ''} ${isLocked ? 'is-locked' : ''}"
                        data-prompt-key="${esc(key)}"
                        ${isLocked ? 'disabled' : ''}>
                  <span class="q-status">${statusIcon}</span>
                  <span class="q-title">${esc(titleText)}</span>
                </button>`;
            })
            .join('')}
        </div>`
      : '';

  let activePromptHtml = '';
  if (activePrompt) {
    if (activePrompt.isRoleAssign) {
      const roles = activePrompt.assignRoles ?? [activePrompt.roleId];
      const primaryRole = roles[0] ?? activePrompt.roleId;
      const icons = roles.map((r) => state.ir.roles[r]?.icon ?? '🎭').join('');
      const slotLabel = roles.join(' + ');
      const minNeed = activePrompt.prompt.select.min;
      const max = activePrompt.prompt.select.max;
      const selectedCount = state.selectedTargetIds.length;
      const canCommit = selectedCount >= minNeed;
      const promptKey = `${activePrompt.promptId}:${activePrompt.actorId}`;
      const isEditingDone = activePrompt.completed;
      const missingCount = Math.max(0, max - selectedCount);

      activePromptHtml = `
        <section class="card prompt-card is-assign-card">
          <div class="card-head">
            <h3>🎭 Rolle zuweisen (Nacht 1)</h3>
            <div class="btn-row-compact">
              ${isEditingDone ? '<span class="badge">Bearbeitung</span>' : ''}
              <span class="badge">${esc(icons)} ${esc(slotLabel)} (${max}×)</span>
              <button type="button" class="btn-mini ${state.infoRoleId === primaryRole ? 'is-active' : ''}" data-role-info="${esc(primaryRole)}" title="Rollen-Info">?</button>
            </div>
          </div>
          ${state.infoRoleId === primaryRole ? renderRoleInfoBox(state.ir, primaryRole) : ''}
          <p class="prompt-label">Wer ist als <strong>${esc(slotLabel)}</strong> aufgewacht?</p>
          <p class="muted">Tippe ${max > 1 ? `1–${max}` : '1'} Platz/Plätze im Sitzplan oder unten an (${selectedCount}/${max} gewählt).</p>
          <div class="target-chips">
            ${activePrompt.allowedTargetIds
              .map((tId) => {
                const isSel = state.selectedTargetIds.includes(tId);
                const pIdx = players.findIndex((p) => p.playerId === tId);
                const pObj = players[pIdx];
                const trimmed = pObj?.name.trim() ?? '';
                const chipText = trimmed ? `#${pIdx + 1} ${trimmed}` : `#${pIdx + 1}`;
                return `<button type="button" class="target-chip ${isSel ? 'is-selected' : ''}" data-target-id="${esc(tId)}">${esc(chipText)}</button>`;
              })
              .join('')}
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary" id="commit-prompt-btn" ${!canCommit ? 'disabled' : ''}>
              ${
                isEditingDone
                  ? `✓ Ändern (${selectedCount}/${max})`
                  : max > 1 && selectedCount > 0 && missingCount > 0
                    ? `✓ Zuweisen (${selectedCount}/${max} · ${missingCount} nicht im Spiel)`
                    : `✓ Zuweisen (${selectedCount}/${max})`
              }
            </button>
            ${
              isEditingDone
                ? `<button type="button" class="btn btn-ghost" id="clear-prompt-btn" data-clear-prompt="${esc(promptKey)}">✕ Zurücksetzen</button>`
                : `<button type="button" class="btn btn-secondary" id="skip-prompt-btn">⏭ Nicht im Spiel</button>`
            }
          </div>
        </section>
      `;
    } else if (activePrompt.isDeadBluff || activePrompt.isRevealOnly) {
      activePromptHtml = `
        <section class="card prompt-card is-bluff-card">
          <div class="card-head">
            <h3>${activePrompt.isRevealOnly ? '👁️ Kennenlern-Aufruf (nur Nacht 1)' : '💀 Schein-Aufruf (Rolle tot)'}</h3>
            <div class="btn-row-compact">
              <span class="badge">${esc(activePrompt.roleId)}</span>
              <button type="button" class="btn-mini ${state.infoRoleId === activePrompt.roleId ? 'is-active' : ''}" data-role-info="${esc(activePrompt.roleId)}" title="Rollen-Info">?</button>
            </div>
          </div>
          ${state.infoRoleId === activePrompt.roleId ? renderRoleInfoBox(state.ir, activePrompt.roleId) : ''}
          <p class="prompt-label">${esc(activePrompt.prompt.label)}</p>
          ${activePrompt.dmHintText ? `<div class="dm-hint">💡 ${esc(activePrompt.dmHintText)}</div>` : ''}
          <button type="button" class="btn btn-secondary" id="commit-prompt-btn">
            ${activePrompt.isRevealOnly ? '✓ Gesehen / Weiter' : '✓ Weiter (Schein-Aufruf)'}
          </button>
        </section>
      `;
    } else {
      const firstEff = activePrompt.prompt.emits.find((e) => e.kind === 'effect');
      const mode = firstEff
        ? (state.ir.targetModes[firstEff.effectType] ?? 'ByHouse')
        : 'ByPlayer';
      const emitBadge = formatEmitsSummary(activePrompt.prompt.emits);
      const actorNames = activePrompt.actorIds
        .map((id) => getPlayerDisplayName(players, id))
        .join(', ');
      const min = activePrompt.prompt.select.min;
      const max = activePrompt.prompt.select.max;
      const canCommit = state.selectedTargetIds.length >= min;
      const promptKey = `${activePrompt.promptId}:${activePrompt.actorId}`;
      const isEditingDone = activePrompt.completed && !activePrompt.reactive;

      let liveHint = activePrompt.dmHintText;
      if (activePrompt.prompt.hint.kind === 'aura_inspect' && state.selectedTargetIds.length > 0) {
        const targetPlayer = players.find((p) => p.playerId === state.selectedTargetIds[0]);
        if (targetPlayer) {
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
            [activePrompt.prompt.hint.lens, aura],
            state.ir.rules,
            state.ir.types,
          );
          if (res.ok && res.outcome.kind === 'AuraSignal') {
            const tLabel = getPlayerDisplayName(players, targetPlayer.playerId);
            liveHint = `Aura-Ergebnis für ${tLabel}: ${res.outcome.label} (${res.outcome.reason})`;
          }
        }
      }

      activePromptHtml = `
        <section class="card prompt-card ${activePrompt.reactive ? 'is-reactive' : ''}">
          <div class="card-head">
            <h3>${activePrompt.reactive ? '⚡ Reaktive Aktion' : currentPhase.stage === 'Junkie' ? '💊 Junkie-Aktion' : 'Aktiver Schritt'}</h3>
            <div class="btn-row-compact">
              ${isEditingDone ? '<span class="badge">Bearbeitung</span>' : ''}
              <span class="badge">${esc(emitBadge)} · ${esc(mode)}</span>
              <button type="button" class="btn-mini ${state.infoRoleId === activePrompt.roleId ? 'is-active' : ''}" data-role-info="${esc(activePrompt.roleId)}" title="Rollen-Info &amp; Drogen-Regel">?</button>
            </div>
          </div>
          ${state.infoRoleId === activePrompt.roleId ? renderRoleInfoBox(state.ir, activePrompt.roleId) : ''}
          <p class="prompt-label">${esc(activePrompt.prompt.label)}</p>
          <p class="muted">
            Akteur: <strong>${esc(actorNames)}</strong>
            ${activePrompt.subjectPlayerId && activePrompt.subjectPlayerId !== activePrompt.actorId ? ` · Designierte: <strong>${esc(getPlayerDisplayName(players, activePrompt.subjectPlayerId))}</strong>` : ''}
            · Wahl: ${min}..${max}
          </p>
          ${
            liveHint
              ? `<div class="dm-hint">💡 ${esc(liveHint)}</div>`
              : ''
          }
          <div class="target-chips">
            ${activePrompt.allowedTargetIds
              .map((tId) => {
                const isSel = state.selectedTargetIds.includes(tId);
                return `<button type="button" class="target-chip ${isSel ? 'is-selected' : ''}" data-target-id="${esc(tId)}">${esc(getPlayerDisplayName(players, tId))}</button>`;
              })
              .join('')}
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary" id="commit-prompt-btn" ${!canCommit ? 'disabled' : ''}>
              ${isEditingDone ? `✓ Ändern (${state.selectedTargetIds.length}/${max})` : `✓ Bestätigen (${state.selectedTargetIds.length}/${max})`}
            </button>
            ${
              isEditingDone
                ? `<button type="button" class="btn btn-ghost" id="clear-prompt-btn" data-clear-prompt="${esc(promptKey)}">✕ Zurücksetzen</button>`
                : `<button type="button" class="btn btn-secondary" id="skip-prompt-btn">⏭ Überspringen</button>`
            }
          </div>
        </section>
      `;
    }
  } else if (currentPhase.stage === 'Vote') {
    const alivePlayers = players.filter((p) => p.alive);
    const quota = Math.max(1, voteQuota);
    const used = lynchesUsedToday;
    const turnNum = Math.min(quota, used + 1);
    activePromptHtml = `
      <section class="card prompt-card">
        <div class="card-head">
          <h3>⚖️ Dorf-Abstimmung (Tag ${currentPhase.day})</h3>
          <span class="badge ${quota > 1 ? 'badge-err' : ''}">Abstimmung ${turnNum}/${quota}${quota > 1 ? ' (Inquisitor-Drogen!)' : ''}</span>
        </div>
        <p class="muted">Wähle 1 Person zum Hängen${quota > 1 ? ` (Runde ${turnNum} von ${quota}; nach dem ${quota}. Urteil folgt PostVote)` : ' (löst anschließend Vampirbisse in PostVote aus)'}.</p>
        <div class="target-chips">
          ${alivePlayers
            .map((p) => {
              const isSel = state.selectedLynchIds.includes(p.playerId);
              const revealedPrince = p.tags.includes('Prinz-enthüllt');
              return `<button type="button" class="target-chip danger ${isSel ? 'is-selected' : ''}" data-lynch-id="${esc(p.playerId)}">🪓 ${esc(getPlayerDisplayName(players, p.playerId))}${revealedPrince ? ' 👑 (Prinz enthüllt)' : ''}</button>`;
            })
            .join('')}
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-danger" id="commit-lynch-btn" ${state.selectedLynchIds.length === 0 ? 'disabled' : ''}>
            ⚖️ Hängen bestätigen${quota > 1 ? ` (${turnNum}/${quota})` : ''}
          </button>
          <button type="button" class="btn btn-secondary" id="lynch-none-btn">Niemand wird gehängt${used > 0 ? ' (weiter)' : ''}</button>
        </div>
      </section>
    `;
  }

  const displayReport = (() => {
    const rep = latestReport;
    if (
      rep &&
      rep.at.stage === 'PostVote' &&
      rep.deaths.length === 0 &&
      rep.saved.length === 0 &&
      rep.emptyMisses.length === 0 &&
      rep.announcements.length === 0 &&
      rep.winAlerts.length === 0
    ) {
      const voteRep = [...state.evaluation.phaseReports]
        .reverse()
        .find((r) => r.at.day === currentPhase.day && r.at.stage === 'Vote');
      return voteRep ?? rep;
    }
    return rep;
  })();

  let reportHtml = '';
  const hasAnnouncements = morningAnnouncements.length > 0 && (currentPhase.stage === 'Dawn' || currentPhase.stage === 'Day');
  const repAnnouncements = displayReport?.announcements.map((a) => a.text) ?? [];
  const mergedAnnouncements = Array.from(
    new Set([...(hasAnnouncements ? morningAnnouncements : []), ...repAnnouncements]),
  );
  if (
    hasAnnouncements ||
    (displayReport &&
      (displayReport.deaths.length > 0 ||
        displayReport.saved.length > 0 ||
        displayReport.emptyMisses.length > 0 ||
        displayReport.announcements.length > 0 ||
        displayReport.winAlerts.length > 0))
  ) {
    const rep = displayReport;
    reportHtml = `
      <section class="card report-card">
        <div class="card-head">
          <h3>📜 Auswertung (${rep ? `${esc(reportStageNames[rep.at.stage] ?? rep.at.stage)} ${rep.at.day}` : `Tag ${currentPhase.day}`})</h3>
          <span class="muted">Antippen für Diagramm-Fokus</span>
        </div>
        ${
          mergedAnnouncements.length > 0
            ? `<div class="win-alerts">${mergedAnnouncements.map((a) => `<div class="dm-hint">📣 ${esc(a)}</div>`).join('')}</div>`
            : ''
        }
        ${
          rep && rep.winAlerts.length > 0
            ? `<div class="win-alerts">${rep.winAlerts.map((w) => `<div class="win-banner">🏆 ${esc(w.message)}</div>`).join('')}</div>`
            : ''
        }
        ${
          rep && rep.deaths.length > 0
            ? `<div class="report-group">
                <strong>Gestorben:</strong>
                <div class="report-pills">
                  ${rep.deaths
                    .map(
                      (d) => `<button type="button" class="report-pill dead" data-report-player="${esc(d.playerId)}">💀 ${esc(getPlayerDisplayName(players, d.playerId))} (${esc(d.cause)})</button>`,
                    )
                    .join('')}
                </div>
              </div>`
            : `<p class="muted">Niemand ist gestorben.</p>`
        }
        ${
          rep && rep.saved.length > 0
            ? `<div class="report-group">
                <strong>Gerettet:</strong>
                <div class="report-pills">
                  ${rep.saved
                    .map(
                      (s) => `<button type="button" class="report-pill saved" data-report-player="${esc(s.playerId)}">🛡️ ${esc(getPlayerDisplayName(players, s.playerId))} (${esc(s.by)})</button>`,
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
        ${
          rep && rep.emptyMisses.length > 0
            ? `<div class="report-group">
                <strong>Leere Häuser:</strong>
                <div class="report-pills">
                  ${rep.emptyMisses
                    .map(
                      (m) => `<button type="button" class="report-pill miss" data-report-player="${esc(m.houseId)}">🏚️ Haus ${esc(getPlayerDisplayName(players, m.houseId))} (${esc(m.effectType)})</button>`,
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
      </section>
    `;
  }

  const factions = computeAliveFactionSummary(state.ir, players);
  const doneCount = state.scheduledPrompts.filter((p) => p.completed).length;
  const totalCount = state.scheduledPrompts.length;
  const advanceBlocked =
    state.evaluation.reactivePrompts.length > 0 ||
    (currentPhase.stage === 'Night' && openPromptsCount > 0);
  const showDirectVoteBtn = currentPhase.stage === 'Dawn' && !hasDayPrompts && !advanceBlocked;
  const dayTimerHtml =
    currentPhase.stage === 'Day'
      ? `<section class="card day-timer-card">
           <div class="card-head">
             <h3>⏱️ Diskussions-Timer</h3>
             <span class="day-timer-clock" id="day-timer-display">${formatTimerClock(cb.dayTimer.remainingSec)}</span>
           </div>
           <div class="btn-row-compact">
             <button type="button" class="btn btn-secondary btn-sm" id="timer-3m-btn">3:00</button>
             <button type="button" class="btn btn-secondary btn-sm" id="timer-5m-btn">5:00</button>
             <button type="button" class="btn btn-primary btn-sm" id="timer-toggle-btn">${cb.dayTimer.running ? '⏸ Pause' : '▶ Start'}</button>
             <button type="button" class="btn btn-ghost btn-sm" id="timer-reset-btn">↺</button>
           </div>
         </section>`
      : '';

  container.innerHTML = `
    <div class="panel-stack">
      <section class="card phase-header-card">
        <div class="card-head">
          <div>
            <h2>${esc(stageTextMap[currentPhase.stage] ?? currentPhase.stage)}</h2>
            ${
              factions.length > 0
                ? `<div class="faction-hud">${factions.map((f) => `<span class="faction-pill" title="${esc(f.label)}">${f.icon} ${f.count}</span>`).join('')}</div>`
                : ''
            }
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="undo-btn" ${state.log.length === 0 ? 'disabled' : ''}>↩ Undo</button>
        </div>
      </section>

      ${activePromptHtml}

      <div class="phase-advance-wrap">
        <button type="button"
                class="btn btn-accent btn-lg"
                id="advance-phase-btn"
                ${advanceBlocked ? 'disabled' : ''}>
          ${
            currentPhase.stage === 'Night' && openPromptsCount > 0
              ? `Noch ${openPromptsCount} Schritt${openPromptsCount === 1 ? '' : 'e'} offen in Nacht ${currentPhase.day}`
              : esc(nextLabelMap[currentPhase.stage] ?? 'Weiter →')
          }
        </button>
        ${
          showDirectVoteBtn
            ? `<button type="button" class="btn btn-secondary" id="skip-to-vote-btn">⚖️ Direkt zur Abstimmung ${currentPhase.day} →</button>`
            : ''
        }
      </div>

      ${dayTimerHtml}
      ${reportHtml}

      ${
        promptsQueueHtml
          ? `<section class="card queue-card">
               <div class="card-head">
                 <h3>Schritte (${doneCount}/${totalCount})</h3>
                 <span class="muted small">Tippen zum Prüfen / Ändern</span>
               </div>
               ${promptsQueueHtml}
             </section>`
          : ''
      }
    </div>
  `;

  container.querySelector('#undo-btn')?.addEventListener('click', cb.onUndo);
  container.querySelector('#advance-phase-btn')?.addEventListener('click', cb.onAdvancePhase);
  container.querySelector('#skip-to-vote-btn')?.addEventListener('click', cb.onAdvanceToVote);
  container.querySelector('#timer-3m-btn')?.addEventListener('click', () => cb.dayTimer.onSet(180));
  container.querySelector('#timer-5m-btn')?.addEventListener('click', () => cb.dayTimer.onSet(300));
  container.querySelector('#timer-toggle-btn')?.addEventListener('click', cb.dayTimer.onToggle);
  container.querySelector('#timer-reset-btn')?.addEventListener('click', cb.dayTimer.onReset);

  container.querySelectorAll<HTMLElement>('[data-role-info]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rId = btn.dataset.roleInfo;
      if (rId) cb.onSetInfoRole(rId);
    });
  });
  container.querySelector('[data-close-role-info]')?.addEventListener('click', () => {
    cb.onSetInfoRole(null);
  });

  container.querySelectorAll<HTMLElement>('[data-prompt-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const k = btn.dataset.promptKey;
      if (k) cb.onSelectPrompt(k);
    });
  });

  if (activePrompt) {
    container.querySelectorAll<HTMLElement>('[data-target-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tId = btn.dataset.targetId;
        if (tId) cb.onToggleTarget(tId, activePrompt.prompt.select.max);
      });
    });
    container.querySelector('#commit-prompt-btn')?.addEventListener('click', cb.onCommitPrompt);
    container.querySelector('#skip-prompt-btn')?.addEventListener('click', cb.onSkipPrompt);
    container.querySelector('#clear-prompt-btn')?.addEventListener('click', (ev) => {
      const k = (ev.currentTarget as HTMLElement).dataset.clearPrompt;
      if (k) cb.onClearCompletedPrompt(k);
    });
  }

  container.querySelectorAll<HTMLElement>('[data-lynch-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.lynchId;
      if (id) cb.onToggleLynch(id);
    });
  });
  container.querySelector('#commit-lynch-btn')?.addEventListener('click', cb.onCommitLynch);
  container.querySelector('#lynch-none-btn')?.addEventListener('click', cb.onSkipLynch);

  container.querySelectorAll<HTMLElement>('[data-report-player]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pId = btn.dataset.reportPlayer;
      if (pId) cb.onInspectPlayer(pId);
    });
  });
}
