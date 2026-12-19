import type { SeerMode } from '../dsl/ir.ts';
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
import {
  computeAliveFactionSummary,
  detectGameOutcome,
  renderRoleInfoBox,
} from './roleInfo.ts';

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
  readonly onToggleWakeOverlay: () => void;
  readonly onToggleSinkInactive: () => void;
  readonly onSetSeerMode: (mode: SeerMode) => void;
  readonly onLoadFreiburgDeck: () => void;
  readonly onClearDeck: () => void;
  readonly onFillRemainingWithPassive: () => void;
  readonly onEnterDeckCheck: () => void;
  readonly onCancelDeckCheck: () => void;
  readonly onAdjustDeckCheck: (slotId: string, delta: 1 | -1) => void;
  readonly onApplyDeckCheck: () => void;
  readonly onOpenDslTab: () => void;
  readonly onAddSeat: () => void;
  readonly onRemoveLastSeat: () => void;
  readonly onMatchSeatsToDeck: () => void;
  readonly onRenamePlayer: (playerId: string, name: string) => void;
  readonly onResetSeatsToCircle: () => void;
  readonly onSetRoomRotation: (degrees: number) => void;
  readonly onRotateRoom: (deltaDeg: number) => void;
  readonly onToggleSeatSwapMode: () => void;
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
  readonly onRebaseTimeTravelActor: (newActorId: string) => void;
  readonly onForkTimeTravel: () => void;
  readonly onDeleteTimeTravel: () => void;
  readonly onExitTimeTravel: () => void;
  readonly onStartNewRound: () => void;
  readonly seatSwapMode: boolean;
  readonly roomControls: {
    readonly rotationDeg: number;
    readonly compassActive: boolean;
    readonly drawerOpen: boolean;
    readonly onToggleDrawer: () => void;
    readonly onToggleCompass: () => void;
    readonly onCalibrateNorth: () => void;
  };
  readonly dayTimer: {
    readonly remainingSec: number;
    readonly defaultSec: number;
    readonly mode: 'countdown' | 'stopwatch';
    readonly running: boolean;
    readonly muted: boolean;
    readonly pickerOpen: boolean;
    readonly onAdjust: (deltaSec: number) => void;
    readonly onSetPreset: (sec: number) => void;
    readonly onSetMode: (mode: 'countdown' | 'stopwatch') => void;
    readonly onToggle: () => void;
    readonly onReset: () => void;
    readonly onToggleMute: () => void;
    readonly onTogglePicker: () => void;
  };
};

