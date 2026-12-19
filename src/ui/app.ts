import type { SeerMode } from '../dsl/ir.ts';
import { detectGameOutcome } from '../engine/outcome.ts';
import { areRolelessSeatsDisabled } from '../engine/scheduler.ts';
import {
  loadPersistedState,
  persistAuditLog,
  persistConfig,
  persistHouseRules,
  persistLog,
} from '../storage/idb.ts';
import {
  addPlayer,
  addRoleFromCatalog,
  addSeat,
  adjustDeckCheckCount,
  advancePhase,
  applyDeckCheckCounts,
  applyDMOverride,
  assignRole,
  assignSlotToPlayer,
  cancelAssignConflict,
  cancelDeckCheckMode,
  clearCompletedPrompt,
  clearDeck,
  clearSeats,
  clearTargetSelection,
  commitCurrentPrompt,
  commitLynchVotes,
  commitSpatialDrop,
  completeRoleReassign,
  confirmAssignConflictKeepBoth,
  createInitialStore,
  decrementDeckSlot,
  deleteFactById,
  deleteTimeTravelFact,
  enterDeckCheckMode,
  enterTimeTravel,
  exitTimeTravel,
  fillRemainingSeatsWithPassiveRole,
  forkFromTimeTravel,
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
  openAssignConflict,
  rebaseTimeTravelActor,
  rebaseTimeTravelFact,
  removeLastSeat,
  removePlayer,
  removeRole,
  renamePlayer,
  reorderDeckSlot,
  reorderSeatPosition,
  resetGame,
  resetSeatsToCircle,
  rotateRoom,
  selectOrAutoCommitTarget,
  selectPrompt,
  selectSeatGroup,
  setDmView,
  setInfoRoleId,
  setRoomRotation,
  setSeatGroupRotation,
  setSeerMode,
  setSetupStep,
  skipCurrentPrompt,
  startAssignConflictReassign,
  startGame,
  startGameFromDeck,
  startNewRoundKeepTable,
  swapSeatsHot,
  swapTwoSeats,
  toggleCallDeadRoles,
  toggleInspectMode,
  toggleLynchTarget,
  toggleSinkInactive,
  toggleWakeOverlay,
  undoLastFact,
  undoLayoutChange,
  ungroupSeatGroup,
  updateHouseRules,
  type AppTab,
  type DmView,
  type StoreState,
} from '../store/gameStore.ts';
import { getTimeTravelContext } from '../store/timeline.ts';
import { renderActionBar } from './actionBar.ts';
import { renderCircleSvg, type WakeOverlayModel } from './circleSvg.ts';
import { renderDslView } from './dslView.ts';
import { renderLogView } from './logView.ts';
import { renderProvenancePanel } from './provenanceDrawer.ts';
import { renderTimelineRail } from './timelineRail.ts';

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function playTimerChime(muted: boolean): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([180, 80, 180]);
    }
  } catch {
    // ignore vibration errors
  }
  if (muted) return;
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { readonly webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    const freqs = [587.33, 880];
    freqs.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.16);
      gain.gain.setValueAtTime(0.001, now + i * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.18, now + i * 0.16 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.16 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.16);
      osc.stop(now + i * 0.16 + 0.38);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 900);
  } catch {
    // ignore audio restrictions
  }
}

