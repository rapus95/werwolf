import type { ScheduledPrompt } from '../engine/types.ts';
import type { StoreState } from '../store/gameStore.ts';

export type ActionBarCallbacks = {
  readonly onAddPlayer: (name: string) => void;
  readonly onRemovePlayer: (playerId: string) => void;
  readonly onSelectSetupPlayer: (playerId: string) => void;
  readonly onAssignRole: (playerId: string, roleId: string) => void;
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
  readonly onLogLynch: (targetId: string | null) => void;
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
  const { currentPhase, players, latestReport } = state.evaluation;
  const isSetup = currentPhase.day === 0;

  if (isSetup) {
    const selectedPlayer =
      players.find((p) => p.playerId === state.selectedSetupPlayerId) ?? players[0] ?? null;
    const roles = Object.values(state.ir.roles);
    const diagCount = state.ir.errors.length + state.ir.ambiguities.length;

    container.innerHTML = `
      <div class="panel-stack">
        <section class="card">
          <div class="card-head">
            <h2>Sitzkreis einrichten</h2>
            <span class="badge ${diagCount === 0 ? 'badge-ok' : 'badge-err'}">
              ${diagCount === 0 ? 'Regelwerk OK (0 Konflikte)' : `${diagCount} Regel-Fehler`}
            </span>
          </div>
          <form class="inline-form" id="add-player-form">
            <input type="text" id="player-name-input" placeholder="Name eingeben (z. B. Paulina)" autocomplete="off" />
            <button type="submit" class="btn btn-primary">+ Platz</button>
          </form>
          <div class="btn-row">
            <button type="button" class="btn btn-secondary" id="load-preset-btn">Freiburg-Beispiel (9)</button>
            <button type="button" class="btn btn-ghost" id="reset-game-btn">Leeren</button>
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
            <h3>Rollen-Palette</h3>
            <span class="muted">${selectedPlayer ? `Ziel: <strong>${esc(selectedPlayer.name)}</strong> (oder auf Kreis ziehen)` : 'Erst Spieler wählen'}</span>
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
          <div class="role-palette">
            ${roles
              .map((r) => {
                const isAssigned = selectedPlayer?.roles.includes(r.id) ?? false;
                return `
                  <button type="button"
                          class="role-chip ${isAssigned ? 'is-on-player' : ''}"
                          draggable="true"
                          data-role-chip="${esc(r.id)}"
                          style="--chip-color:${r.color}">
                    <span>${esc(r.icon)}</span>
                    <span>${esc(r.name)}</span>
                  </button>`;
              })
              .join('')}
          </div>
        </section>

        <button type="button"
                class="btn btn-accent btn-lg"
                id="start-game-btn"
                ${players.length < 2 || diagCount > 0 ? 'disabled' : ''}>
          ▶ Nacht 1 starten (${players.length} Personen)
        </button>
      </div>
    `;

    const form = container.querySelector<HTMLFormElement>('#add-player-form');
    const input = container.querySelector<HTMLInputElement>('#player-name-input');
    form?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (input && input.value.trim()) {
        cb.onAddPlayer(input.value);
        input.value = '';
      }
    });

    container.querySelector('#load-preset-btn')?.addEventListener('click', cb.onLoadPreset);
    container.querySelector('#reset-game-btn')?.addEventListener('click', cb.onResetGame);
    container.querySelector('#start-game-btn')?.addEventListener('click', cb.onStartGame);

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

    container.querySelectorAll<HTMLElement>('[data-role-chip]').forEach((chip) => {
      const roleId = chip.dataset.roleChip;
      if (!roleId) return;
      chip.addEventListener('dragstart', (ev) => {
        ev.dataTransfer?.setData('text/stuhlkreis-role', roleId);
      });
      chip.addEventListener('click', () => {
        if (!selectedPlayer) return;
        if (selectedPlayer.roles.includes(roleId)) {
          cb.onRemoveRole(selectedPlayer.playerId, roleId);
        } else {
          cb.onAssignRole(selectedPlayer.playerId, roleId);
        }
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
    PostVote: `Nach Abstimmung ${currentPhase.day}`,
  };

  const nextLabelMap: Record<string, string> = {
    Night: `Morgengrauen ${currentPhase.day} auswerten →`,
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
              const actorLabel =
                sp.actorIds.length > 1 ? `Rudel (${sp.actorIds.join(', ')})` : sp.actorId;
              return `
                <button type="button"
                        class="queue-item ${isActive ? 'is-active' : ''} ${sp.completed ? 'is-done' : ''}"
                        data-prompt-key="${esc(key)}">
                  <span class="q-status">${sp.completed ? (sp.skipped ? '⏭' : '✓') : '•'}</span>
                  <span class="q-title">${esc(sp.roleId)}: ${esc(actorLabel)}</span>
                </button>`;
            })
            .join('')}
        </div>`
      : '';

  let activePromptHtml = '';
  if (activePrompt) {
    const mode = state.ir.targetModes[activePrompt.prompt.emit] ?? 'ByHouse';
    const actorNames = activePrompt.actorIds.join(', ');
    const min = activePrompt.prompt.select.min;
    const max = activePrompt.prompt.select.max;
    const canCommit = state.selectedTargetIds.length >= min;

    activePromptHtml = `
      <section class="card prompt-card ${activePrompt.reactive ? 'is-reactive' : ''}">
        <div class="card-head">
          <h3>${activePrompt.reactive ? '⚡ Reaktive Aktion' : 'Aktiver Schritt'}</h3>
          <span class="badge">${esc(activePrompt.prompt.emit)} · ${esc(mode)}</span>
        </div>
        <p class="prompt-label">${esc(activePrompt.prompt.label)}</p>
        <p class="muted">Akteur: <strong>${esc(actorNames)}</strong> · Wahl: ${min}..${max} (auch direkt im Kreis tippbar)</p>
        ${
          activePrompt.dmHintText
            ? `<div class="dm-hint">💡 ${esc(activePrompt.dmHintText)}</div>`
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
  } else if (currentPhase.stage === 'Vote') {
    const alivePlayers = players.filter((p) => p.alive);
    activePromptHtml = `
      <section class="card prompt-card">
        <div class="card-head">
          <h3>⚖️ Dorf-Abstimmung (Tag ${currentPhase.day})</h3>
        </div>
        <p class="muted">Wer wird gehängt? (Löst anschließend verzögerte Effekte wie Vampirbiss aus.)</p>
        <div class="target-chips">
          ${alivePlayers
            .map(
              (p) => `<button type="button" class="target-chip danger" data-lynch-id="${esc(p.playerId)}">🪓 ${esc(p.name)}</button>`,
            )
            .join('')}
        </div>
        <button type="button" class="btn btn-secondary" id="lynch-none-btn">Niemand wird gehängt</button>
      </section>
    `;
  }

  const reportStageNames: Record<string, string> = {
    Night: 'Nacht',
    Dawn: 'Morgengrauen',
    Day: 'Tag',
    Vote: 'Abstimmung',
    PostVote: 'Nach Abstimmung',
  };

  let reportHtml = '';
  if (
    latestReport &&
    (latestReport.deaths.length > 0 ||
      latestReport.saved.length > 0 ||
      latestReport.emptyMisses.length > 0 ||
      latestReport.winAlerts.length > 0)
  ) {
    reportHtml = `
      <section class="card report-card">
        <div class="card-head">
          <h3>📜 Auswertung (${esc(reportStageNames[`${latestReport.at.stage}`] ?? latestReport.at.stage)} ${latestReport.at.day})</h3>
          <span class="muted">Antippen für Kausal-Kette</span>
        </div>
        ${
          latestReport.winAlerts.length > 0
            ? `<div class="win-alerts">${latestReport.winAlerts.map((w) => `<div class="win-banner">🏆 ${esc(w.message)}</div>`).join('')}</div>`
            : ''
        }
        ${
          latestReport.deaths.length > 0
            ? `<div class="report-group">
                <strong>Gestorben:</strong>
                <div class="report-pills">
                  ${latestReport.deaths
                    .map(
                      (d) => `<button type="button" class="report-pill dead" data-report-player="${esc(d.playerId)}">💀 ${esc(d.playerId)} (${esc(d.cause)})</button>`,
                    )
                    .join('')}
                </div>
              </div>`
            : `<p class="muted">Niemand ist gestorben.</p>`
        }
        ${
          latestReport.saved.length > 0
            ? `<div class="report-group">
                <strong>Gerettet:</strong>
                <div class="report-pills">
                  ${latestReport.saved
                    .map(
                      (s) => `<button type="button" class="report-pill saved" data-report-player="${esc(s.playerId)}">🛡️ ${esc(s.playerId)} (${esc(s.by)})</button>`,
                    )
                    .join('')}
                </div>
              </div>`
            : ''
        }
        ${
          latestReport.emptyMisses.length > 0
            ? `<div class="report-group">
                <strong>Leere Häuser:</strong>
                <div class="report-pills">
                  ${latestReport.emptyMisses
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
      if (id) cb.onLogLynch(id);
    });
  });
  container.querySelector('#lynch-none-btn')?.addEventListener('click', () => cb.onLogLynch(null));

  container.querySelectorAll<HTMLElement>('[data-report-player]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pId = btn.dataset.reportPlayer;
      if (pId) cb.onInspectPlayer(pId);
    });
  });
}
