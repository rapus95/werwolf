import type { GroundFact } from '../engine/types.ts';
import {
  getPlayerDisplayName,
  isFactDeletableInLog,
  type StoreState,
} from '../store/gameStore.ts';

export type LogViewCallbacks = {
  readonly onDeleteFact: (factId: string) => void;
  readonly onImportLog: (facts: readonly GroundFact[]) => void;
  readonly onCloseLog: () => void;
};

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatFact(
  f: GroundFact,
  players: readonly { readonly playerId: string; readonly name: string }[],
): string {
  const nameOf = (id: string) => getPlayerDisplayName(players, id);
  switch (f.kind) {
    case 'PlayerAdded':
      return `Platz #${f.seatIndex + 1}${f.name ? `: ${f.name}` : ' (ohne Name)'}`;
    case 'PlayerRenamed':
      return `${nameOf(f.playerId)} → ${f.name ? `Name "${f.name}"` : 'Name entfernt'}`;
    case 'SeatsReordered':
      return `Sitzordnung: ${f.order.map(nameOf).join(' → ')}`;
    case 'RoleAssigned':
      return `${nameOf(f.playerId)} erhält Rolle ${f.roleId}`;
    case 'RoleRemoved':
      return `${nameOf(f.playerId)} verliert Rolle ${f.roleId}`;
    case 'PhaseReached':
      return `Phase ${f.at.stage} ${f.at.day}`;
    case 'ActionLogged':
      return `[${f.at.stage} ${f.at.day}] ${
        f.actorId === '__assign__'
          ? 'Zuweisung'
          : f.actorId === '__reveal__'
            ? 'N1-Kennen'
            : f.actorId === '__dead__'
              ? 'Schein-Aufruf'
              : nameOf(f.actorId)
      }: ${f.effectType}(${f.skipped ? 'übersprungen' : f.targetIds.map(nameOf).join(', ')})`;
    case 'Lynched':
      return `[Vote ${f.at.day}] Gehängt: ${nameOf(f.targetId)}`;
    case 'DMOverride':
      return `[DM-Override ${f.at.stage} ${f.at.day}] ${f.action} → ${nameOf(f.targetId)}: ${f.reason}`;
  }
}

export function renderLogView(
  container: HTMLElement,
  state: StoreState,
  cb: LogViewCallbacks,
): void {
  const players = state.evaluation.players;

  container.innerHTML = `
    <div class="subview-wrap">
      <section class="card">
        <div class="card-head">
          <div class="btn-row-compact">
            <button type="button" class="btn btn-ghost btn-sm" id="close-log-btn">← Zurück</button>
            <h2>Log (${state.log.length})</h2>
          </div>
          <div class="btn-row-compact">
            <button type="button" class="btn btn-secondary btn-sm" id="export-log-btn">⬇ Export</button>
            <button type="button" class="btn btn-secondary btn-sm" id="import-log-btn">⬆ Import</button>
            <input type="file" id="import-log-file" accept=".json,application/json" style="display:none" />
          </div>
        </div>
        ${
          state.log.length === 0
            ? '<p class="muted">Leer.</p>'
            : `<ul class="fact-list">
                ${[...state.log]
                  .reverse()
                  .map((f) => {
                    const deletable = isFactDeletableInLog(f);
                    return `
                  <li class="fact-row">
                    <span class="fact-seq">#${f.seq}</span>
                    <span class="fact-kind">${esc(f.kind)}</span>
                    <span class="fact-text">${esc(formatFact(f, players))}</span>
                    ${
                      deletable
                        ? `<button type="button" class="btn btn-ghost btn-sm" data-del-fact="${esc(f.id)}" title="Aktion löschen & neu berechnen">✕</button>`
                        : `<span class="fact-lock" title="Struktur-Fakt (über 1. Sitzplan oder ↩ Undo ändern)">🔒</span>`
                    }
                  </li>`;
                  })
                  .join('')}
              </ul>`
        }
      </section>
    </div>
  `;

  container.querySelector('#close-log-btn')?.addEventListener('click', cb.onCloseLog);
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

  const importFile = container.querySelector<HTMLInputElement>('#import-log-file');
  container.querySelector('#import-log-btn')?.addEventListener('click', () => {
    importFile?.click();
  });
  importFile?.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (
        !Array.isArray(parsed) ||
        !parsed.every(
          (item) =>
            item &&
            typeof item === 'object' &&
            typeof (item as GroundFact).id === 'string' &&
            typeof (item as GroundFact).kind === 'string',
        )
      ) {
        window.alert('Ungültiges Werwolf-DM JSON-Log.');
        return;
      }
      cb.onImportLog(parsed as readonly GroundFact[]);
    } catch {
      window.alert('JSON-Datei konnte nicht gelesen werden.');
    } finally {
      importFile.value = '';
    }
  });
}
