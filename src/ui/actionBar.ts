import {
  formatEmitsSummary,
  getAuraStructForPlayer,
  resolveInspectionOutcome,
} from '../engine/datalog.ts';
import { dispatchMethod } from '../engine/dispatch.ts';
import type { ScheduledPrompt } from '../engine/types.ts';
import {
  canRemoveSeatInGame,
  getPassiveFillSlot,
  getPlayerDisplayName,
  type DmView,
  type SetupStep,
  type StoreState,
} from '../store/gameStore.ts';
import { getTimeTravelContext } from '../store/timeline.ts';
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
  readonly onFillRemainingWithPassive: () => void;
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
  readonly onRebaseTimeTravel: () => void;
  readonly onForkTimeTravel: () => void;
  readonly onDeleteTimeTravel: () => void;
  readonly onExitTimeTravel: () => void;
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
  const { currentPhase, players, voteQuota, lynchesUsedToday } = state.evaluation;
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

    const passiveFillSlot =
      !hasStarted && players.length > totalDeckCards ? getPassiveFillSlot(state) : null;
    const passiveFillCount = passiveFillSlot ? players.length - totalDeckCards : 0;
    const passiveFillIcon = passiveFillSlot?.roles[0]
      ? (state.ir.roles[passiveFillSlot.roles[0]]?.icon ?? '🌾')
      : '🌾';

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
          ${
            slot.count > 0
              ? `<button type="button" class="btn-mini deck-dec-btn" data-deck-dec="${esc(slot.id)}" title="−1">−</button>`
              : ''
          }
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
            ? '<div class="deck-divider">0×</div>'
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
            <div class="deck-head-row">
              <div class="btn-row-compact">
                <button type="button" class="btn btn-secondary btn-sm" id="load-freiburg-deck-btn">Freiburg-Deck</button>
                ${
                  players.length > 0
                    ? `<span class="deck-count-pill ${totalDeckCards === players.length ? 'is-match' : ''}">${totalDeckCards}/${players.length} Plätze</span>`
                    : `<span class="deck-count-pill">${totalDeckCards} Karten</span>`
                }
                ${
                  passiveFillSlot && passiveFillCount > 0
                    ? `<button type="button" class="btn btn-secondary btn-sm" id="fill-passive-deck-btn">+${passiveFillCount} ${esc(passiveFillIcon)}</button>`
                    : ''
                }
              </div>
              ${
                diagCount > 0
                  ? `<button type="button" class="badge-btn badge-err" id="conflicts-pill-btn">⚠ ${diagCount} Konflikte</button>`
                  : ''
              }
            </div>
            <div class="toggle-group">
              <label class="toggle-row">
                <input type="checkbox" id="call-dead-roles-chk" ${state.callDeadRoles ? 'checked' : ''} />
                <span>Tote Rollen aufrufen</span>
              </label>
              <label class="toggle-row">
                <input type="checkbox" id="sink-inactive-chk" ${state.sinkInactiveRoles ? 'checked' : ''} />
                <span>0× nach unten</span>
              </label>
            </div>
            <div class="deck-vertical-list" id="deck-vertical-list">
              ${orderedListHtml}
            </div>
          </section>

          <div class="danger-footer">
            <button type="button" class="btn btn-ghost btn-sm danger-link-btn" id="clear-deck-btn" ${totalDeckCards === 0 ? 'disabled' : ''}>🗑️ Deck leeren</button>
          </div>
          `
            : `
          <section class="card">
            <div class="seat-counter-bar">
              <button type="button"
                      class="btn btn-secondary counter-btn"
                      id="dec-seat-btn"
                      aria-label="Letzten Platz entfernen"
                      ${players.length === 0 || hasStarted ? 'disabled' : ''}>−</button>
              <div class="counter-readout">
                <strong>${players.length}</strong> Plätze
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
                      ${state.layoutUndoStack.length === 0 ? 'disabled' : ''}>↩ Undo</button>
              <button type="button"
                      class="btn btn-secondary btn-sm"
                      id="reset-seats-circle-btn"
                      ${players.length === 0 ? 'disabled' : ''}>↺ Kreis</button>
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
                    <span class="muted small">🛋️ <strong>${selectedGroup.seatIds.length}er-Sofa</strong> · ${selectedGroup.rotation}°</span>
                    <div class="btn-row-compact">
                      <button type="button" class="btn btn-danger btn-sm" id="ungroup-btn">Auflösen</button>
                    </div>
                  </div>`
                : selectedPlayer
                  ? `<form class="seat-quick-name-bar" id="quick-name-form">
                      <span class="seat-row-idx">#${players.findIndex((pl) => pl.playerId === selectedPlayer.playerId) + 1}</span>
                      <input type="text"
                             id="quick-seat-name-input"
                             class="seat-name-input"
                             value="${esc(selectedPlayer.name)}"
                             placeholder="Name"
                             autocomplete="off" />
                      <button type="submit" class="btn btn-primary btn-sm">✓</button>
                      <button type="button" class="btn btn-ghost btn-sm" id="quick-name-close-btn">✕</button>
                    </form>`
                  : ''
            }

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
                        <span class="drag-handle" data-seat-drag-handle="${esc(p.playerId)}" aria-label="Verschieben">☰</span>
                        <span class="seat-row-idx">#${idx + 1}</span>
                        ${sofaNum ? `<span class="sofa-badge">🛋️${sofaNum}</span>` : ''}
                        <input type="text"
                               class="seat-name-input"
                               value="${esc(p.name)}"
                               placeholder="Name"
                               data-rename-player="${esc(p.playerId)}"
                               autocomplete="off" />
                        <button type="button"
                                class="pill-x"
                                data-remove-player="${esc(p.playerId)}"
                                title="Entfernen"
                                ${removable ? '' : 'disabled'}>×</button>
                      </div>`;
                      })
                      .join('')}
                  </div>`
                : ''
            }
          </section>

          <div class="danger-footer">
            <button type="button"
                    class="btn btn-ghost btn-sm danger-link-btn"
                    id="clear-all-btn"
                    ${players.length === 0 && state.log.length === 0 ? 'disabled' : ''}>
              🗑️ Alles löschen
            </button>
          </div>
          `
        }
      </div>
    `;

    void canStartGame;
    container.querySelector('#conflicts-pill-btn')?.addEventListener('click', cb.onOpenDslTab);
    container.querySelector('#load-freiburg-deck-btn')?.addEventListener('click', cb.onLoadFreiburgDeck);
    container.querySelector('#fill-passive-deck-btn')?.addEventListener('click', cb.onFillRemainingWithPassive);
    container.querySelector('#clear-deck-btn')?.addEventListener('click', cb.onClearDeck);
    container.querySelectorAll<HTMLElement>('[data-deck-dec]').forEach((btn) => {
      btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const slotId = btn.dataset.deckDec;
        if (slotId) cb.onDecrementSlot(slotId);
      });
    });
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
        if ((ev.target as HTMLElement)?.closest('[data-drag-handle], [data-role-info], [data-deck-dec]')) return;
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
    Dawn: `Morgengrauen ${currentPhase.day}`,
    Day: `Tag ${currentPhase.day}`,
    Vote: `Abstimmung ${currentPhase.day}`,
    Nightfall: `Abenddämmerung ${currentPhase.day}`,
  };

  const reportStageNames: Record<string, string> = {
    Night: 'Nacht',
    Dawn: 'Morgengrauen',
    Day: 'Tag',
    Vote: 'Abstimmung',
    Nightfall: 'Abenddämmerung',
  };

  const nextLabelMap: Record<string, string> = {
    Night: 'Morgengrauen →',
    Dawn: 'Tag →',
    Day: '⚖️ Abstimmung →',
    Vote: 'Abenddämmerung →',
    Nightfall: `Nacht ${currentPhase.day + 1} →`,
  };
  const hasMandatoryDayPrompts = players.some(
    (p) =>
      p.alive &&
      p.roles.some((rId) =>
        state.ir.roles[rId]?.prompts.some((pr) => pr.at.phase === 'day' && pr.select.min > 0),
      ),
  );

  const openPromptsCount = state.scheduledPrompts.filter((p) => !p.completed).length;
  const ttCtx = getTimeTravelContext(state);

  let activePromptHtml = '';
  if (ttCtx) {
    const isLynch = ttCtx.fact.kind === 'Lynched';
    const selList = isLynch ? state.selectedLynchIds : state.selectedTargetIds;
    const canRebase = selList.length >= ttCtx.minTargets;
    const roleId = ttCtx.roleId;
    const selNames = selList
      .map((tId) => getPlayerDisplayName(ttCtx.evalAfter.players, tId))
      .join(', ');
    activePromptHtml = `
      <section class="card prompt-card is-timetravel-card">
        <div class="card-head">
          <h3>${esc(ttCtx.icon)} ${esc(ttCtx.title)}</h3>
          <div class="btn-row-compact">
            ${ttCtx.hasConflict ? '<span class="badge badge-err">⚠ Konflikt</span>' : ''}
            <span class="badge is-tt-badge">⏪ Vorschau</span>
            ${
              roleId
                ? `<button type="button" class="btn-mini ${state.infoRoleId === roleId ? 'is-active' : ''}" data-role-info="${esc(roleId)}" title="Rollen-Info">?</button>`
                : ''
            }
          </div>
        </div>
        ${roleId && state.infoRoleId === roleId ? renderRoleInfoBox(state.ir, roleId) : ''}
        ${
          ttCtx.editable
            ? `<p class="muted small">${selList.length > 0 ? `Auswahl: ${esc(selNames)}` : 'Im Kreis wählen'}</p>
               <div class="btn-row">
                 <button type="button" class="btn btn-primary" id="tt-rebase-btn" ${!canRebase ? 'disabled' : ''}>✓ Rebase</button>
                 <button type="button" class="btn btn-secondary" id="tt-fork-btn">✂️ Ab hier neu</button>
                 <button type="button" class="btn btn-ghost" id="tt-exit-btn">▶ Jetzt</button>
               </div>`
            : `<div class="btn-row">
                 <button type="button" class="btn btn-secondary" id="tt-fork-btn">✂️ Ab hier neu</button>
                 ${ttCtx.deletable ? '<button type="button" class="btn btn-ghost" id="tt-delete-btn">✕ Löschen</button>' : ''}
                 <button type="button" class="btn btn-ghost" id="tt-exit-btn">▶ Jetzt</button>
               </div>`
        }
      </section>
    `;
  } else if (activePrompt) {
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
      const selectedNames = state.selectedTargetIds
        .map((id) => getPlayerDisplayName(players, id))
        .join(', ');
      const showAssignCommit = isEditingDone || (canCommit && selectedCount > 0);

      activePromptHtml = `
        <section class="card prompt-card is-assign-card">
          <div class="card-head">
            <h3>${esc(icons)} ${esc(slotLabel)}</h3>
            <div class="btn-row-compact">
              ${isEditingDone ? '<span class="badge">Bearbeitung</span>' : ''}
              <span class="badge">${selectedCount}/${max}</span>
              <button type="button" class="btn-mini ${state.infoRoleId === primaryRole ? 'is-active' : ''}" data-role-info="${esc(primaryRole)}" title="Rollen-Info">?</button>
            </div>
          </div>
          ${state.infoRoleId === primaryRole ? renderRoleInfoBox(state.ir, primaryRole) : ''}
          <p class="muted small">${
            selectedCount > 0
              ? `Auswahl: ${esc(selectedNames)}`
              : max > 1
                ? `${max} Plätze im Kreis antippen`
                : 'Platz im Kreis antippen'
          }</p>
          <div class="btn-row">
            ${
              showAssignCommit
                ? `<button type="button" class="btn btn-primary" id="commit-prompt-btn" ${!canCommit ? 'disabled' : ''}>
                    ${
                      isEditingDone
                        ? '✓ Speichern'
                        : max > 1
                          ? `✓ Zuweisen (${selectedCount}/${max})`
                          : '✓ Zuweisen'
                    }
                   </button>`
                : ''
            }
            ${
              isEditingDone
                ? `<button type="button" class="btn btn-ghost" id="clear-prompt-btn" data-clear-prompt="${esc(promptKey)}">✕ Löschen</button>`
                : `<button type="button" class="btn btn-secondary" id="skip-prompt-btn">⏭ Überspringen</button>`
            }
          </div>
        </section>
      `;
    } else if (activePrompt.isDeadBluff || activePrompt.isRevealOnly) {
      activePromptHtml = `
        <section class="card prompt-card is-bluff-card">
          <div class="card-head">
            <h3>${activePrompt.isRevealOnly ? '👁️' : '💀'} ${esc(activePrompt.roleId)}</h3>
            <div class="btn-row-compact">
              <button type="button" class="btn-mini ${state.infoRoleId === activePrompt.roleId ? 'is-active' : ''}" data-role-info="${esc(activePrompt.roleId)}" title="Rollen-Info">?</button>
            </div>
          </div>
          ${state.infoRoleId === activePrompt.roleId ? renderRoleInfoBox(state.ir, activePrompt.roleId) : ''}
          <p class="muted">${activePrompt.isRevealOnly ? 'Kennen lernen' : 'Tot — zum Schein aufrufen'}</p>
          ${activePrompt.dmHintText ? `<div class="dm-hint">💡 ${esc(activePrompt.dmHintText)}</div>` : ''}
          <button type="button" class="btn btn-secondary" id="commit-prompt-btn">✓ Weiter</button>
        </section>
      `;
    } else {
      const roleIcon = state.ir.roles[activePrompt.roleId]?.icon ?? '🎭';
      const emitBadge = formatEmitsSummary(activePrompt.prompt.emits);
      const actorNames = activePrompt.actorIds
        .map((id) => getPlayerDisplayName(players, id))
        .join(', ');
      const min = activePrompt.prompt.select.min;
      const max = activePrompt.prompt.select.max;
      const canCommit = state.selectedTargetIds.length >= min;
      const promptKey = `${activePrompt.promptId}:${activePrompt.actorId}`;
      const isEditingDone = activePrompt.completed && !activePrompt.reactive;
      const isAura = activePrompt.prompt.hint.kind === 'aura_inspect';

      let liveHint = activePrompt.dmHintText;
      if (isAura && state.selectedTargetIds.length > 0) {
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
          if (res.ok) {
            const resolved = resolveInspectionOutcome(res, targetPlayer, state.ir);
            const tLabel = getPlayerDisplayName(players, targetPlayer.playerId);
            liveHint = `${tLabel}: ${resolved.label}`;
          }
        }
      }

      const selectedNames = state.selectedTargetIds
        .map((id) => getPlayerDisplayName(players, id))
        .join(', ');
      const actorLine = [
        activePrompt.actorIds.length > 1 ? `Rudel: ${actorNames}` : actorNames,
        activePrompt.subjectPlayerId && activePrompt.subjectPlayerId !== activePrompt.actorId
          ? `Designierte: ${getPlayerDisplayName(players, activePrompt.subjectPlayerId)}`
          : '',
        max > 1 ? `${state.selectedTargetIds.length}/${max}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const showPromptCommit =
        isEditingDone || (canCommit && (state.selectedTargetIds.length > 0 || isAura));

      activePromptHtml = `
        <section class="card prompt-card ${activePrompt.reactive ? 'is-reactive' : ''}">
          <div class="card-head">
            <h3>${activePrompt.reactive ? '⚡' : activePrompt.promptId.startsWith('on_drug:') ? '💊' : esc(roleIcon)} ${esc(activePrompt.prompt.label)}</h3>
            <div class="btn-row-compact">
              ${isEditingDone ? '<span class="badge">Bearbeitung</span>' : ''}
              <span class="badge">${esc(emitBadge)}</span>
              <button type="button" class="btn-mini ${state.infoRoleId === activePrompt.roleId ? 'is-active' : ''}" data-role-info="${esc(activePrompt.roleId)}" title="Rollen-Info">?</button>
            </div>
          </div>
          ${state.infoRoleId === activePrompt.roleId ? renderRoleInfoBox(state.ir, activePrompt.roleId) : ''}
          ${actorLine ? `<p class="muted">${esc(actorLine)}</p>` : ''}
          ${liveHint ? `<div class="dm-hint">💡 ${esc(liveHint)}</div>` : ''}
          <p class="muted small">${
            state.selectedTargetIds.length > 0
              ? `Ziel: ${esc(selectedNames)}`
              : max > 1
                ? `Bis zu ${max} im Kreis wählen`
                : 'Im Kreis antippen'
          }</p>
          <div class="btn-row">
            ${
              showPromptCommit
                ? `<button type="button" class="btn btn-primary" id="commit-prompt-btn" ${!canCommit ? 'disabled' : ''}>
                    ${
                      isEditingDone
                        ? '✓ Speichern'
                        : max > 1
                          ? `✓ Bestätigen (${state.selectedTargetIds.length}/${max})`
                          : '✓ Bestätigen'
                    }
                   </button>`
                : ''
            }
            ${
              isEditingDone
                ? `<button type="button" class="btn btn-ghost" id="clear-prompt-btn" data-clear-prompt="${esc(promptKey)}">✕ Löschen</button>`
                : `<button type="button" class="btn btn-secondary" id="skip-prompt-btn">⏭ Überspringen</button>`
            }
          </div>
        </section>
      `;
    }
  } else if (currentPhase.stage === 'Vote') {
    const quota = Math.max(1, voteQuota);
    const used = lynchesUsedToday;
    const turnNum = Math.min(quota, used + 1);
    activePromptHtml = `
      <section class="card prompt-card">
        <div class="card-head">
          <h3>⚖️ Abstimmung</h3>
          ${quota > 1 ? `<span class="badge badge-err">${turnNum}/${quota}</span>` : ''}
        </div>
        <p class="muted small">Zum Hängen im Kreis antippen</p>
        <div class="btn-row">
          ${
            state.selectedLynchIds.length > 0
              ? `<button type="button" class="btn btn-danger" id="commit-lynch-btn">⚖️ Hängen</button>`
              : ''
          }
          <button type="button" class="btn btn-secondary" id="lynch-none-btn">Niemand</button>
        </div>
      </section>
    `;
  }

  const effEval = ttCtx ? ttCtx.evalAfter : state.evaluation;
  const effPhase = effEval.currentPhase;
  const effPlayers = effEval.players;
  const displayReport = (() => {
    const rep = effEval.latestReport;
    if (
      rep &&
      rep.at.stage === 'Nightfall' &&
      rep.deaths.length === 0 &&
      rep.saved.length === 0 &&
      rep.emptyMisses.length === 0 &&
      rep.announcements.length === 0 &&
      rep.winAlerts.length === 0
    ) {
      const voteRep = [...effEval.phaseReports]
        .reverse()
        .find((r) => r.at.day === effPhase.day && r.at.stage === 'Vote');
      return voteRep ?? rep;
    }
    return rep;
  })();

  let reportHtml = '';
  const hasAnnouncements =
    effEval.morningAnnouncements.length > 0 && (effPhase.stage === 'Dawn' || effPhase.stage === 'Day');
  const repAnnouncements = displayReport?.announcements.map((a) => a.text) ?? [];
  const mergedAnnouncements = Array.from(
    new Set([...(hasAnnouncements ? effEval.morningAnnouncements : []), ...repAnnouncements]),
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
          <h3>📜 ${rep ? `${esc(reportStageNames[rep.at.stage] ?? rep.at.stage)} ${rep.at.day}` : `Tag ${effPhase.day}`}</h3>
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
                      (d) => `<button type="button" class="report-pill dead" data-report-player="${esc(d.playerId)}">💀 ${esc(getPlayerDisplayName(effPlayers, d.playerId))} (${esc(d.cause)})</button>`,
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
                      (s) => `<button type="button" class="report-pill saved" data-report-player="${esc(s.playerId)}">🛡️ ${esc(getPlayerDisplayName(effPlayers, s.playerId))} (${esc(s.by)})</button>`,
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
                      (m) => `<button type="button" class="report-pill miss" data-report-player="${esc(m.houseId)}">🏚️ Haus ${esc(getPlayerDisplayName(effPlayers, m.houseId))} (${esc(m.effectType)})</button>`,
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
      </section>
    `;
  }

  const factions = computeAliveFactionSummary(state.ir, effPlayers);
  const advanceBlocked =
    Boolean(ttCtx) ||
    state.evaluation.reactivePrompts.length > 0 ||
    (currentPhase.stage === 'Night' && openPromptsCount > 0);
  const showDirectVoteBtn =
    !ttCtx && currentPhase.stage === 'Dawn' && !hasMandatoryDayPrompts && !advanceBlocked;
  const isEvaluationStage =
    !ttCtx && (currentPhase.stage === 'Dawn' || currentPhase.stage === 'Nightfall');
  const dayTimerHtml =
    !ttCtx && currentPhase.stage === 'Day'
      ? `<section class="card day-timer-card">
           <div class="card-head">
             <h3>⏱️ Timer</h3>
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

  const advanceHtml = !advanceBlocked
    ? `<div class="phase-advance-wrap">
         <button type="button"
                 class="btn btn-accent btn-lg"
                 id="advance-phase-btn">
           ${esc(nextLabelMap[currentPhase.stage] ?? 'Weiter →')}
         </button>
         ${
           showDirectVoteBtn
             ? `<button type="button" class="btn btn-secondary" id="skip-to-vote-btn">⚖️ Abstimmung →</button>`
             : ''
         }
       </div>`
    : '';

  container.innerHTML = `
    <div class="panel-stack">
      <section class="card phase-header-card">
        <div class="card-head">
          <div>
            <h2>${esc(stageTextMap[effPhase.stage] ?? effPhase.stage)}</h2>
            ${
              factions.length > 0
                ? `<div class="faction-hud">${factions.map((f) => `<span class="faction-pill" title="${esc(f.label)}">${f.icon} ${f.count}</span>`).join('')}</div>`
                : ''
            }
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="undo-btn" ${state.log.length === 0 ? 'disabled' : ''}>↩ Undo</button>
        </div>
      </section>

      ${isEvaluationStage ? `${reportHtml}${activePromptHtml}${advanceHtml}` : `${dayTimerHtml}${activePromptHtml}${advanceHtml}${reportHtml}`}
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

  if (ttCtx) {
    container.querySelectorAll<HTMLElement>('[data-tt-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tId = btn.dataset.ttTarget;
        if (tId) cb.onToggleTarget(tId, ttCtx.maxTargets);
      });
    });
    container.querySelector('#tt-rebase-btn')?.addEventListener('click', cb.onRebaseTimeTravel);
    container.querySelector('#tt-fork-btn')?.addEventListener('click', cb.onForkTimeTravel);
    container.querySelector('#tt-delete-btn')?.addEventListener('click', cb.onDeleteTimeTravel);
    container.querySelector('#tt-exit-btn')?.addEventListener('click', cb.onExitTimeTravel);
  } else if (activePrompt) {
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
