import type { GroundFact } from '../engine/types.ts';
import type { StoreState } from '../store/gameStore.ts';

export type LogViewCallbacks = {
  readonly onDeleteFact: (factId: string) => void;
  readonly onImportLog: (facts: readonly GroundFact[]) => void;
};

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatFact(f: GroundFact): string {
  switch (f.kind) {
    case 'PlayerAdded':
      return `Platz #${f.seatIndex + 1}${f.name ? `: ${f.name}` : ' (ohne Name)'}`;
    case 'PlayerRenamed':
      return `${f.playerId} → ${f.name ? `Name "${f.name}"` : 'Name entfernt'}`;
    case 'SeatsReordered':
      return `Sitzordnung: ${f.order.join(' → ')}`;
    case 'RoleAssigned':
      return `${f.playerId} erhält Rolle ${f.roleId}`;
    case 'RoleRemoved':
      return `${f.playerId} verliert Rolle ${f.roleId}`;
    case 'PhaseReached':
      return `Phase ${f.at.stage} ${f.at.day}`;
    case 'ActionLogged':
      return `[${f.at.stage} ${f.at.day}] ${f.actorId}: ${f.effectType}(${f.skipped ? 'übersprungen' : f.targetIds.join(', ')})`;
    case 'Lynched':
      return `[Vote ${f.at.day}] Gehängt: ${f.targetId}`;
    case 'DMOverride':
      return `[DM-Override ${f.at.stage} ${f.at.day}] ${f.action} → ${f.targetId}: ${f.reason}`;
  }
}

export function renderLogView(
  container: HTMLElement,
  state: StoreState,
  cb: LogViewCallbacks,
): void {
  const stats = state.evaluation.cacheStats;

  container.innerHTML = `
    <div class="subview-wrap">
      <section class="card">
        <div class="card-head">
          <h2>Event-Calculus Ground-Fact Log (${state.log.length} Fakten)</h2>
          <div class="btn-row-compact">
            ${
              stats
                ? `<span class="badge">Cache: ${stats.hits} Hits / ${stats.misses} Misses</span>`
                : ''
            }
            <button type="button" class="btn btn-secondary btn-sm" id="export-log-btn">⬇ JSON Export</button>
          </div>
        </div>
        <p class="muted">Jede Zeile ist ein unveränderlicher Ground-Fact. Löschen einer alten Zeile re-evaluiert das gesamte Spiel sofort neu.</p>
        ${
          state.log.length === 0
            ? '<p class="muted">Log ist leer.</p>'
            : `<ul class="fact-list">
                ${[...state.log]
                  .reverse()
                  .map(
                    (f) => `
                  <li class="fact-row">
                    <span class="fact-seq">#${f.seq}</span>
                    <span class="fact-kind">${esc(f.kind)}</span>
                    <span class="fact-text">${esc(formatFact(f))}</span>
                    <button type="button" class="btn btn-ghost btn-sm" data-del-fact="${esc(f.id)}" title="Fakt löschen & neu berechnen">✕</button>
                  </li>`,
                  )
                  .join('')}
              </ul>`
        }
      </section>
    </div>
  `;

  container.querySelectorAll<HTMLElement>('[data-del-fact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delFact;
      if (id) cb.onDeleteFact(id);
    });
  });

  container.querySelector('#export-log-btn')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.log, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `werwolf-dm-log-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  void cb.onImportLog;
}