export function mountApp(root: HTMLElement): void {
  let state: StoreState = createInitialStore();
  let lastViewKey = '';
  let openBugReportOnLog = false;
  let seatSwapMode = false;
  let seatSwapFirstId: string | null = null;
  let roomRotDrawerOpen = false;
  let dismissedWakePromptInstanceKey: string | null = null;
  let compassActive = false;
  let compassNorthHeading: number | null = null;
  let compassLastHeading: number | null = null;
  let compassDeltaDeg = 0;
  let compassLastUpdateMs = 0;
  let compassEventName: 'deviceorientationabsolute' | 'deviceorientation' | null = null;
  let compassListener: ((ev: DeviceOrientationEvent) => void) | null = null;
  let compassSensorSeen = false;
  let compassWarnTimer: number | null = null;
  let timerDefaultSec = 180;
  let timerMode: 'countdown' | 'stopwatch' = 'countdown';
  let timerMuted = false;
  let timerPickerOpen = false;
  let timerPausedSec = 180;
  let timerRunning = false;
  let timerEndAtMs = 0;
  let timerStartedAtMs = 0;
  let timerElapsedBaseMs = 0;
  let timerLastDay = 0;
  let timerExpiredAlerted = false;
  let timerInterval: number | null = null;
  let wakeLockSentinel: WakeLockSentinel | null = null;

  const acquireWakeLock = (): void => {
    try {
      const nav = navigator as Navigator & {
        readonly wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> };
      };
      if (nav.wakeLock && !wakeLockSentinel) {
        void nav.wakeLock
          .request('screen')
          .then((sentinel) => {
            wakeLockSentinel = sentinel;
            sentinel.addEventListener('release', () => {
              if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
            });
          })
          .catch(() => {});
      }
    } catch {
      // ignore wakeLock errors
    }
  };

  const releaseWakeLock = (): void => {
    if (wakeLockSentinel) {
      const s = wakeLockSentinel;
      wakeLockSentinel = null;
      void s.release().catch(() => {});
    }
  };

  const getTimerRemainingSec = (): number => {
    if (!timerRunning) return timerPausedSec;
    if (timerMode === 'countdown') {
      const diffMs = timerEndAtMs - Date.now();
      return diffMs >= 0 ? Math.ceil(diffMs / 1000) : Math.floor(diffMs / 1000);
    }
    return Math.floor((timerElapsedBaseMs + (Date.now() - timerStartedAtMs)) / 1000);
  };

  const formatClockText = (sec: number): string => {
    const neg = sec < 0;
    const s = Math.abs(Math.trunc(sec));
    return `${neg ? '-' : ''}${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
  };

  const shortestAngleDelta = (fromDeg: number, toDeg: number): number => {
    let diff = ((toDeg - fromDeg + 540) % 360) - 180;
    if (diff < -180) diff += 360;
    return diff;
  };

  const stopCompass = (): void => {
    if (compassListener && compassEventName) {
      window.removeEventListener(compassEventName, compassListener);
    }
    if (compassWarnTimer !== null) {
      window.clearTimeout(compassWarnTimer);
      compassWarnTimer = null;
    }
    compassListener = null;
    compassEventName = null;
    compassActive = false;
    compassNorthHeading = null;
    compassDeltaDeg = 0;
  };

  const calibrateCompassNorth = (): void => {
    if (compassLastHeading !== null) {
      compassNorthHeading = compassLastHeading;
      compassDeltaDeg = 0;
      state = { ...state, lastNotice: 'Aktuelle Richtung eingenordet.' };
      render();
    } else {
      compassNorthHeading = null;
      compassDeltaDeg = 0;
      state = { ...state, lastNotice: 'Warte auf Kompass-Signal zum Einnorden…' };
      render();
    }
  };

  const toggleCompass = async (): Promise<void> => {
    if (compassActive) {
      stopCompass();
      state = { ...state, lastNotice: 'Handy-Kompass deaktiviert.' };
      render();
      return;
    }
    if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
      state = { ...state, lastNotice: 'Kein Kompass-Sensor erkannt — manuelle Drehung bleibt aktiv.' };
      render();
      return;
    }
    const doeCtor = DeviceOrientationEvent as unknown as {
      readonly requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof doeCtor.requestPermission === 'function') {
      try {
        const perm = await doeCtor.requestPermission();
        if (perm !== 'granted') {
          state = { ...state, lastNotice: 'Kompass-Zugriff abgelehnt — manuelle Drehung bleibt aktiv.' };
          render();
          return;
        }
      } catch {
        state = { ...state, lastNotice: 'Kompass-Zugriff nicht verfügbar — manuelle Drehung bleibt aktiv.' };
        render();
        return;
      }
    }

    compassActive = true;
    compassNorthHeading = null;
    compassLastHeading = null;
    compassDeltaDeg = 0;
    compassSensorSeen = false;
    compassLastUpdateMs = 0;
    compassEventName = 'ondeviceorientationabsolute' in window
      ? 'deviceorientationabsolute'
      : 'deviceorientation';

    compassListener = (ev: DeviceOrientationEvent): void => {
      const webkitHeading = (ev as DeviceOrientationEvent & { readonly webkitCompassHeading?: number })
        .webkitCompassHeading;
      const heading =
        typeof webkitHeading === 'number' && Number.isFinite(webkitHeading)
          ? webkitHeading
          : typeof ev.alpha === 'number' && Number.isFinite(ev.alpha)
            ? (360 - ev.alpha) % 360
            : null;
      if (heading === null) return;
      compassSensorSeen = true;
      if (compassWarnTimer !== null) {
        window.clearTimeout(compassWarnTimer);
        compassWarnTimer = null;
      }
      compassLastHeading = heading;
      if (compassNorthHeading === null) {
        compassNorthHeading = heading;
        compassDeltaDeg = 0;
        return;
      }
      const nextDelta = shortestAngleDelta(heading, compassNorthHeading);
      const now = Date.now();
      const activeEl = document.activeElement;
      const typing = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');
      const hasOverlay = Boolean(root.querySelector('#fullscreen-reveal-overlay, #fullscreen-wake-overlay'));
      if (
        typing ||
        hasOverlay ||
        state.activeTab !== 'circle' ||
        state.activeView !== 'play' ||
        now - compassLastUpdateMs < 140 ||
        Math.abs(shortestAngleDelta(compassDeltaDeg, nextDelta)) < 3
      ) {
        return;
      }
      compassDeltaDeg = nextDelta;
      compassLastUpdateMs = now;
      render();
    };
    window.addEventListener(compassEventName, compassListener);
    compassWarnTimer = window.setTimeout(() => {
      compassWarnTimer = null;
      if (compassActive && !compassSensorSeen) {
        stopCompass();
        state = { ...state, lastNotice: 'Kein Kompass-Sensor erkannt — manuelle Drehung bleibt aktiv.' };
        render();
      }
    }, 1200);
    state = { ...state, lastNotice: 'Kompass aktiv — mit „⌖ Einnorden“ ausrichten.' };
    render();
  };

  const persistAllConfig = (): void => {
    void persistConfig({
      setupDeck: state.setupDeck,
      callDeadRoles: state.callDeadRoles,
      wakeOverlayEnabled: state.wakeOverlayEnabled,
      sinkInactiveRoles: state.sinkInactiveRoles,
      seerMode: state.seerMode,
      setupStep: state.setupStep,
      activeView: state.activeView,
      roomLayout: state.roomLayout,
      timerDefaultSec,
      timerMode,
      timerMuted,
    });
  };

  const stopDayTimer = (): void => {
    if (timerRunning) {
      timerPausedSec = getTimerRemainingSec();
      if (timerMode === 'stopwatch') {
        timerElapsedBaseMs += Date.now() - timerStartedAtMs;
      }
      timerRunning = false;
    }
    if (timerInterval !== null) {
      window.clearInterval(timerInterval);
      timerInterval = null;
    }
    releaseWakeLock();
  };

  const syncDayTimerDom = (): void => {
    const sec = getTimerRemainingSec();
    const disp = root.querySelector<HTMLElement>('#day-timer-display');
    if (disp) {
      disp.textContent = formatClockText(sec);
    }
    const clockBtn = root.querySelector<HTMLElement>('#timer-clock-btn');
    if (clockBtn) {
      clockBtn.classList.toggle('is-overtime', timerMode === 'countdown' && sec < 0);
    }
    const tog = root.querySelector<HTMLElement>('#timer-toggle-btn');
    if (tog) {
      tog.textContent = timerRunning ? '⏸' : '▶';
    }
  };

  const toggleDayTimer = (): void => {
    if (timerRunning) {
      stopDayTimer();
      syncDayTimerDom();
      return;
    }
    timerPickerOpen = false;
    const curSec = timerPausedSec;
    if (timerMode === 'countdown') {
      const startSec = curSec <= 0 ? timerDefaultSec : curSec;
      timerPausedSec = startSec;
      timerEndAtMs = Date.now() + startSec * 1000;
      timerExpiredAlerted = startSec <= 0;
    } else {
      timerElapsedBaseMs = Math.max(0, curSec) * 1000;
      timerStartedAtMs = Date.now();
    }
    timerRunning = true;
    acquireWakeLock();
    timerInterval = window.setInterval(() => {
      const cur = getTimerRemainingSec();
      if (timerMode === 'countdown' && cur <= 0 && !timerExpiredAlerted) {
        timerExpiredAlerted = true;
        playTimerChime(timerMuted);
      }
      syncDayTimerDom();
    }, 250);
    render();
  };

  const update = (
    next: StoreState,
    options?: { saveLog?: boolean; saveRules?: boolean; keepNameInputFocus?: boolean },
  ): void => {
    const configChanged =
      next.setupDeck !== state.setupDeck ||
      next.callDeadRoles !== state.callDeadRoles ||
      next.wakeOverlayEnabled !== state.wakeOverlayEnabled ||
      next.sinkInactiveRoles !== state.sinkInactiveRoles ||
      next.seerMode !== state.seerMode ||
      next.setupStep !== state.setupStep ||
      next.activeView !== state.activeView ||
      next.roomLayout !== state.roomLayout;
    const auditChanged = next.auditLog !== state.auditLog;

    if (next.activeView !== 'seats') {
      seatSwapMode = false;
      seatSwapFirstId = null;
    }

    state = next;
    render({ keepNameInputFocus: options?.keepNameInputFocus });

    if (options?.saveLog !== false) {
      void persistLog(state.log);
    }
    if (auditChanged) {
      void persistAuditLog(state.auditLog);
    }
    if (options?.saveRules) {
      void persistHouseRules(state.customHouseRules);
    }
    if (configChanged) {
      persistAllConfig();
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

    if (currentPhase.stage !== 'Day') {
      if (timerRunning) stopDayTimer();
      timerPickerOpen = false;
    } else if (currentPhase.day !== timerLastDay) {
      stopDayTimer();
      timerLastDay = currentPhase.day;
      timerElapsedBaseMs = 0;
      timerPausedSec = timerMode === 'countdown' ? timerDefaultSec : 0;
      timerExpiredAlerted = false;
      timerPickerOpen = false;
    }

    const showTopbarNewRound = state.activeTab === 'circle' && state.activeView === 'play';

    root.innerHTML = `
      <div class="app-shell">
        <header class="topbar">
          <div class="brand">
            <img src="./icon.svg" alt="" class="brand-icon" width="26" height="26" />
            <h1>Werwolf DM</h1>
          </div>
          <nav class="tab-nav" aria-label="Bereiche">
            ${
              showTopbarNewRound
                ? `<button type="button" class="tab-btn tab-btn-compact" id="topbar-new-round-btn" title="Neue Runde (Sitzplan & Deck behalten)">🔁 Neu</button>`
                : ''
            }
            <button type="button" class="tab-btn ${state.activeTab === 'circle' ? 'is-active' : ''}" data-tab="circle">Tisch</button>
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

    root.querySelector('#topbar-new-round-btn')?.addEventListener('click', () => {
      stopDayTimer();
      update(startNewRoundKeepTable(state));
    });

    root.querySelectorAll<HTMLElement>('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab as AppTab;
        if (tab !== 'log') openBugReportOnLog = false;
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
            Sitzplan (${players.length})
          </button>
          <button type="button"
                  class="phase-pill ${state.activeView === 'deck' ? 'is-active' : ''}"
                  data-dm-view="deck">
            Rollen (${totalDeckCards})
          </button>
          <button type="button"
                  class="phase-pill ${state.activeView === 'play' ? 'is-active' : ''}"
                  data-dm-view="play"
                  ${!canStartOrEnterPlay ? 'disabled' : ''}>
            Spiel
          </button>
        </nav>
      `;

      const isCheckMode = state.activeView === 'deck' && state.deckCheck.active;
      const totalCheckedCards = isCheckMode
        ? state.setupDeck.reduce((sum, s) => sum + (state.deckCheck.checkedCounts[s.id] ?? 0), 0)
        : 0;
      const allCheckMatched =
        isCheckMode &&
        totalDeckCards > 0 &&
        state.setupDeck.every((s) => (state.deckCheck.checkedCounts[s.id] ?? 0) === s.count);
      const syncBtnConfig =
        state.activeView === 'seats'
          ? {
              label: hasStarted ? '▶ Zum Spiel' : 'Deck bauen →',
              cls: 'btn-accent',
              disabled: false,
            }
          : state.activeView === 'deck'
            ? isCheckMode
              ? {
                  label: allCheckMatched ? '▶ Runde starten' : '▶ Check übernehmen & starten',
                  cls: 'btn-accent',
                  disabled: totalCheckedCards === 0 || players.length < 2 || diagCount > 0,
                }
              : {
                  label: hasStarted ? '▶ Zum Spiel' : '▶ Runde starten',
                  cls: 'btn-accent',
                  disabled: !hasStarted && !canStartOrEnterPlay,
                }
            : {
                label: '🔁 Neue Runde',
                cls: 'btn-secondary',
                disabled: false,
              };

      const syncBarHtml = `
        <div class="view-sync-bar">
          <button type="button"
                  class="btn ${syncBtnConfig.cls} view-sync-btn"
                  id="sync-primary-btn"
                  ${syncBtnConfig.disabled ? 'disabled' : ''}>
            ${esc(syncBtnConfig.label)}
          </button>
        </div>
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
        onToggleWakeOverlay: () => update(toggleWakeOverlay(state), { saveLog: false }),
        onToggleSinkInactive: () => update(toggleSinkInactive(state), { saveLog: false }),
        onSetSeerMode: (mode: SeerMode) => update(setSeerMode(state, mode), { saveLog: false }),
        onLoadFreiburgDeck: () => update(loadFreiburgDeckPreset(state), { saveLog: false }),
        onClearDeck: () => update(clearDeck(state), { saveLog: false }),
        onFillRemainingWithPassive: () =>
          update(fillRemainingSeatsWithPassiveRole(state), { saveLog: false }),
        onEnterDeckCheck: () => update(enterDeckCheckMode(state), { saveLog: false }),
        onCancelDeckCheck: () => update(cancelDeckCheckMode(state), { saveLog: false }),
        onAdjustDeckCheck: (slotId: string, delta: 1 | -1) =>
          update(adjustDeckCheckCount(state, slotId, delta), { saveLog: false }),
        onApplyDeckCheck: () => update(applyDeckCheckCounts(state), { saveLog: false }),
        onOpenDslTab: () => update({ ...state, activeTab: 'dsl' }, { saveLog: false }),
        onAddSeat: () => update(addSeat(state)),
        onRemoveLastSeat: () => update(removeLastSeat(state)),
        onMatchSeatsToDeck: () => update(matchSeatsToDeckCount(state)),
        onRenamePlayer: (playerId: string, name: string) =>
          update(renamePlayer(state, playerId, name)),
        onResetSeatsToCircle: () => update(resetSeatsToCircle(state), { saveLog: false }),
        onSetRoomRotation: (deg: number) => {
          if (compassActive && compassLastHeading !== null) {
            compassNorthHeading = compassLastHeading;
            compassDeltaDeg = 0;
          }
          update(setRoomRotation(state, deg), { saveLog: false });
        },
        onRotateRoom: (delta: number) => {
          if (compassActive && compassLastHeading !== null) {
            compassNorthHeading = compassLastHeading;
            compassDeltaDeg = 0;
          }
          update(rotateRoom(state, delta), { saveLog: false });
        },
        onToggleSeatSwapMode: () => {
          seatSwapMode = !seatSwapMode;
          seatSwapFirstId = null;
          render();
        },
        onUngroupSeatGroup: (groupId: string) =>
          update(ungroupSeatGroup(state, groupId), { saveLog: false }),
        onUndoLayout: () => update(undoLayoutChange(state), { saveLog: false }),
        onAddPlayer: (name: string) =>
          update(addPlayer(state, name), { keepNameInputFocus: true }),
        onRemovePlayer: (id: string) => update(removePlayer(state, id)),
        onReorderSeat: (fromId: string, toId: string, pos: 'before' | 'after' = 'before') =>
          update(reorderSeatPosition(state, fromId, toId, pos)),
        onClearSeats: () => update(clearSeats(state)),
        onClearAllTable: () => update(resetGame(state)),
        onSelectSetupPlayer: (id: string) =>
          update(
            { ...state, selectedSetupPlayerId: id || null, selectedGroupId: null },
            { saveLog: false },
          ),
        onAssignSlotToPlayer: (pId: string, slotId: string) =>
          update(assignSlotToPlayer(state, pId, slotId)),
        onRemoveRole: (pId: string, rId: string) => update(removeRole(state, pId, rId)),
        onLoadPreset: () => update(loadFreiburgExamplePreset(state)),
        onResetGame: () => update(resetGame(state)),
        onStartGame: () => update(startGame(state)),
        onAdvancePhase: () => update(advancePhase(state)),
        onAdvanceToVote: () => update(advancePhase(state, { skipToVote: true })),
        onUndo: () => update(undoLastFact(state)),
        onSelectPrompt: (key: string) => update(selectPrompt(state, key), { saveLog: false }),
        onClearCompletedPrompt: (key: string) => update(clearCompletedPrompt(state, key)),
        onToggleTarget: (tId: string) => {
          const next = selectOrAutoCommitTarget(state, tId);
          update(next, { saveLog: next.log !== state.log });
        },
        onCommitPrompt: () => update(commitCurrentPrompt(state)),
        onSkipPrompt: () => update(skipCurrentPrompt(state)),
        onToggleLynch: (tId: string) => update(toggleLynchTarget(state, tId), { saveLog: false }),
        onCommitLynch: () => update(commitLynchVotes(state)),
        onSkipLynch: () => update(commitLynchVotes(state, [])),
        onInspectPlayer: (pId: string) =>
          update({ ...state, inspectedPlayerId: pId }, { saveLog: false }),
        onSetInfoRole: (rId: string | null) =>
          update(setInfoRoleId(state, rId), { saveLog: false }),
        onRebaseTimeTravel: () => update(rebaseTimeTravelFact(state)),
        onRebaseTimeTravelActor: (newActorId: string) =>
          update(rebaseTimeTravelActor(state, newActorId)),
        onForkTimeTravel: () => update(forkFromTimeTravel(state)),
        onDeleteTimeTravel: () => update(deleteTimeTravelFact(state)),
        onExitTimeTravel: () => update(exitTimeTravel(state), { saveLog: false }),
        onStartNewRound: () => {
          stopDayTimer();
          update(startNewRoundKeepTable(state));
        },
        seatSwapMode,
        roomControls: {
          rotationDeg: state.roomLayout.roomRotation ?? 0,
          compassActive,
          drawerOpen: roomRotDrawerOpen,
          onToggleDrawer: () => {
            roomRotDrawerOpen = !roomRotDrawerOpen;
            render();
          },
          onToggleCompass: () => {
            void toggleCompass();
          },
          onCalibrateNorth: calibrateCompassNorth,
        },
        dayTimer: {
          remainingSec: getTimerRemainingSec(),
          defaultSec: timerDefaultSec,
          mode: timerMode,
          running: timerRunning,
          muted: timerMuted,
          pickerOpen: timerPickerOpen,
          onAdjust: (deltaSec: number) => {
            if (timerMode !== 'countdown') return;
            if (timerRunning) {
              const nextEnd = Math.max(Date.now() + 10_000, timerEndAtMs + deltaSec * 1000);
              timerEndAtMs = nextEnd;
              if (nextEnd > Date.now()) timerExpiredAlerted = false;
              syncDayTimerDom();
            } else {
              const nextSec = Math.max(30, timerPausedSec + deltaSec);
              timerPausedSec = nextSec;
              if (!timerExpiredAlerted) {
                timerDefaultSec = nextSec;
                persistAllConfig();
              }
              timerExpiredAlerted = false;
              render();
            }
          },
          onSetPreset: (sec: number) => {
            stopDayTimer();
            timerMode = 'countdown';
            timerDefaultSec = sec;
            timerPausedSec = sec;
            timerExpiredAlerted = false;
            timerPickerOpen = false;
            persistAllConfig();
            render();
          },
          onSetMode: (mode: 'countdown' | 'stopwatch') => {
            stopDayTimer();
            timerMode = mode;
            timerElapsedBaseMs = 0;
            timerPausedSec = mode === 'countdown' ? timerDefaultSec : 0;
            timerExpiredAlerted = false;
            timerPickerOpen = false;
            persistAllConfig();
            render();
          },
          onToggle: toggleDayTimer,
          onReset: () => {
            stopDayTimer();
            timerElapsedBaseMs = 0;
            timerPausedSec = timerMode === 'countdown' ? timerDefaultSec : 0;
            timerExpiredAlerted = false;
            render();
          },
          onToggleMute: () => {
            timerMuted = !timerMuted;
            persistAllConfig();
            render();
          },
          onTogglePicker: () => {
            timerPickerOpen = !timerPickerOpen;
            render();
          },
        },
      };

      const wireTopSyncControls = (): void => {
        mainEl.querySelectorAll<HTMLElement>('[data-dm-view]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const view = btn.dataset.dmView as DmView;
            if (view) update(setDmView(state, view), { saveLog: false });
          });
        });
        mainEl.querySelector('#sync-primary-btn')?.addEventListener('click', () => {
          if (state.activeView === 'seats') {
            update(setDmView(state, hasStarted ? 'play' : 'deck'), { saveLog: false });
          } else if (state.activeView === 'deck') {
            update(hasStarted ? setDmView(state, 'play') : startGameFromDeck(state), {
              saveLog: !hasStarted,
            });
          } else {
            stopDayTimer();
            update(startNewRoundKeepTable(state));
          }
        });
      };

      if (state.activeView === 'deck') {
        // Phase 2: Pure Roles & Order deck builder WITHOUT circle pane
        mainEl.innerHTML = `
          ${stepperHtml}
          ${syncBarHtml}
          <div class="phase1-wrap" id="sidebar-pane"></div>
        `;
        wireTopSyncControls();
        const sidebarPane = mainEl.querySelector<HTMLElement>('#sidebar-pane')!;
        renderActionBar(sidebarPane, state, activePrompt, actionBarCallbacks);
      } else {
        const isPlayView = state.activeView === 'play';
        const ttCtx = isPlayView ? getTimeTravelContext(state) : null;
        const gameOutcome =
          isPlayView && !ttCtx ? detectGameOutcome(state.ir, state.evaluation) : null;
        if (gameOutcome && timerRunning) {
          stopDayTimer();
        }

        mainEl.innerHTML = `
          ${stepperHtml}
          ${isPlayView ? '' : syncBarHtml}
          <div class="circle-layout">
            ${
              isPlayView
                ? `<div class="circle-pane is-play-stage">
                     <div class="play-stage-grid">
                       <aside class="timeline-rail" id="timeline-rail" aria-label="Verlauf"></aside>
                       <div class="circle-stage" id="circle-pane"></div>
                     </div>
                   </div>`
                : `<div class="circle-pane" id="circle-pane"></div>`
            }
            <aside class="sidebar-pane" id="sidebar-pane"></aside>
          </div>
        `;

        wireTopSyncControls();

        if (isPlayView) {
          const railEl = mainEl.querySelector<HTMLElement>('#timeline-rail')!;
          renderTimelineRail(railEl, state, {
            onSelectPastFact: (factId) => update(enterTimeTravel(state, factId), { saveLog: false }),
            onSelectOpenPrompt: (key) => update(selectPrompt(state, key), { saveLog: false }),
            onReturnToHead: () => update(exitTimeTravel(state), { saveLog: false }),
            onOpenRawLog: () => update({ ...state, activeTab: 'log' }, { saveLog: false }),
          });
        }

        const circlePane = mainEl.querySelector<HTMLElement>('#circle-pane')!;
        const sidebarPane = mainEl.querySelector<HTMLElement>('#sidebar-pane')!;

        const wakeInstanceKey =
          isPlayView && activePrompt
            ? `${currentPhase.day}:${currentPhase.stage}:${activePrompt.promptId}:${activePrompt.actorId}`
            : null;
        const wakeOverlay: WakeOverlayModel | null = (() => {
          if (
            !state.wakeOverlayEnabled ||
            !isPlayView ||
            ttCtx ||
            gameOutcome ||
            state.pendingRoleReassign !== null ||
            !activePrompt ||
            activePrompt.completed ||
            !wakeInstanceKey ||
            dismissedWakePromptInstanceKey === wakeInstanceKey ||
            state.selectedTargetIds.length > 0 ||
            state.inspectedPlayerId !== null ||
            state.inspectMode
          ) {
            return null;
          }
          const roles = activePrompt.assignRoles ?? [activePrompt.roleId];
          const primaryRole = state.ir.roles[roles[0] ?? activePrompt.roleId];
          const icons = roles.map((r) => state.ir.roles[r]?.icon ?? '🎭').join(' ');
          const roleTitle = activePrompt.isRoleAssign
            ? roles.join(' + ')
            : (primaryRole?.name ?? activePrompt.roleId);
          const stageLabel =
            currentPhase.stage === 'Night'
              ? `🌙 Nacht ${currentPhase.day}`
              : currentPhase.stage === 'Day'
                ? `☀️ Tag ${currentPhase.day}`
                : `${currentPhase.stage} ${currentPhase.day}`;
          const badgeText = activePrompt.isDeadBluff
            ? '💀 Tot (Schein)'
            : activePrompt.isRoleAssign
              ? '➕ Zuweisen'
              : activePrompt.promptId.startsWith('on_drug:')
                ? '💊 Auf Drogen'
                : activePrompt.isRevealOnly
                  ? '👁️ Nur N1'
                  : undefined;
          return {
            phaseLabel: stageLabel,
            badgeText,
            icons,
            roleTitle,
            promptLabel: activePrompt.prompt.label,
            accentColor: primaryRole?.color ?? '#38bdf8',
            isDeadBluff: activePrompt.isDeadBluff,
          };
        })();

        renderCircleSvg(
          circlePane,
          state,
          isPlayView && !ttCtx ? activePrompt : null,
          {
            onSelectPlayer: (playerId) => {
              if (!isPlayView) {
                if (seatSwapMode) {
                  if (!seatSwapFirstId) {
                    seatSwapFirstId = playerId;
                    render();
                  } else if (seatSwapFirstId === playerId) {
                    seatSwapFirstId = null;
                    render();
                  } else {
                    const a = seatSwapFirstId;
                    seatSwapFirstId = null;
                    seatSwapMode = false;
                    update(swapSeatsHot(state, a, playerId));
                  }
                  return;
                }
                update(
                  { ...state, selectedSetupPlayerId: playerId, selectedGroupId: null },
                  { saveLog: false },
                );
                return;
              }
              if (ttCtx) {
                if (!state.inspectMode && ttCtx.editable && ttCtx.allowedTargetIds.includes(playerId)) {
                  const next = selectOrAutoCommitTarget(state, playerId);
                  update(next, { saveLog: next.log !== state.log });
                } else {
                  update(
                    {
                      ...state,
                      inspectedPlayerId: state.inspectedPlayerId === playerId ? null : playerId,
                    },
                    { saveLog: false },
                  );
                }
                return;
              }
              if (gameOutcome) {
                update(
                  {
                    ...state,
                    inspectedPlayerId: state.inspectedPlayerId === playerId ? null : playerId,
                  },
                  { saveLog: false },
                );
                return;
              }
              if (state.inspectMode || state.inspectedPlayerId) {
                update(
                  {
                    ...state,
                    inspectedPlayerId: state.inspectedPlayerId === playerId ? null : playerId,
                  },
                  { saveLog: false },
                );
                return;
              }
              if (state.pendingRoleReassign?.step === 'pick_new_holder') {
                if (state.pendingRoleReassign.allowedNewHolderIds.includes(playerId)) {
                  update(completeRoleReassign(state, playerId));
                }
                return;
              }
              if (activePrompt && !activePrompt.isDeadBluff && !activePrompt.isRevealOnly) {
                if (activePrompt.isRoleAssign && !activePrompt.completed && activePrompt.assignRoles) {
                  const targetPlayer = state.evaluation.players.find((pl) => pl.playerId === playerId);
                  if (
                    targetPlayer &&
                    targetPlayer.alive &&
                    targetPlayer.roles.length > 0 &&
                    !state.selectedTargetIds.includes(playerId) &&
                    !activePrompt.assignRoles.every((r) => targetPlayer.roles.includes(r))
                  ) {
                    update(openAssignConflict(state, playerId), { saveLog: false });
                    return;
                  }
                }
                if (activePrompt.allowedTargetIds.includes(playerId)) {
                  const next = selectOrAutoCommitTarget(state, playerId);
                  update(next, { saveLog: next.log !== state.log });
                }
                return;
              }
              if (currentPhase.stage === 'Vote') {
                const p = state.evaluation.players.find((pl) => pl.playerId === playerId);
                const rolelessDisabled = areRolelessSeatsDisabled(
                  state.ir,
                  state.evaluation,
                  state.setupDeck,
                );
                if (p?.alive && (!rolelessDisabled || p.roles.length > 0)) {
                  update(commitLynchVotes(state, [playerId]));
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
            onToggleInspectMode: () => update(toggleInspectMode(state), { saveLog: false }),
            onSkipPrompt: () => update(skipCurrentPrompt(state)),
            onCommitPrompt: () => update(commitCurrentPrompt(state)),
            onCancelInspectSelection: () => update(clearTargetSelection(state), { saveLog: false }),
            onSkipLynch: () => update(commitLynchVotes(state, [])),
            onSetInfoRole: (rId) => update(setInfoRoleId(state, rId), { saveLog: false }),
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
            onSetSeatGroupRotation: (groupId, degrees) => {
              update(setSeatGroupRotation(state, groupId, degrees), { saveLog: false });
            },
            onSelectSeatGroup: (groupId) => {
              update(selectSeatGroup(state, groupId), { saveLog: false });
            },
            onDropSlotOnPlayer: (playerId, slotId) => {
              update(assignSlotToPlayer(state, playerId, slotId));
            },
            onSpatialDrop: (targetIds, commitImmediately) => {
              update(commitSpatialDrop(state, targetIds, commitImmediately));
            },
            onConfirmAssignReassign: () =>
              update(startAssignConflictReassign(state), { saveLog: false }),
            onConfirmAssignKeepBoth: () =>
              update(confirmAssignConflictKeepBoth(state)),
            onCancelAssignConflict: () =>
              update(cancelAssignConflict(state), { saveLog: false }),
            onPickReassignHolder: (playerId) =>
              update(completeRoleReassign(state, playerId)),
          },
          ttCtx
            ? {
                evaluation: ttCtx.evalAfter,
                allowedTargetIds: ttCtx.editable ? ttCtx.allowedTargetIds : [],
                isTimeTravel: true,
                isLynch: ttCtx.fact.kind === 'Lynched',
              }
            : undefined,
          {
            compassDeltaDeg,
            swapMode: seatSwapMode,
            swapFirstId: seatSwapFirstId,
            wakeOverlay,
            onDismissWakeOverlay: () => {
              if (wakeInstanceKey) {
                dismissedWakePromptInstanceKey = wakeInstanceKey;
                render();
              }
            },
          },
        );

        const showingInspector =
          isPlayView &&
          renderProvenancePanel(
            sidebarPane,
            state,
            {
              onClose: () => update({ ...state, inspectedPlayerId: null }, { saveLog: false }),
              onDMOverride: (action, targetId, reason, tag) =>
                update(applyDMOverride(state, action, targetId, reason, tag)),
              onAssignRole: (pId, rId) => update(assignRole(state, pId, rId)),
              onRemoveRole: (pId, rId) => update(removeRole(state, pId, rId)),
              onRenamePlayer: (pId, name) => update(renamePlayer(state, pId, name)),
              onSwapSeatHot: (pA, pB) => update(swapSeatsHot(state, pA, pB)),
            },
            ttCtx
              ? { evaluationOverride: ttCtx.evalAfter, timeTravelTitle: ttCtx.title }
              : undefined,
          );

        if (!showingInspector) {
          renderActionBar(sidebarPane, state, isPlayView ? activePrompt : null, actionBarCallbacks);
        }
      }
    } else if (state.activeTab === 'log') {
      const initialOpenBugReport = openBugReportOnLog;
      openBugReportOnLog = false;
      renderLogView(
        mainEl,
        state,
        {
          onDeleteFact: (factId) => update(deleteFactById(state, factId)),
          onJumpToFact: (factId) =>
            update(
              { ...enterTimeTravel(state, factId), activeTab: 'circle', activeView: 'play' },
              { saveLog: false },
            ),
          onImportPayload: (payload) => {
            const nextRules = payload.customHouseRules ?? state.customHouseRules;
            const rulesChanged =
              payload.customHouseRules !== undefined &&
              payload.customHouseRules !== state.customHouseRules;
            update(
              createInitialStore(
                payload.facts,
                nextRules,
                {
                  setupDeck: state.setupDeck,
                  callDeadRoles: state.callDeadRoles,
                  wakeOverlayEnabled: state.wakeOverlayEnabled,
                  sinkInactiveRoles: state.sinkInactiveRoles,
                  seerMode: state.seerMode,
                  setupStep: state.setupStep,
                  activeView: state.activeView,
                  roomLayout: state.roomLayout,
                  ...(payload.config ?? {}),
                },
                payload.auditLog ?? [],
              ),
              { saveRules: rulesChanged },
            );
          },
          onCloseLog: () => {
            openBugReportOnLog = false;
            update({ ...state, activeTab: 'circle' }, { saveLog: false });
          },
        },
        { initialOpenBugReport },
      );
    } else {
      renderDslView(mainEl, state, {
        onApplyHouseRules: (src) =>
          update(updateHouseRules(state, src), { saveLog: false, saveRules: true }),
        onOpenLogView: () => {
          openBugReportOnLog = false;
          update({ ...state, activeTab: 'log' }, { saveLog: false });
        },
        onOpenBugReport: () => {
          openBugReportOnLog = true;
          update({ ...state, activeTab: 'log' }, { saveLog: false });
        },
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
    if (persisted.config) {
      if (
        typeof persisted.config.timerDefaultSec === 'number' &&
        persisted.config.timerDefaultSec > 0
      ) {
        timerDefaultSec = persisted.config.timerDefaultSec;
      }
      if (
        persisted.config.timerMode === 'countdown' ||
        persisted.config.timerMode === 'stopwatch'
      ) {
        timerMode = persisted.config.timerMode;
      }
      if (typeof persisted.config.timerMuted === 'boolean') {
        timerMuted = persisted.config.timerMuted;
      }
      timerPausedSec = timerMode === 'countdown' ? timerDefaultSec : 0;
    }
    if (
      (persisted.log && persisted.log.length > 0) ||
      persisted.houseRules ||
      persisted.config ||
      (persisted.auditLog && persisted.auditLog.length > 0)
    ) {
      state = createInitialStore(
        persisted.log ?? [],
        persisted.houseRules ?? '',
        persisted.config ?? undefined,
        persisted.auditLog ?? [],
      );
      render();
    }
  });
}
