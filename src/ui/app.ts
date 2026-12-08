import {
  loadPersistedState,
  persistConfig,
  persistHouseRules,
  persistLog,
} from '../storage/idb.ts';
import {
  addPlayer,
  addRoleFromCatalog,
  addSeat,
  advancePhase,
  applyDMOverride,
  assignRole,
  assignSlotToPlayer,
  clearDeck,
  clearSeats,
  commitCurrentPrompt,
  commitLynchVotes,
  commitSpatialDrop,
  createInitialStore,
  decrementDeckSlot,
  deleteFactById,
  getActivePrompt,
  incrementDeckSlot,
  joinSeatGroup,
  loadFreiburgDeckPreset,
  loadFreiburgExamplePreset,
  matchSeatsToDeckCount,
  mergeDeckSlots,
  mergeCatalogRoleIntoSlot,
  moveDeckSlot,
  moveSeatGroup,
  moveSeatToFreeSpace,
  removeLastSeat,
  removePlayer,
  removeRole,
  renamePlayer,
  reorderDeckSlot,
  reorderSeatPosition,
  resetGame,
  resetSeatsToCircle,
  rotateSeatGroup,
  selectPrompt,
  selectSeatGroup,
  setDmView,
  setSetupStep,
  skipCurrentPrompt,
  startGame,
  swapTwoSeats,
  toggleCallDeadRoles,
  toggleLynchTarget,
  toggleSinkInactive,
  toggleTargetSelection,
  undoLastFact,
  ungroupSeatGroup,
  updateHouseRules,
  type AppTab,
  type DmView,
  type StoreState,
} from '../store/gameStore.ts';
import { renderActionBar } from './actionBar.ts';
import { renderCircleSvg } from './circleSvg.ts';
import { renderDslView } from './dslView.ts';
import { renderLogView } from './logView.ts';
import { renderProvenancePanel } from './provenanceDrawer.ts';

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function mountApp(root: HTMLElement): void {
  let state: StoreState = createInitialStore();
  let lastViewKey = '';

  const update = (
    next: StoreState,
    options?: { saveLog?: boolean; saveRules?: boolean; keepNameInputFocus?: boolean },
  ): void => {
    const configChanged =
      next.setupDeck !== state.setupDeck ||
      next.callDeadRoles !== state.callDeadRoles ||
      next.sinkInactiveRoles !== state.sinkInactiveRoles ||
      next.setupStep !== state.setupStep ||
      next.activeView !== state.activeView ||
      next.roomLayout !== state.roomLayout;

    state = next;
    render({ keepNameInputFocus: options?.keepNameInputFocus });

    if (options?.saveLog !== false) {
      void persistLog(state.log);
    }
    if (options?.saveRules) {
      void persistHouseRules(state.customHouseRules);
    }
    if (configChanged) {
      void persistConfig({
        setupDeck: state.setupDeck,
        callDeadRoles: state.callDeadRoles,
        sinkInactiveRoles: state.sinkInactiveRoles,
        setupStep: state.setupStep,
        activeView: state.activeView,
        roomLayout: state.roomLayout,
      });
    }
  };

  const render = (renderOpts?: { keepNameInputFocus?: boolean }): void => {
    const activePrompt = getActivePrompt(state);
    const { currentPhase, players } = state.evaluation;
    const hasStarted = currentPhase.day > 0;
    const viewKey = `${state.activeTab}:${state.activeView}`;
    const prevScrollY = window.scrollY;
    const activeDom = document.activeElement as HTMLElement | null;
    const focusedRenamePlayerId = activeDom?.dataset?.renamePlayer ?? null;
    const totalDeckCards = state.setupDeck.reduce((sum, s) => sum + s.count, 0);
    const diagCount = state.ir.errors.length + state.ir.ambiguities.length;
    const canStartOrEnterPlay =
      hasStarted ||
      (players.length >= 2 &&
        diagCount === 0 &&
        (totalDeckCards > 0 || players.some((p) => p.roles.length > 0)));

    root.innerHTML = `
      <div class="app-shell">
        <header class="topbar">
          <div class="brand">
            <img src="./icon.svg" alt="" class="brand-icon" width="26" height="26" />
            <div>
              <h1>Werwolf DM</h1>
              <span class="brand-sub">Spielleiter-Assistent</span>
            </div>
          </div>
          <nav class="tab-nav" aria-label="Bereiche">
            <button type="button" class="tab-btn ${state.activeTab === 'circle' ? 'is-active' : ''}" data-tab="circle">Kreis</button>
            <button type="button" class="tab-btn ${state.activeTab === 'log' ? 'is-active' : ''}" data-tab="log">Log (${state.log.length})</button>
            <button type="button" class="tab-btn ${state.activeTab === 'dsl' ? 'is-active' : ''}" data-tab="dsl">DSL</button>
          </nav>
        </header>

        ${
          state.lastNotice
            ? `<div class="notice-bar" role="status">${esc(state.lastNotice)}</div>`
            : ''
        }

        <main class="main-area" id="main-area"></main>
      </div>
    `;

    root.querySelectorAll<HTMLElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as AppTab;
        update({ ...state, activeTab: tab }, { saveLog: false });
      });
    });

    const mainEl = root.querySelector<HTMLElement>('#main-area')!;

    if (state.activeTab === 'circle') {
      const stepperHtml = `
        <nav class="phase-stepper" aria-label="DM-Phasen">
          <button type="button"
                  class="phase-pill ${state.activeView === 'seats' ? 'is-active' : ''}"
                  data-dm-view="seats">
            1. Sitzplan (${players.length})
          </button>
          <button type="button"
                  class="phase-pill ${state.activeView === 'deck' ? 'is-active' : ''}"
                  data-dm-view="deck">
            2. Rollen (${totalDeckCards})
          </button>
          <button type="button"
                  class="phase-pill ${state.activeView === 'play' ? 'is-active' : ''}"
                  data-dm-view="play"
                  ${!canStartOrEnterPlay ? 'disabled' : ''}>
            3. Spiel
          </button>
        </nav>
      `;

      const actionBarCallbacks = {
        onSetDmView: (view: DmView) => update(setDmView(state, view), { saveLog: false }),
        onSetSetupStep: (step: 'deck' | 'seats') =>
          update(setSetupStep(state, step), { saveLog: false }),
        onAddRoleFromCatalog: (roleId: string) =>
          update(addRoleFromCatalog(state, roleId), { saveLog: false }),
        onIncrementSlot: (slotId: string) =>
          update(incrementDeckSlot(state, slotId), { saveLog: false }),
        onDecrementSlot: (slotId: string) =>
          update(decrementDeckSlot(state, slotId), { saveLog: false }),
        onMergeDeckSlots: (srcId: string, targetId: string) =>
          update(mergeDeckSlots(state, srcId, targetId), { saveLog: false }),
        onMergeRoleIntoSlot: (roleId: string, slotId: string) =>
          update(mergeCatalogRoleIntoSlot(state, roleId, slotId), { saveLog: false }),
        onReorderDeckSlot: (fromId: string, toId: string, position: 'before' | 'after' = 'before') =>
          update(reorderDeckSlot(state, fromId, toId, position), { saveLog: false }),
        onMoveDeckSlot: (slotId: string, delta: -1 | 1) =>
          update(moveDeckSlot(state, slotId, delta), { saveLog: false }),
        onToggleCallDeadRoles: () => update(toggleCallDeadRoles(state), { saveLog: false }),
        onToggleSinkInactive: () => update(toggleSinkInactive(state), { saveLog: false }),
        onLoadFreiburgDeck: () => update(loadFreiburgDeckPreset(state), { saveLog: false }),
        onClearDeck: () => update(clearDeck(state), { saveLog: false }),
        onOpenDslTab: () => update({ ...state, activeTab: 'dsl' }, { saveLog: false }),
        onAddSeat: () => update(addSeat(state)),
        onRemoveLastSeat: () => update(removeLastSeat(state)),
        onMatchSeatsToDeck: () => update(matchSeatsToDeckCount(state)),
        onRenamePlayer: (playerId: string, name: string) =>
          update(renamePlayer(state, playerId, name)),
        onResetSeatsToCircle: () => update(resetSeatsToCircle(state), { saveLog: false }),
        onRotateSeatGroup: (groupId: string) =>
          update(rotateSeatGroup(state, groupId, 45), { saveLog: false }),
        onUngroupSeatGroup: (groupId: string) =>
          update(ungroupSeatGroup(state, groupId), { saveLog: false }),
        onAddPlayer: (name: string) =>
          update(addPlayer(state, name), { keepNameInputFocus: true }),
        onRemovePlayer: (id: string) => update(removePlayer(state, id)),
        onReorderSeat: (fromId: string, toId: string, pos: 'before' | 'after' = 'before') =>
          update(reorderSeatPosition(state, fromId, toId, pos)),
        onClearSeats: () => update(clearSeats(state)),
        onSelectSetupPlayer: (id: string) =>
          update(
            { ...state, selectedSetupPlayerId: id, selectedGroupId: null },
            { saveLog: false },
          ),
        onAssignSlotToPlayer: (pId: string, slotId: string) =>
          update(assignSlotToPlayer(state, pId, slotId)),
        onRemoveRole: (pId: string, rId: string) => update(removeRole(state, pId, rId)),
        onLoadPreset: () => update(loadFreiburgExamplePreset(state)),
        onResetGame: () => update(resetGame(state)),
        onStartGame: () => update(startGame(state)),
        onAdvancePhase: () => update(advancePhase(state)),
        onUndo: () => update(undoLastFact(state)),
        onSelectPrompt: (key: string) => update(selectPrompt(state, key), { saveLog: false }),
        onToggleTarget: (tId: string, max: number) =>
          update(toggleTargetSelection(state, tId, max), { saveLog: false }),
        onCommitPrompt: () => update(commitCurrentPrompt(state)),
        onSkipPrompt: () => update(skipCurrentPrompt(state)),
        onToggleLynch: (tId: string) => update(toggleLynchTarget(state, tId), { saveLog: false }),
        onCommitLynch: () => update(commitLynchVotes(state)),
        onSkipLynch: () => update(commitLynchVotes(state, [])),
        onInspectPlayer: (pId: string) =>
          update({ ...state, inspectedPlayerId: pId }, { saveLog: false }),
      };

      if (state.activeView === 'deck') {
        // Phase 2: Pure Roles & Order deck builder WITHOUT circle pane
        mainEl.innerHTML = `
          ${stepperHtml}
          <div class="phase1-wrap" id="sidebar-pane"></div>
        `;
        mainEl.querySelectorAll<HTMLElement>('[data-dm-view]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const view = btn.dataset.dmView as DmView;
            if (view) update(setDmView(state, view), { saveLog: false });
          });
        });
        const sidebarPane = mainEl.querySelector<HTMLElement>('#sidebar-pane')!;
        renderActionBar(sidebarPane, state, activePrompt, actionBarCallbacks);
      } else {
        // Phase 1 (Sitzplan) & Phase 3 (Spiel): Room/Circle + ActionBar / Inspector
        mainEl.innerHTML = `
          ${stepperHtml}
          <div class="circle-layout">
            <div class="circle-pane" id="circle-pane"></div>
            <aside class="sidebar-pane" id="sidebar-pane"></aside>
          </div>
        `;

        mainEl.querySelectorAll<HTMLElement>('[data-dm-view]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const view = btn.dataset.dmView as DmView;
            if (view) update(setDmView(state, view), { saveLog: false });
          });
        });

        const circlePane = mainEl.querySelector<HTMLElement>('#circle-pane')!;
        const sidebarPane = mainEl.querySelector<HTMLElement>('#sidebar-pane')!;
        const isPlayView = state.activeView === 'play';

        renderCircleSvg(circlePane, state, isPlayView ? activePrompt : null, {
          onSelectPlayer: (playerId) => {
            if (!isPlayView) {
              update(
                { ...state, selectedSetupPlayerId: playerId, selectedGroupId: null },
                { saveLog: false },
              );
              return;
            }
            if (state.inspectedPlayerId) {
              update(
                {
                  ...state,
                  inspectedPlayerId: state.inspectedPlayerId === playerId ? null : playerId,
                },
                { saveLog: false },
              );
              return;
            }
            if (activePrompt && !activePrompt.isDeadBluff && !activePrompt.isRevealOnly) {
              if (activePrompt.allowedTargetIds.includes(playerId)) {
                update(
                  toggleTargetSelection(state, playerId, activePrompt.prompt.select.max),
                  { saveLog: false },
                );
              }
              return;
            }
            if (currentPhase.stage === 'Vote') {
              const p = state.evaluation.players.find((pl) => pl.playerId === playerId);
              if (p?.alive) {
                update(toggleLynchTarget(state, playerId), { saveLog: false });
                return;
              }
            }
            update({ ...state, inspectedPlayerId: playerId }, { saveLog: false });
          },
          onInspectPlayer: (playerId) => {
            update(
              {
                ...state,
                inspectedPlayerId: state.inspectedPlayerId === playerId ? null : playerId,
              },
              { saveLog: false },
            );
          },
          onSwapSeats: (a, b) => {
            update(swapTwoSeats(state, a, b));
          },
          onJoinSeatGroup: (playerId, targetGroupId, insertIndex) => {
            update(joinSeatGroup(state, playerId, targetGroupId, insertIndex), { saveLog: false });
          },
          onMoveSeatToFreeSpace: (playerId, x, y) => {
            update(moveSeatToFreeSpace(state, playerId, x, y), { saveLog: false });
          },
          onMoveSeatGroup: (groupId, x, y) => {
            update(moveSeatGroup(state, groupId, x, y), { saveLog: false });
          },
          onRotateSeatGroup: (groupId) => {
            update(rotateSeatGroup(state, groupId, 45), { saveLog: false });
          },
          onSelectSeatGroup: (groupId) => {
            update(selectSeatGroup(state, groupId), { saveLog: false });
          },
          onDropSlotOnPlayer: (playerId, slotId) => {
            update(assignSlotToPlayer(state, playerId, slotId));
          },
          onSpatialDrop: (targetId, commitImmediately) => {
            update(commitSpatialDrop(state, targetId, commitImmediately));
          },
        });

        const showingInspector =
          isPlayView &&
          renderProvenancePanel(sidebarPane, state, {
            onClose: () => update({ ...state, inspectedPlayerId: null }, { saveLog: false }),
            onDMOverride: (action, targetId, reason, tag) =>
              update(applyDMOverride(state, action, targetId, reason, tag)),
            onAssignRole: (pId, rId) => update(assignRole(state, pId, rId)),
            onRemoveRole: (pId, rId) => update(removeRole(state, pId, rId)),
            onRenamePlayer: (pId, name) => update(renamePlayer(state, pId, name)),
          });

        if (!showingInspector) {
          renderActionBar(sidebarPane, state, isPlayView ? activePrompt : null, actionBarCallbacks);
        }
      }
    } else if (state.activeTab === 'log') {
      renderLogView(mainEl, state, {
        onDeleteFact: (factId) => update(deleteFactById(state, factId)),
        onImportLog: (facts) =>
          update(
            createInitialStore(facts, state.customHouseRules, {
              setupDeck: state.setupDeck,
              callDeadRoles: state.callDeadRoles,
              sinkInactiveRoles: state.sinkInactiveRoles,
              setupStep: state.setupStep,
              activeView: state.activeView,
              roomLayout: state.roomLayout,
            }),
          ),
      });
    } else {
      renderDslView(mainEl, state, {
        onApplyHouseRules: (src) =>
          update(updateHouseRules(state, src), { saveLog: false, saveRules: true }),
      });
    }

    if (viewKey === lastViewKey) {
      window.scrollTo(0, prevScrollY);
    } else {
      window.scrollTo(0, 0);
      lastViewKey = viewKey;
    }

    if (renderOpts?.keepNameInputFocus) {
      const nameInput = root.querySelector<HTMLInputElement>('#player-name-input');
      nameInput?.focus({ preventScroll: true });
    } else if (focusedRenamePlayerId) {
      const escaped = focusedRenamePlayerId.replace(/["\\]/g, '\\$&');
      const renameInput = root.querySelector<HTMLInputElement>(
        `[data-rename-player="${escaped}"]`,
      );
      renameInput?.focus({ preventScroll: true });
    }
  };

  render();

  void loadPersistedState().then((persisted) => {
    if ((persisted.log && persisted.log.length > 0) || persisted.houseRules || persisted.config) {
      state = createInitialStore(
        persisted.log ?? [],
        persisted.houseRules ?? '',
        persisted.config ?? undefined,
      );
      render();
    }
  });
}
