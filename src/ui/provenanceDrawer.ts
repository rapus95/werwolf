import { sliceProvenanceForPlayer } from '../engine/evaluator.ts';
import type { StoreState } from '../store/gameStore.ts';

export type ProvenanceDrawerCallbacks = {
  readonly onClose: () => void;
  readonly onDMOverride: (
    action: 'kill' | 'revive' | 'add_tag' | 'remove_tag',
    targetId: string,
    reason: string,
    tag?: string,
  ) => void;
  readonly onAssignRole: (playerId: string, roleId: string) => void;
  readonly onRemoveRole: (playerId: string, roleId: string) => void;
};

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderProvenanceDrawer(
  container: HTMLElement,
  state: StoreState,
  cb: ProvenanceDrawerCallbacks,
): void {
  const playerId = state.inspectedPlayerId;
  if (!playerId) {
    container.innerHTML = '';
    container.classList.remove('is-open');
    return;
  }

  const player = state.evaluation.players.find((p) => p.playerId === playerId);
  if (!player) {
    container.innerHTML = '';
    container.classList.remove('is-open');
    return;
  }

  const chain = sliceProvenanceForPlayer(state.evaluation, playerId);
  const allRoles = Object.values(state.ir.roles);

  container.classList.add('is-open');
  container.innerHTML = `
    <div class="drawer-backdrop" id="drawer-close-bg"></div>
    <aside class="drawer-panel" role="dialog" aria-label="Chain of Interactions">
      <header class="drawer-header">
        <div>
          <h2>${esc(player.name)} ${player.alive ? '🟢 Lebt' : '💀 Tot'}</h2>
          <p class="muted">
            Rollen: ${esc(player.roles.join(', ') || 'Keine')} ·
            Haus: ${esc(player.inHouseId)}
            ${player.loversWith.length > 0 ? ` · 💘 ${esc(player.loversWith.join(', '))}` : ''}
            ${player.druggedDay === state.evaluation.currentPhase.day ? ' · 💊 Auf Drogen' : ''}
            ${player.buffs.length > 0 ? ` · ✨ ${esc(player.buffs.join(', '))}` : ''}
            ${player.designatedWorkerId ? ` · ⛓️ Designierte: ${esc(player.designatedWorkerId)}` : ''}
            ${player.bittenPending ? ' · 🩸 Gebissen' : ''}
          </p>
        </div>
        <button type="button" class="btn btn-ghost" id="drawer-close-btn">✕</button>
      </header>

      <section class="drawer-section">
        <h3>Chain of Interactions (Provenance-DAG)</h3>
        ${
          chain.length === 0
            ? '<p class="muted">Noch keine Kausal-Ereignisse für diese Person.</p>'
            : `<ol class="dag-list">
                ${chain
                  .map(
                    (node) => `
                  <li class="dag-node kind-${esc(node.kind)}">
                    <div class="dag-meta">
                      <span class="dag-kind">${esc(node.kind)}</span>
                      <span class="dag-phase">${esc(node.at.stage)} ${node.at.day}</span>
                      ${
                        node.ruleId
                          ? `<span class="dag-rule">${esc(node.ruleLayer ?? 'core')}: ${esc(node.ruleId)}</span>`
                          : ''
                      }
                    </div>
                    <div class="dag-summary">${esc(node.summary)}</div>
                    ${
                      node.overriddenRuleIds && node.overriddenRuleIds.length > 0
                        ? `<div class="dag-overridden">Überschreibt: ${esc(node.overriddenRuleIds.join(', '))}</div>`
                        : ''
                    }
                  </li>`,
                  )
                  .join('')}
              </ol>`
        }
      </section>

      <section class="drawer-section dm-godmode">
        <h3>⚡ DM-Gottmodus (Override)</h3>
        <input type="text" id="dm-reason-input" placeholder="Grund (z. B. Hausregel / Tisch-Korrektur)" />
        <div class="btn-row">
          ${
            player.alive
              ? `<button type="button" class="btn btn-danger" id="dm-kill-btn">💀 Manuell töten</button>`
              : `<button type="button" class="btn btn-primary" id="dm-revive-btn">✨ Wiederbeleben</button>`
          }
        </div>
        <div class="dm-roles-row">
          <select id="dm-role-select">
            ${allRoles.map((r) => `<option value="${esc(r.id)}">${esc(r.icon)} ${esc(r.name)}</option>`).join('')}
          </select>
          <button type="button" class="btn btn-secondary btn-sm" id="dm-add-role-btn">+ Rolle</button>
          ${player.roles
            .map(
              (rId) => `<button type="button" class="btn btn-ghost btn-sm" data-dm-rem-role="${esc(rId)}">-${esc(rId)}</button>`,
            )
            .join('')}
        </div>
      </section>
    </aside>
  `;

  container.querySelector('#drawer-close-bg')?.addEventListener('click', cb.onClose);
  container.querySelector('#drawer-close-btn')?.addEventListener('click', cb.onClose);

  const reasonEl = container.querySelector<HTMLInputElement>('#dm-reason-input');
  const getReason = () => reasonEl?.value.trim() || 'Manueller Spielleiter-Eingriff';

  container.querySelector('#dm-kill-btn')?.addEventListener('click', () => {
    cb.onDMOverride('kill', playerId, getReason());
  });
  container.querySelector('#dm-revive-btn')?.addEventListener('click', () => {
    cb.onDMOverride('revive', playerId, getReason());
  });
  container.querySelector('#dm-add-role-btn')?.addEventListener('click', () => {
    const sel = container.querySelector<HTMLSelectElement>('#dm-role-select');
    if (sel?.value) cb.onAssignRole(playerId, sel.value);
  });
  container.querySelectorAll<HTMLElement>('[data-dm-rem-role]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rId = btn.dataset.dmRemRole;
      if (rId) cb.onRemoveRole(playerId, rId);
    });
  });
}
