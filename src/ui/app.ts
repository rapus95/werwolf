import {
  loadPersistedState,
  persistConfig,
  persistHouseRules,
  persistLog,
} from '../storage/idb.ts';
import {
  addPlayer,
  addRoleFromCatalog,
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
  loadFreiburgDeckPreset,
  loadFreiburgExamplePreset,
  mergeDeckSlots,
  mergeCatalogRoleIntoSlot,
  moveDeckSlot,
  removePlayer,
  removeRole,
  reorderDeckSlot,
  reorderSeatPosition,
  resetGame,
  selectPrompt,
  setSetupStep,
  skipCurrentPrompt,
  startGame,
  swapTwoSeats,
  toggleCallDeadRoles,
  toggleLynchTarget,
  toggleSinkInactive,
  toggleTargetSelection,
  undoLastFact,
  updateHouseRules,
  type AppTab,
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
      next.setupStep !== state.setupStep;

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
      });
    }
  };

  const render = (renderOpts?: { keepNameInputFocus?: boolean }): void => {
    const activePrompt = getActivePrompt(state);
    const { currentPhase, players } = state.evaluation;
    const isSetup = currentPhase.day === 0;
    const dmPhase: 1 | 2 | 3 = isSetup ? (state.setupStep === 'deck' ? 1 : 2) : 3;
    const viewKey = `${state.activeTab}:${dmPhase}`;
    const prevScrollY = window.scrollY;
    const totalDeckCards = state.setupDeck.reduce((sum, s) => sum + s.count, 0);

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
                  class="phase-pill ${dmPhase === 1 ? 'is-active' : ''}"
                  data-dm-phase="deck"
                  ${!isSetup ? 'disabled' : ''}>
            1. Rollen (${totalDeckCards})
          </button>
          <button type="button"
                  class="phase-pill ${dmPhase === 2 ? 'is-active' : ''}"
                  data-dm-phase="seats"
                  ${!isSetup ? 'disabled' : ''}>
            2. Sitzkreis (${players.length})
          </button>
          <button type="button"
                  class="phase-pill ${dmPhase === 3 ? 'is-active' : ''}"
                  ${isSetup ? 'disabled' : ''}>
            3. Spiel
          </button>
        </nav>
      `;

      const actionBarCallbacks = {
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
        onAddPlayer: (name: string) =>
          update(addPlayer(state, name), { keepNameInputFocus: true }),
        onRemovePlayer: (id: string) => update(removePlayer(state, id)),
        onReorderSeat: (fromId: string, toId: string, pos: 'before' | 'after' = 'before') =>
          update(reorderSeatPosition(state, fromId, toId, pos)),
        onClearSeats: () => update(clearSeats(state)),
        onSelectSetupPlayer: (id: string) =>
          update({ ...state, selectedSetupPlayerId: id }, { saveLog: false }),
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

      if (dmPhase === 1) {
        // Phase 1: Pure Roles & Order deck builder WITHOUT circle pane
        mainEl.innerHTML = `
          ${stepperHtml}
          <div class="phase1-wrap" id="sidebar-pane"></div>
        `;
        mainEl.querySelectorAll<HTMLElement>('[data-dm-phase]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const step = btn.dataset.dmPhase as 'deck' | 'seats';
            if (step) update(setSetupStep(state, step), { saveLog: false });
          });
        });
        const sidebarPane = mainEl.querySelector<HTMLElement>('#sidebar-pane')!;
        renderActionBar(sidebarPane, state, activePrompt, actionBarCallbacks);
      } else {
        // Phase 2 (Sitzkreis) & Phase 3 (Spiel): Circle + ActionBar / Inspector
        mainEl.innerHTML = `
          ${stepperHtml}
          <div class="circle-layout">
            <div class="circle-pane" id="circle-pane"></div>
            <aside class="sidebar-pane" id="sidebar-pane"></aside>
          </div>
        `;

        mainEl.querySelectorAll<HTMLElement>('[data-dm-phase]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const step = btn.dataset.dmPhase as 'deck' | 'seats';
            if (step && isSetup) update(setSetupStep(state, step), { saveLog: false });
          });
        });

        const circlePane = mainEl.querySelector<HTMLElement>('#circle-pane')!;
        const sidebarPane = mainEl.querySelector<HTMLElement>('#sidebar-pane')!;

        renderCircleSvg(circlePane, state, activePrompt, {
          onSelectPlayer: (playerId) => {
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
            if (isSetup) {
              update({ ...state, selectedSetupPlayerId: playerId }, { saveLog: false });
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
          onDropSlotOnPlayer: (playerId, slotId) => {
            update(assignSlotToPlayer(state, playerId, slotId));
          },
          onSpatialDrop: (targetId, commitImmediately) => {
            update(commitSpatialDrop(state, targetId, commitImmediately));
          },
        });

        const showingInspector = renderProvenancePanel(sidebarPane, state, {
          onClose: () => update({ ...state, inspectedPlayerId: null }, { saveLog: false }),
          onDMOverride: (action, targetId, reason, tag) =>
            update(applyDMOverride(state, action, targetId, reason, tag)),
          onAssignRole: (pId, rId) => update(assignRole(state, pId, rId)),
          onRemoveRole: (pId, rId) => update(removeRole(state, pId, rId)),
        });

        if (!showingInspector) {
          renderActionBar(sidebarPane, state, activePrompt, actionBarCallbacks);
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
