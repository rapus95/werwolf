import { getAuraStructForPlayer } from '../engine/datalog.ts';
import { dispatchMethod } from '../engine/dispatch.ts';
import type { ScheduledPrompt } from '../engine/types.ts';
import type { SetupStep, StoreState } from '../store/gameStore.ts';

export type ActionBarCallbacks = {
  readonly onSetSetupStep: (step: SetupStep) => void;
  readonly onAddRoleFromCatalog: (roleId: string) => void;
  readonly onIncrementSlot: (slotId: string) => void;
  readonly onDecrementSlot: (slotId: string) => void;
  readonly onMergeRoleIntoSlot: (roleId: string, slotId: string) => void;
  readonly onMoveWakeRole: (roleId: string, delta: -1 | 1) => void;
  readonly onToggleCallDeadRoles: () => void;
  readonly onLoadFreiburgDeck: () => void;
  readonly onClearDeck: () => void;
  readonly onAddPlayer: (name: string) => void;
  readonly onRemovePlayer: (playerId: string) => void;
  readonly onSelectSetupPlayer: (playerId: string) => void;
  readonly onAssignSlotToPlayer: (playerId: string, slotId: string) => void;
  readonly onRemoveRole: (playerId: string, roleId: string) => void;
  readonly onLoadPreset: () => void;
  readonly onResetGame: () => void;
  readonly onStartGame: () => void;
  readonly onAdvancePhase: () => void;
  readonly onUndo: () => void;
  readonly onSelectPrompt: (promptKey: string) => void;
  readonly onToggleTarget: (targetId: string, maxTargets: number) => void;
  readonly onCommitPrompt: () => void;
  readonly onSkipPrompt: () => void;
  readonly onToggleLynch: (targetId: string) => void;
  readonly onCommitLynch: () => void;
  readonly onSkipLynch: () => void;
  readonly onInspectPlayer: (playerId: string) => void;
};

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
  const { currentPhase, players, latestReport, voteQuota, morningAnnouncements } = state.evaluation;
  const isSetup = currentPhase.day === 0;

  if (isSetup) {
    const selectedPlayer =
      players.find((p) => p.playerId === state.selectedSetupPlayerId) ?? players[0] ?? null;
    const allRoles = Object.values(state.ir.roles);
    const diagCount = state.ir.errors.length + state.ir.ambiguities.length;
    const totalDeckCards = state.setupDeck.reduce((sum, s) => sum + s.count, 0);

    // Count how many players carry every role of each slot
    const assignedSlotCounts: Record<string, number> = {};
    for (const slot of state.setupDeck) {
      assignedSlotCounts[slot.id] = players.filter((p) =>
        slot.roles.every((r) => p.roles.includes(r)),
      ).length;
    }

    container.innerHTML = `
      <div class="panel-stack">
        <div class="setup-tabs">
          <button type="button" class="setup-tab ${state.setupStep === 'deck' ? 'is-active' : ''}" data-setup-step="deck">
            1. Setup &amp; Deck (${totalDeckCards})
          </button>
          <button type="button" class="setup-tab ${state.setupStep === 'seats' ? 'is-active' : ''}" data-setup-step="seats">
            2. Sitzkreis (${players.length})
          </button>
        </div>

        ${
          state.setupStep === 'deck'
            ? `
          <section class="card">
            <div class="card-head">
              <h2>Rollen-Katalog</h2>
              <span class="badge ${diagCount === 0 ? 'badge-ok' : 'badge-err'}">
                ${diagCount === 0 ? '0 Konflikte' : `${diagCount} Fehler`}
              </span>
            </div>
            <p class="muted">Tap: ins Deck legen · Drag auf Deck-Karte: Kombi-Rolle mergen (z. B. Gerber + Amor).</p>
            <div class="btn-row">
              <button type="button" class="btn btn-secondary btn-sm" id="load-freiburg-deck-btn">Freiburg-Deck</button>
              <button type="button" class="btn btn-ghost btn-sm" id="clear-deck-btn">Deck leeren</button>
              <button type="button" class="btn btn-secondary btn-sm" id="load-preset-btn">10er-Beispiel direkt</button>
            </div>
            <div class="catalog-grid">
              ${allRoles
                .map(
                  (r) => `
                <button type="button"
                        class="catalog-card"
                        draggable="true"
                        data-catalog-role="${esc(r.id)}"
                        style="--chip-color:${r.color}">
                  <span class="deck-icon">${esc(r.icon)}</span>
                  <span class="deck-name">${esc(r.name)}</span>
                </button>`,
                )
                .join('')}
            </div>
          </section>

          <section class="card">
            <div class="card-head">
              <h3>Runden-Deck (${totalDeckCards} Karten)</h3>
              <span class="muted">Tap = +1 · Wegwischen = −1</span>
            </div>
            ${
              state.setupDeck.length === 0
                ? '<p class="muted">Noch keine Karten im Deck. Tippe oben im Katalog auf Rollen.</p>'
                : `<div class="deck-grid">
                    ${state.setupDeck
                      .map((slot) => {
                        const icons = slot.roles
                          .map((rId) => state.ir.roles[rId]?.icon ?? '🎭')
                          .join('');
                        const label = slot.roles.join(' + ');
                        const primaryColor =
                          state.ir.roles[slot.roles[0] ?? '']?.color ?? '#f59e0b';
                        return `
                        <div class="deck-card has-cards"
                             data-deck-slot="${esc(slot.id)}"
                             style="--chip-color:${primaryColor}">
                          <span class="deck-icon">${esc(icons)}</span>
                          <span class="deck-name" title="${esc(label)}">${esc(label)}</span>
                          <span class="deck-count">×${slot.count}</span>
                          <button type="button" class="deck-minus" data-slot-minus="${esc(slot.id)}" title="−1">−</button>
                        </div>`;
                      })
                      .join('')}
                  </div>`
            }
          </section>

          <section class="card">
            <div class="card-head">
              <h3>Aufwachreihenfolge (${state.wakeOrder.length})</h3>
            </div>
            <label class="toggle-row">
              <input type="checkbox" id="call-dead-roles-chk" ${state.callDeadRoles ? 'checked' : ''} />
              <span>Tote Rollen weiter zum Schein aufrufen (Default)</span>
            </label>
            ${
              state.wakeOrder.length === 0
                ? '<p class="muted">Nachtaktive Rollen erscheinen hier automatisch.</p>'
                : `<ol class="wake-list">
                    ${state.wakeOrder
                      .map((rId, idx) => {
                        const r = state.ir.roles[rId];
                        return `
                        <li class="wake-item">
                          <span class="wake-idx">${idx + 1}.</span>
                          <span class="wake-name">${esc(r?.icon ?? '🎭')} ${esc(rId)}</span>
                          <div class="wake-btns">
                            <button type="button" class="btn btn-ghost btn-sm" data-wake-up="${esc(rId)}" ${idx === 0 ? 'disabled' : ''}>↑</button>
                            <button type="button" class="btn btn-ghost btn-sm" data-wake-down="${esc(rId)}" ${idx === state.wakeOrder.length - 1 ? 'disabled' : ''}>↓</button>
                          </div>
                        </li>`;
                      })
                      .join('')}
                  </ol>`
            }
          </section>

          <button type="button" class="btn btn-accent btn-lg" id="goto-seats-btn">
            Weiter zum Sitzkreis (${totalDeckCards} Karten) →
          </button>
          `
            : `
          <section class="card">
            <div class="card-head">
              <h2>Plätze &amp; Karten</h2>
              <button type="button" class="btn btn-ghost btn-sm" id="back-to-deck-btn">← Deck (${totalDeckCards})</button>
            </div>
            <form class="inline-form" id="add-player-form">
              <input type="text" id="player-name-input" placeholder="Name eingeben (z. B. Paulina)" autocomplete="off" />
              <button type="submit" class="btn btn-primary">+ Platz</button>
            </form>
            <div class="btn-row">
              <button type="button" class="btn btn-secondary btn-sm" id="load-preset-btn">Freiburg-Beispiel (10)</button>
              <button type="button" class="btn btn-ghost btn-sm" id="reset-game-btn">Leeren</button>
            </div>
            ${
              players.length > 0
                ? `<div class="player-pills">
                    ${players
                      .map(
                        (p) => `
                      <div class="player-pill ${selectedPlayer?.playerId === p.playerId ? 'is-active' : ''}" data-setup-player="${esc(p.playerId)}">
                        <span>${esc(p.name)}</span>
                        <button type="button" class="pill-x" data-remove-player="${esc(p.playerId)}" title="Entfernen">×</button>
                      </div>`,
                      )
                      .join('')}
                  </div>`
                : '<p class="muted">Noch keine Spieler im Kreis.</p>'
            }
          </section>

          <section class="card">
            <div class="card-head">
              <h3>Runden-Deck (${state.setupDeck.length} Slots)</h3>
              <span class="muted">${selectedPlayer ? `Ziel: <strong>${esc(selectedPlayer.name)}</strong>` : 'Erst Spieler wählen'}</span>
            </div>
            ${
              selectedPlayer && selectedPlayer.roles.length > 0
                ? `<div class="assigned-roles">
                    ${selectedPlayer.roles
                      .map((rId) => {
                        const r = state.ir.roles[rId];
                        return `<button type="button" class="role-chip assigned" data-remove-role="${esc(rId)}" style="--chip-color:${r?.color ?? '#64748b'}">
                          ${esc(r?.icon ?? '🎭')} ${esc(rId)} ×
                        </button>`;
                      })
                      .join('')}
                  </div>`
                : ''
            }
            ${
              state.setupDeck.length === 0
                ? '<p class="muted">Dein Runden-Deck ist leer. Lege unter „1. Setup &amp; Deck“ Karten an.</p>'
                : `<div class="role-palette">
                    ${state.setupDeck
                      .map((slot) => {
                        const icons = slot.roles.map((r) => state.ir.roles[r]?.icon ?? '🎭').join('');
                        const label = slot.roles.join(' + ');
                        const used = assignedSlotCounts[slot.id] ?? 0;
                        const primaryColor =
                          state.ir.roles[slot.roles[0] ?? '']?.color ?? '#64748b';
                        const isOnPlayer =
                          selectedPlayer !== null &&
                          slot.roles.every((r) => selectedPlayer.roles.includes(r));
                        return `
                          <button type="button"
                                  class="role-chip ${isOnPlayer ? 'is-on-player' : ''}"
                                  draggable="true"
                                  data-slot-chip="${esc(slot.id)}"
                                  style="--chip-color:${primaryColor}">
                            <span>${esc(icons)}</span>
                            <span>${esc(label)}</span>
                            <span class="chip-frac">${used}/${slot.count}</span>
                          </button>`;
                      })
                      .join('')}
                  </div>`
            }
          </section>

          <button type="button"
                  class="btn btn-accent btn-lg"
                  id="start-game-btn"
                  ${players.length < 2 || diagCount > 0 ? 'disabled' : ''}>
            ▶ Nacht 1 starten (${players.length} Personen)
          </button>
          `
        }
      </div>
    `;

    container.querySelectorAll<HTMLElement>('[data-setup-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const step = btn.dataset.setupStep as SetupStep;
        if (step) cb.onSetSetupStep(step);
      });
    });

    container.querySelector('#load-freiburg-deck-btn')?.addEventListener('click', cb.onLoadFreiburgDeck);
    container.querySelector('#clear-deck-btn')?.addEventListener('click', cb.onClearDeck);
    container.querySelector('#goto-seats-btn')?.addEventListener('click', () => cb.onSetSetupStep('seats'));
    container.querySelector('#back-to-deck-btn')?.addEventListener('click', () => cb.onSetSetupStep('deck'));
    container.querySelector('#load-preset-btn')?.addEventListener('click', cb.onLoadPreset);
    container.querySelector('#reset-game-btn')?.addEventListener('click', cb.onResetGame);
    container.querySelector('#start-game-btn')?.addEventListener('click', cb.onStartGame);
    container.querySelector('#call-dead-roles-chk')?.addEventListener('change', cb.onToggleCallDeadRoles);

    container.querySelectorAll<HTMLElement>('[data-wake-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = btn.dataset.wakeUp;
        if (r) cb.onMoveWakeRole(r, -1);
      });
    });
    container.querySelectorAll<HTMLElement>('[data-wake-down]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const r = btn.dataset.wakeDown;
        if (r) cb.onMoveWakeRole(r, 1);
      });
    });

    // Katalog cards: Tap -> add to deck; Drag -> merge into DeckSlot!
    container.querySelectorAll<HTMLElement>('[data-catalog-role]').forEach((card) => {
      const roleId = card.dataset.catalogRole;
      if (!roleId) return;
      card.addEventListener('dragstart', (ev) => {
        ev.dataTransfer?.setData('text/stuhlkreis-catalog-role', roleId);
      });
      card.addEventListener('click', () => {
        cb.onAddRoleFromCatalog(roleId);
      });
    });

    // Deck cards: Tap -> +1, Slide away -> -1, Drop Katalog role -> merge!
    container.querySelectorAll<HTMLElement>('[data-slot-minus]').forEach((btn) => {
      btn.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const slotId = btn.dataset.slotMinus;
        if (slotId) cb.onDecrementSlot(slotId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-deck-slot]').forEach((card) => {
      const slotId = card.dataset.deckSlot;
      if (!slotId) return;

      card.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        card.classList.add('is-merge-hover');
      });
      card.addEventListener('dragleave', () => {
        card.classList.remove('is-merge-hover');
      });
      card.addEventListener('drop', (ev) => {
        ev.preventDefault();
        card.classList.remove('is-merge-hover');
        const catalogRole = ev.dataTransfer?.getData('text/stuhlkreis-catalog-role');
        if (catalogRole) {
          cb.onMergeRoleIntoSlot(catalogRole, slotId);
        }
      });

      let startX = 0;
      let startY = 0;
      let swiped = false;
      let active = false;

      card.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        active = true;
        startX = ev.clientX;
        startY = ev.clientY;
        swiped = false;
        card.setPointerCapture(ev.pointerId);
      });

      card.addEventListener('pointermove', (ev) => {
        if (!active) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (Math.hypot(dx, dy) > 28) {
          swiped = true;
          card.style.transform = `translate(${dx * 0.45}px, ${dy * 0.45}px) rotate(${dx * 0.05}deg)`;
          card.style.opacity = '0.55';
        }
      });

      card.addEventListener('pointerup', () => {
        if (!active) return;
        active = false;
        card.style.transform = '';
        card.style.opacity = '';
        if (swiped) {
          cb.onDecrementSlot(slotId);
        } else {
          cb.onIncrementSlot(slotId);
        }
      });

      card.addEventListener('pointercancel', () => {
        active = false;
        card.style.transform = '';
        card.style.opacity = '';
      });
    });

    const form = container.querySelector<HTMLFormElement>('#add-player-form');
    const input = container.querySelector<HTMLInputElement>('#player-name-input');
    form?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (input && input.value.trim()) {
        cb.onAddPlayer(input.value);
        input.value = '';
      }
    });

    container.querySelectorAll<HTMLElement>('[data-setup-player]').forEach((el) => {
      el.addEventListener('click', () => {
        const id = el.dataset.setupPlayer;
        if (id) cb.onSelectSetupPlayer(id);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-remove-player]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const id = btn.dataset.removePlayer;
        if (id) cb.onRemovePlayer(id);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-remove-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const roleId = btn.dataset.removeRole;
        if (roleId && selectedPlayer) cb.onRemoveRole(selectedPlayer.playerId, roleId);
      });
    });

    container.querySelectorAll<HTMLElement>('[data-slot-chip]').forEach((chip) => {
      const slotId = chip.dataset.slotChip;
      if (!slotId) return;
      chip.addEventListener('dragstart', (ev) => {
        ev.dataTransfer?.setData('text/stuhlkreis-slot', slotId);
      });
      chip.addEventListener('click', () => {
        if (selectedPlayer) cb.onAssignSlotToPlayer(selectedPlayer.playerId, slotId);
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

  const nextLabelMap: Record<string, string> = {
    Night: `Junkie-Phase ${currentPhase.day} starten →`,
    Junkie: `Morgengrauen ${currentPhase.day} auswerten →`,
    Dawn: `Tag ${currentPhase.day} starten →`,
    Day: `Zur Abstimmung ${currentPhase.day} →`,
    Vote: `Ohne Hinrichtung weiter →`,
    PostVote: `Nacht ${currentPhase.day + 1} starten →`,
  };

  const promptsQueueHtml =
    state.scheduledPrompts.length > 0
      ? `<div class="queue-list">
          ${state.scheduledPrompts
            .map((sp) => {
              const key = `${sp.promptId}:${sp.actorId}`;
              const isActive =
                activePrompt && !activePrompt.reactive && `${activePrompt.promptId}:${activePrompt.actorId}` === key;
              const actorLabel = sp.isDeadBluff
                ? 'tot'
                : sp.actorIds.length > 1
                  ? `Rudel (${sp.actorIds.join(', ')})`
                  : sp.actorId;
              return `
                <button type="button"
                        class="queue-item ${isActive ? 'is-active' : ''} ${sp.completed ? 'is-done' : ''} ${sp.isDeadBluff ? 'is-bluff' : ''}"
                        data-prompt-key="${esc(key)}">
                  <span class="q-status">${sp.completed ? (sp.skipped ? '⏭' : '✓') : sp.isDeadBluff ? '💀' : '•'}</span>
                  <span class="q-title">${esc(sp.roleId)}: ${esc(actorLabel)}</span>
                </button>`;
            })
            .join('')}
        </div>`
      : '';

  let activePromptHtml = '';
  if (activePrompt) {
    if (activePrompt.isDeadBluff) {
      activePromptHtml = `
        <section class="card prompt-card is-bluff-card">
          <div class="card-head">
            <h3>💀 Schein-Aufruf (Rolle tot)</h3>
            <span class="badge">${esc(activePrompt.roleId)}</span>
          </div>
          <p class="prompt-label">${esc(activePrompt.prompt.label)}</p>
          <p class="muted">Kurze Stille am Tisch abwarten, damit keine Tode geleakt werden.</p>
          <button type="button" class="btn btn-secondary" id="commit-prompt-btn">
            ✓ Weiter (Schein-Aufruf)
          </button>
        </section>
      `;
    } else {
      const mode = state.ir.targetModes[activePrompt.prompt.emit] ?? 'ByHouse';
      const actorNames = activePrompt.actorIds.join(', ');
      const min = activePrompt.prompt.select.min;
      const max = activePrompt.prompt.select.max;
      const canCommit = state.selectedTargetIds.length >= min;

      let liveHint = activePrompt.dmHintText;
      if (!liveHint && activePrompt.prompt.hint.kind === 'aura_inspect' && state.selectedTargetIds.length > 0) {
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
            liveHint = `Aura-Ergebnis für ${targetPlayer.name}: ${res.outcome.label} (${res.outcome.reason})`;
          }
        }
      }

      activePromptHtml = `
        <section class="card prompt-card ${activePrompt.reactive ? 'is-reactive' : ''}">
          <div class="card-head">
            <h3>${activePrompt.reactive ? '⚡ Reaktive Aktion' : currentPhase.stage === 'Junkie' ? '💊 Junkie-Aktion' : 'Aktiver Schritt'}</h3>
            <span class="badge">${esc(activePrompt.prompt.emit)} · ${esc(mode)}</span>
          </div>
          <p class="prompt-label">${esc(activePrompt.prompt.label)}</p>
          <p class="muted">
            Akteur: <strong>${esc(actorNames)}</strong>
            ${activePrompt.subjectPlayerId && activePrompt.subjectPlayerId !== activePrompt.actorId ? ` · Designierte: <strong style="color:#e879f9">${esc(activePrompt.subjectPlayerId)}</strong>` : ''}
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
                return `<button type="button" class="target-chip ${isSel ? 'is-selected' : ''}" data-target-id="${esc(tId)}">${esc(tId)}</button>`;
              })
              .join('')}
          </div>
          <div class="btn-row">
            <button type="button" class="btn btn-primary" id="commit-prompt-btn" ${!canCommit ? 'disabled' : ''}>
              ✓ Bestätigen (${state.selectedTargetIds.length}/${max})
            </button>
            <button type="button" class="btn btn-secondary" id="skip-prompt-btn">
              ⏭ Überspringen
            </button>
          </div>
        </section>
      `;
    }
  } else if (currentPhase.stage === 'Vote') {
    const alivePlayers = players.filter((p) => p.alive);
    const quota = Math.max(1, voteQuota);
    activePromptHtml = `
      <section class="card prompt-card">
        <div class="card-head">
          <h3>⚖️ Dorf-Abstimmung (Tag ${currentPhase.day})</h3>
          <span class="badge ${quota > 1 ? 'badge-err' : ''}">Quote: ${quota} ${quota > 1 ? '(Inquisitor-Drogen!)' : ''}</span>
        </div>
        <p class="muted">Wähle ${quota} Person(en) zum Hängen (löst anschließend Vampirbisse in PostVote aus).</p>
        <div class="target-chips">
          ${alivePlayers
            .map((p) => {
              const isSel = state.selectedLynchIds.includes(p.playerId);
              return `<button type="button" class="target-chip danger ${isSel ? 'is-selected' : ''}" data-lynch-id="${esc(p.playerId)}">🪓 ${esc(p.name)}</button>`;
            })
            .join('')}
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-danger" id="commit-lynch-btn" ${state.selectedLynchIds.length === 0 ? 'disabled' : ''}>
            ⚖️ Hängen bestätigen (${state.selectedLynchIds.length}/${quota})
          </button>
          <button type="button" class="btn btn-secondary" id="lynch-none-btn">Niemand wird gehängt</button>
        </div>
      </section>
    `;
  }

  let reportHtml = '';
  const hasAnnouncements = morningAnnouncements.length > 0 && (currentPhase.stage === 'Dawn' || currentPhase.stage === 'Day');
  if (
    hasAnnouncements ||
    (latestReport &&
      (latestReport.deaths.length > 0 ||
        latestReport.saved.length > 0 ||
        latestReport.emptyMisses.length > 0 ||
        latestReport.announcements.length > 0 ||
        latestReport.winAlerts.length > 0))
  ) {
    const rep = latestReport;
    reportHtml = `
      <section class="card report-card">
        <div class="card-head">
          <h3>📜 Auswertung (${rep ? `${esc(reportStageNames[rep.at.stage] ?? rep.at.stage)} ${rep.at.day}` : `Tag ${currentPhase.day}`})</h3>
          <span class="muted">Antippen für Diagramm-Fokus</span>
        </div>
        ${
          morningAnnouncements.length > 0
            ? `<div class="win-alerts">${morningAnnouncements.map((a) => `<div class="dm-hint">💉 ${esc(a)}</div>`).join('')}</div>`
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
                      (d) => `<button type="button" class="report-pill dead" data-report-player="${esc(d.playerId)}">💀 ${esc(d.playerId)} (${esc(d.cause)})</button>`,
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
                      (s) => `<button type="button" class="report-pill saved" data-report-player="${esc(s.playerId)}">🛡️ ${esc(s.playerId)} (${esc(s.by)})</button>`,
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
                      (m) => `<button type="button" class="report-pill miss" data-report-player="${esc(m.houseId)}">🏚️ Haus ${esc(m.houseId)} (${esc(m.effectType)})</button>`,
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
      </section>
    `;
  }

  container.innerHTML = `
    <div class="panel-stack">
      <section class="card phase-controls">
        <div class="card-head">
          <h2>${esc(stageTextMap[currentPhase.stage] ?? currentPhase.stage)}</h2>
          <div class="btn-row-compact">
            <button type="button" class="btn btn-ghost btn-sm" id="undo-btn">↩ Undo</button>
            <button type="button" class="btn btn-ghost btn-sm" id="reset-game-btn">↺ Neu</button>
          </div>
        </div>
        ${promptsQueueHtml}
        <button type="button"
                class="btn btn-accent btn-lg"
                id="advance-phase-btn"
                ${state.evaluation.reactivePrompts.length > 0 ? 'disabled' : ''}>
          ${esc(nextLabelMap[currentPhase.stage] ?? 'Weiter →')}
        </button>
      </section>
      ${activePromptHtml}
      ${reportHtml}
    </div>
  `;

  container.querySelector('#undo-btn')?.addEventListener('click', cb.onUndo);
  container.querySelector('#reset-game-btn')?.addEventListener('click', cb.onResetGame);
  container.querySelector('#advance-phase-btn')?.addEventListener('click', cb.onAdvancePhase);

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