function formatTimerClock(sec: number): string {
  const neg = sec < 0;
  const s = Math.abs(Math.trunc(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${neg ? '-' : ''}${m}:${rem.toString().padStart(2, '0')}`;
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
  const { currentPhase, players } = state.evaluation;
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

    const isCheckMode = state.deckCheck.active;
    const totalCheckedCards = isCheckMode
      ? state.setupDeck.reduce((sum, s) => sum + (state.deckCheck.checkedCounts[s.id] ?? 0), 0)
      : 0;
    const allCheckMatched =
      isCheckMode &&
      totalDeckCards > 0 &&
      state.setupDeck.every((s) => (state.deckCheck.checkedCounts[s.id] ?? 0) === s.count);
    const rc = cb.roomControls;
    const renderRoomRotBar = (): string => `
      <div class="room-rot-bar" role="group" aria-label="Raum drehen">
        <button type="button" class="btn btn-secondary btn-sm" id="room-rot-ccw-btn" title="45° gegen Uhrzeigersinn">⟲</button>
        <input type="range" id="room-rot-slider" class="room-rot-slider" min="0" max="355" step="5" value="${rc.rotationDeg}" aria-label="Raum-Drehung in Grad" />
        <button type="button" class="btn btn-secondary btn-sm" id="room-rot-cw-btn" title="45° im Uhrzeigersinn">⟳</button>
        <span class="room-rot-deg" id="room-rot-deg-label">${rc.rotationDeg}°</span>
        <button type="button" class="btn btn-sm ${rc.compassActive ? 'btn-accent' : 'btn-secondary'}" id="room-compass-btn" title="Live-Handy-Kompass">🧭</button>
        ${
          rc.compassActive
            ? `<button type="button" class="btn btn-secondary btn-sm" id="room-north-btn" title="Aktuelle Blickrichtung einnorden">⌖ Einnorden</button>`
            : ''
        }
      </div>
    `;

    const renderDeckRow = (slot: StoreState['setupDeck'][number], activeNum: number | null): string => {
      const icons = slot.roles.map((rId) => state.ir.roles[rId]?.icon ?? '🎭').join('');
      const label = slot.roles.join(' + ');
      const firstRole = slot.roles[0] ?? '';
      const firstColor = state.ir.roles[firstRole]?.color ?? '#64748b';
      const isPureReveal = slot.roles.every((r) => revealSet.has(r));
      const isInactive = slot.count === 0;
      const isInfoOpen = state.infoRoleId === firstRole;
      const checkedVal = state.deckCheck.checkedCounts[slot.id] ?? 0;
      const checkCls = isCheckMode
        ? checkedVal === slot.count && slot.count > 0
          ? 'is-check-ok'
          : checkedVal > slot.count
            ? 'is-check-over'
            : slot.count > 0
              ? 'is-check-pending'
              : ''
        : '';
      const showDec = isCheckMode ? checkedVal > 0 : slot.count > 0;
      return `
        <div class="deck-row ${isInactive && (!isCheckMode || checkedVal === 0) ? 'is-inactive' : 'is-active'} ${isPureReveal ? 'is-reveal-only' : ''} ${checkCls}"
             style="--chip-color:${esc(firstColor)}"
             data-deck-slot="${esc(slot.id)}"
             data-slot-label="${esc(label)}">
          ${
            isCheckMode
              ? `<span class="drag-handle is-disabled" aria-hidden="true">✓</span>`
              : `<span class="drag-handle" data-drag-handle="${esc(slot.id)}" aria-label="Ziehen zum Sortieren oder Mergen">☰</span>`
          }
          <span class="deck-row-idx">${activeNum !== null ? `${activeNum}.` : '·'}</span>
          <span class="deck-icon">${esc(icons)}</span>
          <span class="deck-row-name" title="${esc(label)}">
            ${esc(label)}
            ${isPureReveal ? '<small class="reveal-tag">👁️ N1</small>' : ''}
          </span>
          ${
            showDec
              ? `<button type="button" class="btn-mini deck-dec-btn" data-deck-dec="${esc(slot.id)}" title="−1">−</button>`
              : ''
          }
          <span class="deck-count ${isInactive && (!isCheckMode || checkedVal === 0) ? 'is-zero' : ''}">${isCheckMode ? `${checkedVal}/${slot.count}` : `${slot.count}×`}</span>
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
                ${
                  isCheckMode
                    ? `<span class="deck-count-pill ${allCheckMatched ? 'is-match' : ''}">✓ Geprüft: ${totalCheckedCards}/${totalDeckCards}</span>
                       <button type="button" class="btn btn-primary btn-sm" id="apply-deck-check-btn" ${totalCheckedCards === 0 ? 'disabled' : ''}>✓ Stand übernehmen</button>
                       <button type="button" class="btn btn-ghost btn-sm" id="cancel-deck-check-btn">✕ Abbrechen</button>`
                    : `${
                        players.length > 0
                          ? `<span class="deck-count-pill ${totalDeckCards === players.length ? 'is-match' : ''}">${totalDeckCards}/${players.length} Plätze</span>`
                          : `<span class="deck-count-pill">${totalDeckCards} Karten</span>`
                      }
                      ${
                        !hasStarted && totalDeckCards > 0
                          ? `<button type="button" class="btn btn-secondary btn-sm" id="enter-deck-check-btn">✓ Karten prüfen</button>`
                          : ''
                      }
                      ${
                        passiveFillSlot && passiveFillCount > 0
                          ? `<button type="button" class="btn btn-secondary btn-sm" id="fill-passive-deck-btn">+${passiveFillCount} ${esc(passiveFillIcon)}</button>`
                          : ''
                      }`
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
                <input type="checkbox" id="wake-overlay-chk" ${state.wakeOverlayEnabled ? 'checked' : ''} />
                <span>Aufwach-Overlay</span>
              </label>
              <label class="toggle-row">
                <input type="checkbox" id="sink-inactive-chk" ${state.sinkInactiveRoles ? 'checked' : ''} />
                <span>0× nach unten</span>
              </label>
              <div class="seer-mode-group" role="group" aria-label="Seher-Modus">
                <span class="seer-mode-label">🔮</span>
                <button type="button" class="seer-mode-btn ${state.seerMode === 'aura' ? 'is-active' : ''}" data-seer-mode="aura" title="Immer nur Aura (Gut/Böse)">Aura</button>
                <button type="button" class="seer-mode-btn ${state.seerMode === 'drugged_reveal' ? 'is-active' : ''}" data-seer-mode="drugged_reveal" title="Normal Aura, auf Drogen exakte Rolle">💊 Voll</button>
                <button type="button" class="seer-mode-btn ${state.seerMode === 'reveal' ? 'is-active' : ''}" data-seer-mode="reveal" title="Immer exakte Rolle (Full-Reveal)">Voll</button>
              </div>
            </div>
            <div class="deck-vertical-list" id="deck-vertical-list">
              ${orderedListHtml}
            </div>
          </section>

          <div class="danger-footer">
            <button type="button" class="btn btn-ghost btn-sm danger-link-btn" id="load-freiburg-deck-btn" title="Überschreibt das aktuelle Deck">🐺 Freiburg-Deck</button>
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
              <button type="button"
                      class="btn btn-sm ${cb.seatSwapMode ? 'btn-accent' : 'btn-secondary'}"
                      id="toggle-seat-swap-btn"
                      ${players.length < 2 ? 'disabled' : ''}>⇄ Tauschen</button>
              ${
                !hasStarted && totalDeckCards > 0
                  ? `<button type="button"
                             class="btn btn-secondary btn-sm"
                             id="match-deck-seats-btn"
                             ${players.length === totalDeckCards ? 'disabled' : ''}>= Deck (${totalDeckCards})</button>`
                  : ''
              }
            </div>
            ${renderRoomRotBar()}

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
    container.querySelector('#enter-deck-check-btn')?.addEventListener('click', cb.onEnterDeckCheck);
    container.querySelector('#cancel-deck-check-btn')?.addEventListener('click', cb.onCancelDeckCheck);
    container.querySelector('#apply-deck-check-btn')?.addEventListener('click', cb.onApplyDeckCheck);
    container.querySelectorAll<HTMLElement>('[data-deck-dec]').forEach((btn) => {
      btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const slotId = btn.dataset.deckDec;
        if (!slotId) return;
        if (isCheckMode) cb.onAdjustDeckCheck(slotId, -1);
        else cb.onDecrementSlot(slotId);
      });
    });
    container.querySelector('#inc-seat-btn')?.addEventListener('click', cb.onAddSeat);
    container.querySelector('#dec-seat-btn')?.addEventListener('click', cb.onRemoveLastSeat);
    container.querySelector('#match-deck-seats-btn')?.addEventListener('click', cb.onMatchSeatsToDeck);
    container.querySelector('#layout-undo-btn')?.addEventListener('click', cb.onUndoLayout);
    container.querySelector('#toggle-seat-swap-btn')?.addEventListener('click', cb.onToggleSeatSwapMode);
    container.querySelector('#clear-all-btn')?.addEventListener('click', cb.onClearAllTable);
    container.querySelector('#reset-seats-circle-btn')?.addEventListener('click', cb.onResetSeatsToCircle);
    container.querySelector('#room-rot-ccw-btn')?.addEventListener('click', () => cb.onRotateRoom(-45));
    container.querySelector('#room-rot-cw-btn')?.addEventListener('click', () => cb.onRotateRoom(45));
    container.querySelector('#room-compass-btn')?.addEventListener('click', rc.onToggleCompass);
    container.querySelector('#room-north-btn')?.addEventListener('click', rc.onCalibrateNorth);
    container.querySelector<HTMLInputElement>('#room-rot-slider')?.addEventListener('input', (ev) => {
      const val = Number((ev.currentTarget as HTMLInputElement).value);
      if (Number.isFinite(val)) cb.onSetRoomRotation(val);
    });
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
    container.querySelector('#wake-overlay-chk')?.addEventListener('change', cb.onToggleWakeOverlay);
    container.querySelector('#sink-inactive-chk')?.addEventListener('change', cb.onToggleSinkInactive);
    container.querySelectorAll<HTMLElement>('[data-seer-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.seerMode as SeerMode | undefined;
        if (m) cb.onSetSeerMode(m);
      });
    });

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
          if (dx > 36) {
            if (isCheckMode) cb.onAdjustDeckCheck(slotId, 1);
            else cb.onIncrementSlot(slotId);
          } else if (dx < -36) {
            if (isCheckMode) cb.onAdjustDeckCheck(slotId, -1);
            else cb.onDecrementSlot(slotId);
          }
        } else if (Math.hypot(dx, dy) < 10) {
          if (isCheckMode) cb.onAdjustDeckCheck(slotId, 1);
          else cb.onIncrementSlot(slotId);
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
          ttCtx.conflictDetail
            ? `<p class="tt-conflict-detail">⚠ ${esc(ttCtx.conflictDetail)}</p>`
            : ''
        }
        <p class="tt-edit-hint">${esc(ttCtx.editHint)}</p>
        ${
          ttCtx.suggestedActorId
            ? `<div class="btn-row-compact">
                 <button type="button" class="btn btn-accent btn-sm" id="tt-rebase-actor-btn" data-new-actor="${esc(ttCtx.suggestedActorId)}">
                   🔄 Akteur → ${esc(getPlayerDisplayName(ttCtx.evalAfter.players, ttCtx.suggestedActorId))}
                 </button>
               </div>`
            : ''
        }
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
        ${(() => {
          const histPlayers = ttCtx.evalAfter.players;
          const histDay = ttCtx.evalAfter.currentPhase.day;
          const aliveCount = histPlayers.filter((p) => p.alive).length;
          return `
            <div class="tt-roster-section">
              <div class="tt-roster-head">Stand aller Spieler (${aliveCount}/${histPlayers.length} lebend)</div>
              <div class="tt-roster-grid">
                ${histPlayers
                  .map((p) => {
                    const pName = getPlayerDisplayName(histPlayers, p.playerId);
                    const icons = p.roles.map((r) => state.ir.roles[r]?.icon ?? '🎭').join('');
                    const rolesText = p.roles.length > 0 ? p.roles.join(' + ') : '–';
                    const away =
                      p.alive && p.inHouseId !== p.playerId
                        ? `→ ${getPlayerDisplayName(histPlayers, p.inHouseId)}`
                        : '';
                    const badges: string[] = [];
                    if (p.bittenPending) badges.push('🩸');
                    if (p.druggedDay === histDay) badges.push('💊');
                    if (p.loversWith.length > 0) badges.push('💘');
                    if (p.pimpId) badges.push('⛓️');
                    if (p.protectedBy) badges.push('🛡️');
                    if (p.buffs.length > 0) badges.push('✨');
                    return `
                      <button type="button"
                              class="tt-roster-item ${p.alive ? 'is-alive' : 'is-dead'}"
                              data-tt-inspect-player="${esc(p.playerId)}">
                        <span class="tt-roster-top">
                          <strong>${esc(pName)}</strong>
                          <span>${p.alive ? '🟢' : `💀 ${esc(p.deathCause ?? 'Tot')}`}</span>
                        </span>
                        <span class="tt-roster-role">${icons ? `${esc(icons)} ` : ''}${esc(rolesText)}</span>
                        ${
                          away || badges.length > 0
                            ? `<span class="tt-roster-meta">${away ? esc(away) : ''}${away && badges.length > 0 ? ' · ' : ''}${badges.join('')}</span>`
                            : ''
                        }
                      </button>`;
                  })
                  .join('')}
              </div>
            </div>`;
        })()}
      </section>
    `;
  } else if (activePrompt) {
    const isEditingDone = activePrompt.completed && !activePrompt.reactive;
    if (isEditingDone) {
      const roles = activePrompt.assignRoles ?? [activePrompt.roleId];
      const primaryRole = roles[0] ?? activePrompt.roleId;
      const icons = roles.map((r) => state.ir.roles[r]?.icon ?? '🎭').join('');
      const title = activePrompt.isRoleAssign
        ? `${icons} ${roles.join(' + ')}`
        : `${state.ir.roles[activePrompt.roleId]?.icon ?? '🎭'} ${activePrompt.prompt.label}`;
      const min = activePrompt.prompt.select.min;
      const max = activePrompt.prompt.select.max;
      const canCommit = state.selectedTargetIds.length >= min;
      const promptKey = `${activePrompt.promptId}:${activePrompt.actorId}`;
      const selectedNames = state.selectedTargetIds
        .map((id) => getPlayerDisplayName(players, id))
        .join(', ');

      activePromptHtml = `
        <section class="card prompt-card">
          <div class="card-head">
            <h3>${esc(title)}</h3>
            <div class="btn-row-compact">
              <span class="badge">Bearbeitung</span>
              <span class="badge">${state.selectedTargetIds.length}/${max}</span>
              <button type="button" class="btn-mini ${state.infoRoleId === primaryRole ? 'is-active' : ''}" data-role-info="${esc(primaryRole)}" title="Rollen-Info">?</button>
            </div>
          </div>
          ${state.infoRoleId === primaryRole ? renderRoleInfoBox(state.ir, primaryRole) : ''}
          ${selectedNames ? `<p class="muted small">Auswahl: ${esc(selectedNames)}</p>` : ''}
          <div class="btn-row">
            <button type="button" class="btn btn-primary" id="commit-prompt-btn" ${!canCommit ? 'disabled' : ''}>✓ Speichern</button>
            <button type="button" class="btn btn-ghost" id="clear-prompt-btn" data-clear-prompt="${esc(promptKey)}">✕ Löschen</button>
          </div>
        </section>
      `;
    } else {
      const hintPart = activePrompt.dmHintText
        ? `<div class="dm-hint">💡 ${esc(activePrompt.dmHintText)}</div>`
        : '';
      const infoPart = state.infoRoleId ? renderRoleInfoBox(state.ir, state.infoRoleId) : '';
      activePromptHtml = `${infoPart}${hintPart}`;
    }
  } else if (state.infoRoleId) {
    activePromptHtml = renderRoleInfoBox(state.ir, state.infoRoleId);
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

  const hasAnnouncements =
    effEval.morningAnnouncements.length > 0 && (effPhase.stage === 'Dawn' || effPhase.stage === 'Day');
  const repAnnouncements =
    displayReport && displayReport.at.day === effPhase.day
      ? displayReport.announcements.map((a) => a.text)
      : [];
  const mergedAnnouncements = Array.from(
    new Set([...(hasAnnouncements ? effEval.morningAnnouncements : []), ...repAnnouncements]),
  );
  const sameDayVoteWinAlerts =
    effPhase.stage === 'Nightfall' || effPhase.stage === 'Day'
      ? effEval.phaseReports
          .filter((r) => r.at.day === effPhase.day && r.at.stage === 'Vote')
          .flatMap((r) => r.winAlerts)
      : [];
  const activeWinAlerts = [
    ...(displayReport && displayReport.at.day === effPhase.day ? displayReport.winAlerts : []),
    ...sameDayVoteWinAlerts,
  ].filter(
    (w, i, arr) =>
      arr.findIndex((o) => o.playerId === w.playerId && o.message === w.message) === i,
  );

  const gameOutcome = !ttCtx ? detectGameOutcome(state.ir, effEval) : null;
  const extraWinAlerts = gameOutcome
    ? activeWinAlerts.filter(
        (w) => !gameOutcome.label.toLowerCase().includes(w.message.toLowerCase()),
      )
    : activeWinAlerts;

  const gameOutcomeHtml = gameOutcome
    ? `<div class="win-banner ${gameOutcome.kind === 'draw' ? 'is-draw ' : ''}win-banner-row">
         <div class="win-banner-text">
           <div class="win-banner-title">${gameOutcome.kind === 'win' ? '🏆 ' : ''}${esc(gameOutcome.icon)} ${esc(gameOutcome.label)}</div>
           ${gameOutcome.detail ? `<div class="win-banner-detail">${esc(gameOutcome.detail)}</div>` : ''}
         </div>
         <button type="button" class="btn btn-accent btn-sm" id="win-new-round-btn">🔁 Neue Runde</button>
       </div>`
    : '';

  const alertsHtml =
    mergedAnnouncements.length > 0 || extraWinAlerts.length > 0 || Boolean(gameOutcome)
      ? `<div class="stage-alerts-bar">
           ${mergedAnnouncements.map((a) => `<div class="dm-hint">📣 ${esc(a)}</div>`).join('')}
           ${extraWinAlerts.map((w) => `<div class="win-banner">🏆 ${esc(w.message)}</div>`).join('')}
           ${gameOutcomeHtml}
         </div>`
      : '';

  const factions = computeAliveFactionSummary(state.ir, effPlayers);
  const advanceBlocked =
    Boolean(ttCtx) ||
    Boolean(gameOutcome) ||
    state.evaluation.reactivePrompts.length > 0 ||
    (currentPhase.stage === 'Night' && openPromptsCount > 0);
  const showDirectVoteBtn =
    !ttCtx &&
    !gameOutcome &&
    currentPhase.stage === 'Dawn' &&
    !hasMandatoryDayPrompts &&
    !advanceBlocked;
  const isEvaluationStage =
    !ttCtx && (currentPhase.stage === 'Dawn' || currentPhase.stage === 'Nightfall');

  const dt = cb.dayTimer;
  const dayTimerHtml =
    !ttCtx && !gameOutcome && currentPhase.stage === 'Day'
      ? `<div class="day-timer-bar">
           <div class="day-timer-main">
             ${
               dt.mode === 'countdown'
                 ? `<button type="button" class="btn btn-secondary btn-sm timer-adj-btn" id="timer-minus-btn" title="1 Minute kürzer">−1m</button>`
                 : ''
             }
             <button type="button"
                     class="day-timer-clock-btn ${dt.mode === 'countdown' && dt.remainingSec < 0 ? 'is-overtime' : ''}"
                     id="timer-clock-btn"
                     title="Timer-Dauer / Stoppuhr wählen">
               ${dt.mode === 'stopwatch' ? '⏱️ ∞' : '⏱️'} <span id="day-timer-display">${formatTimerClock(dt.remainingSec)}</span> ▾
             </button>
             ${
               dt.mode === 'countdown'
                 ? `<button type="button" class="btn btn-secondary btn-sm timer-adj-btn" id="timer-plus-btn" title="1 Minute länger">+1m</button>`
                 : ''
             }
             <button type="button" class="btn btn-primary btn-sm" id="timer-toggle-btn">${dt.running ? '⏸' : '▶'}</button>
             <button type="button" class="btn btn-ghost btn-sm" id="timer-reset-btn" title="Zurücksetzen">↺</button>
             ${
               dt.mode === 'countdown'
                 ? `<button type="button" class="btn btn-ghost btn-sm" id="timer-mute-btn" title="${dt.muted ? 'Ton einschalten' : 'Ton stumm'}">${dt.muted ? '🔇' : '🔊'}</button>`
                 : ''
             }
           </div>
           ${
             dt.pickerOpen
               ? `<div class="timer-preset-row">
                    ${[60, 120, 180, 300, 480, 600]
                      .map((sec) => {
                        const mins = sec / 60;
                        const active = dt.mode === 'countdown' && dt.defaultSec === sec;
                        return `<button type="button" class="btn btn-sm ${active ? 'btn-accent' : 'btn-secondary'}" data-timer-preset="${sec}">${mins}m</button>`;
                      })
                      .join('')}
                    <button type="button" class="btn btn-sm ${dt.mode === 'stopwatch' ? 'btn-accent' : 'btn-secondary'}" id="timer-stopwatch-btn" title="Hochzähl-Modus">∞</button>
                    <form class="timer-custom-form" id="timer-custom-form">
                      <input type="number" id="timer-custom-min" min="1" max="60" placeholder="Min" inputmode="numeric" aria-label="Eigene Minuten" />
                      <button type="submit" class="btn btn-primary btn-sm">✓</button>
                    </form>
                  </div>`
               : ''
           }
         </div>`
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
      <div class="phase-strip">
        <div class="phase-strip-left">
          <h2>${esc(stageTextMap[effPhase.stage] ?? effPhase.stage)}</h2>
          ${
            factions.length > 0
              ? `<div class="faction-hud">${factions.map((f) => `<span class="faction-pill" title="${esc(f.label)}">${f.icon} ${f.count}</span>`).join('')}</div>`
              : ''
          }
        </div>
        <div class="btn-row-compact">
          <button type="button"
                  class="btn btn-sm ${cb.roomControls.drawerOpen || cb.roomControls.compassActive ? 'btn-accent' : 'btn-ghost'}"
                  id="toggle-play-rot-btn"
                  title="Raum drehen / Kompass">🧭</button>
          <button type="button" class="btn btn-ghost btn-sm" id="undo-btn" ${state.log.length === 0 ? 'disabled' : ''}>↩ Undo</button>
        </div>
      </div>
      ${
        cb.roomControls.drawerOpen
          ? `<div class="room-rot-bar is-play-drawer" role="group" aria-label="Raum drehen">
               <button type="button" class="btn btn-secondary btn-sm" id="play-rot-ccw-btn" title="45° gegen Uhrzeigersinn">⟲</button>
               <input type="range" id="play-rot-slider" class="room-rot-slider" min="0" max="355" step="5" value="${cb.roomControls.rotationDeg}" aria-label="Raum-Drehung in Grad" />
               <button type="button" class="btn btn-secondary btn-sm" id="play-rot-cw-btn" title="45° im Uhrzeigersinn">⟳</button>
               <span class="room-rot-deg" id="play-rot-deg-label">${cb.roomControls.rotationDeg}°</span>
               <button type="button" class="btn btn-sm ${cb.roomControls.compassActive ? 'btn-accent' : 'btn-secondary'}" id="play-compass-btn" title="Live-Handy-Kompass">🧭</button>
               ${
                 cb.roomControls.compassActive
                   ? `<button type="button" class="btn btn-secondary btn-sm" id="play-north-btn" title="Aktuelle Blickrichtung einnorden">⌖ Einnorden</button>`
                   : ''
               }
             </div>`
          : ''
      }

      ${isEvaluationStage || Boolean(gameOutcome) ? `${alertsHtml}${activePromptHtml}${advanceHtml}` : `${dayTimerHtml}${activePromptHtml}${advanceHtml}${alertsHtml}`}
    </div>
  `;

  container.querySelector('#undo-btn')?.addEventListener('click', cb.onUndo);
  container.querySelector('#toggle-play-rot-btn')?.addEventListener('click', cb.roomControls.onToggleDrawer);
  container.querySelector('#play-rot-ccw-btn')?.addEventListener('click', () => cb.onRotateRoom(-45));
  container.querySelector('#play-rot-cw-btn')?.addEventListener('click', () => cb.onRotateRoom(45));
  container.querySelector('#play-compass-btn')?.addEventListener('click', cb.roomControls.onToggleCompass);
  container.querySelector('#play-north-btn')?.addEventListener('click', cb.roomControls.onCalibrateNorth);
  container.querySelector<HTMLInputElement>('#play-rot-slider')?.addEventListener('input', (ev) => {
    const val = Number((ev.currentTarget as HTMLInputElement).value);
    if (Number.isFinite(val)) cb.onSetRoomRotation(val);
  });
  container.querySelector('#advance-phase-btn')?.addEventListener('click', cb.onAdvancePhase);
  container.querySelector('#skip-to-vote-btn')?.addEventListener('click', cb.onAdvanceToVote);
  container.querySelector('#win-new-round-btn')?.addEventListener('click', cb.onStartNewRound);

  container.querySelector('#timer-minus-btn')?.addEventListener('click', () => cb.dayTimer.onAdjust(-60));
  container.querySelector('#timer-plus-btn')?.addEventListener('click', () => cb.dayTimer.onAdjust(60));
  container.querySelector('#timer-clock-btn')?.addEventListener('click', cb.dayTimer.onTogglePicker);
  container.querySelector('#timer-toggle-btn')?.addEventListener('click', cb.dayTimer.onToggle);
  container.querySelector('#timer-reset-btn')?.addEventListener('click', cb.dayTimer.onReset);
  container.querySelector('#timer-mute-btn')?.addEventListener('click', cb.dayTimer.onToggleMute);
  container.querySelector('#timer-stopwatch-btn')?.addEventListener('click', () => cb.dayTimer.onSetMode('stopwatch'));
  container.querySelectorAll<HTMLElement>('[data-timer-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sec = Number(btn.dataset.timerPreset);
      if (Number.isFinite(sec) && sec > 0) cb.dayTimer.onSetPreset(sec);
    });
  });
  container.querySelector<HTMLFormElement>('#timer-custom-form')?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const inp = container.querySelector<HTMLInputElement>('#timer-custom-min');
    const mins = Number(inp?.value ?? '');
    if (Number.isFinite(mins) && mins >= 1 && mins <= 60) {
      cb.dayTimer.onSetPreset(Math.round(mins * 60));
    }
  });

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
    container.querySelector('#tt-rebase-actor-btn')?.addEventListener('click', (ev) => {
      const actorId = (ev.currentTarget as HTMLElement).dataset.newActor;
      if (actorId) cb.onRebaseTimeTravelActor(actorId);
    });
    container.querySelector('#tt-fork-btn')?.addEventListener('click', cb.onForkTimeTravel);
    container.querySelector('#tt-delete-btn')?.addEventListener('click', cb.onDeleteTimeTravel);
    container.querySelector('#tt-exit-btn')?.addEventListener('click', cb.onExitTimeTravel);
    container.querySelectorAll<HTMLElement>('[data-tt-inspect-player]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pId = btn.dataset.ttInspectPlayer;
        if (pId) cb.onInspectPlayer(pId);
      });
    });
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
}
