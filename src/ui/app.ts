import { loadPersistedState, persistHouseRules, persistLog } from '../storage/idb.ts';
import {
  addPlayer,
  addRoleFromCatalog,
  advancePhase,
  applyDMOverride,
  assignRole,
  assignSlotToPlayer,
  clearDeck,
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
  mergeCatalogRoleIntoSlot,
  moveDeckSlot,
  removePlayer,
  removeRole,
  reorderDeckSlot,
  resetGame,
  selectPrompt,
  setSetupStep,
  skipCurrentPrompt,
  startGame,
  swapTwoSeats,
  toggleCallDeadRoles,
  toggleLynchTarget,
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
  let mergeTargetSlotId: string | null = null;

  const update = (next: StoreState, options?: { saveLog?: boolean; saveRules?: boolean }): void => {
    state = next;
    if (mergeTargetSlotId && !state.setupDeck.some((s) => s.id === mergeTargetSlotId)) {
      mergeTargetSlotId = null;
    }
    render();
    if (options?.saveLog !== false) {
      void persistLog(state.log);
    }
    if (options?.saveRules) {
      void persistHouseRules(state.customHouseRules);
    }
  };

  const render = (): void => {
    const activePrompt = getActivePrompt(state);
    const { currentPhase } = state.evaluation;
    const isSetup = currentPhase.day === 0;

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
      mainEl.innerHTML = `
        <div class="circle-layout">
          <div class="circle-pane" id="circle-pane"></div>
          <aside class="sidebar-pane" id="sidebar-pane"></aside>
        </div>
      `;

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
        renderActionBar(sidebarPane, state, activePrompt, mergeTargetSlotId, {
          onSetSetupStep: (step) => update(setSetupStep(state, step), { saveLog: false }),
          onAddRoleFromCatalog: (roleId) =>
            update(addRoleFromCatalog(state, roleId), { saveLog: false }),
          onIncrementSlot: (slotId) => update(incrementDeckSlot(state, slotId), { saveLog: false }),
          onDecrementSlot: (slotId) => update(decrementDeckSlot(state, slotId), { saveLog: false }),
          onMergeRoleIntoSlot: (roleId, slotId) =>
            update(mergeCatalogRoleIntoSlot(state, roleId, slotId), { saveLog: false }),
          onReorderDeckSlot: (fromId, toId) =>
            update(reorderDeckSlot(state, fromId, toId), { saveLog: false }),
          onMoveDeckSlot: (slotId, delta) =>
            update(moveDeckSlot(state, slotId, delta), { saveLog: false }),
          onToggleCallDeadRoles: () => update(toggleCallDeadRoles(state), { saveLog: false }),
          onLoadFreiburgDeck: () => update(loadFreiburgDeckPreset(state), { saveLog: false }),
          onClearDeck: () => update(clearDeck(state), { saveLog: false }),
          onOpenDslTab: () => update({ ...state, activeTab: 'dsl' }, { saveLog: false }),
          onSetMergeTargetSlot: (slotId) => {
            mergeTargetSlotId = slotId;
            render();
          },
          onAddPlayer: (name) => update(addPlayer(state, name)),
          onRemovePlayer: (id) => update(removePlayer(state, id)),
          onSelectSetupPlayer: (id) =>
            update({ ...state, selectedSetupPlayerId: id }, { saveLog: false }),
          onAssignSlotToPlayer: (pId, slotId) => update(assignSlotToPlayer(state, pId, slotId)),
          onRemoveRole: (pId, rId) => update(removeRole(state, pId, rId)),
          onLoadPreset: () => update(loadFreiburgExamplePreset(state)),
          onResetGame: () => update(resetGame(state)),
          onStartGame: () => update(startGame(state)),
          onAdvancePhase: () => update(advancePhase(state)),
          onUndo: () => update(undoLastFact(state)),
          onSelectPrompt: (key) => update(selectPrompt(state, key), { saveLog: false }),
          onToggleTarget: (tId, max) =>
            update(toggleTargetSelection(state, tId, max), { saveLog: false }),
          onCommitPrompt: () => update(commitCurrentPrompt(state)),
          onSkipPrompt: () => update(skipCurrentPrompt(state)),
          onToggleLynch: (tId) => update(toggleLynchTarget(state, tId), { saveLog: false }),
          onCommitLynch: () => update(commitLynchVotes(state)),
          onSkipLynch: () => update(commitLynchVotes(state, [])),
          onInspectPlayer: (pId) => update({ ...state, inspectedPlayerId: pId }, { saveLog: false }),
        });
      }
    } else if (state.activeTab === 'log') {
      renderLogView(mainEl, state, {
        onDeleteFact: (factId) => update(deleteFactById(state, factId)),
        onImportLog: (facts) => update(createInitialStore(facts, state.customHouseRules)),
      });
    } else {
      renderDslView(mainEl, state, {
        onApplyHouseRules: (src) =>
          update(updateHouseRules(state, src), { saveLog: false, saveRules: true }),
      });
    }
  };

  render();

  void loadPersistedState().then((persisted) => {
    if ((persisted.log && persisted.log.length > 0) || persisted.houseRules) {
      state = createInitialStore(persisted.log ?? [], persisted.houseRules ?? '');
      render();
    }
  });
}
