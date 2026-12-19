import { sliceProvenanceForPlayer } from '../engine/evaluator.ts';
import type { EvaluationResult } from '../engine/types.ts';
import { getPlayerDisplayName, type StoreState } from '../store/gameStore.ts';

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
  readonly onRenamePlayer: (playerId: string, name: string) => void;
  readonly onSwapSeatHot: (playerA: string, playerB: string) => void;
};

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderProvenancePanel(
  container: HTMLElement,
  state: StoreState,
  cb: ProvenanceDrawerCallbacks,
  options?: {
    readonly evaluationOverride?: EvaluationResult;
    readonly timeTravelTitle?: string;
  },
): boolean {
  const playerId = state.inspectedPlayerId;
  if (!playerId) return false;

  const evalSource = options?.evaluationOverride ?? state.evaluation;
  const isHistorical = Boolean(options?.timeTravelTitle);
  const player = evalSource.players.find((p) => p.playerId === playerId);
  if (!player) return false;

  const chain = sliceProvenanceForPlayer(evalSource, playerId);
  const allRoles = Object.values(state.ir.roles);
  const players = evalSource.players;
  const displayName = getPlayerDisplayName(players, playerId);
  const houseLabel = getPlayerDisplayName(players, player.inHouseId);
  const loversLabel = player.loversWith
    .map((id) => getPlayerDisplayName(players, id))
    .join(', ');
  const workerLabel = player.designatedWorkerId
    ? getPlayerDisplayName(players, player.designatedWorkerId)
    : '';

  container.innerHTML = `
    <div class="panel-stack">
      <section class="card inspector-card" role="region" aria-label="Chain of Interactions">
        <header class="drawer-header">
          <div>
            <h2>${esc(displayName)} ${player.alive ? '🟢 Lebt' : '💀 Tot'}</h2>
            ${
              isHistorical
                ? `<span class="badge is-tt-badge">⏪ ${esc(options!.timeTravelTitle!)}</span>`
                : ''
            }
            <p class="muted">
              Rollen: ${esc(player.roles.join(', ') || 'Keine')} ·
              Haus: ${esc(houseLabel)}
              ${loversLabel ? ` · 💘 ${esc(loversLabel)}` : ''}
              ${player.druggedDay === evalSource.currentPhase.day ? ' · 💊 Auf Drogen' : ''}
              ${player.buffs.length > 0 ? ` · ✨ ${esc(player.buffs.join(', '))}` : ''}
              ${workerLabel ? ` · ⛓️ Designierte: ${esc(workerLabel)}` : ''}
              ${player.bittenPending ? ' · 🩸 Gebissen' : ''}
            </p>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="inspector-close-btn">✕ Schließen</button>
        </header>

        ${
          !isHistorical
            ? `<form class="inline-form" id="inspector-rename-form">
                 <input type="text" id="inspector-rename-input" value="${esc(player.name)}" placeholder="Name" autocomplete="off" />
                 <button type="submit" class="btn btn-secondary btn-sm">✓ Name</button>
               </form>
               ${
                 players.length >= 2
                   ? `<div class="inline-form inspector-swap-row">
                        <select id="inspector-swap-select" aria-label="Platz tauschen mit">
                          ${players
                            .filter((pl) => pl.playerId !== playerId)
                            .map(
                              (pl) =>
                                `<option value="${esc(pl.playerId)}">${esc(getPlayerDisplayName(players, pl.playerId))}</option>`,
                            )
                            .join('')}
                        </select>
                        <button type="button" class="btn btn-secondary btn-sm" id="inspector-swap-btn">⇄ Platz tauschen</button>
                      </div>`
                   : ''
               }`
            : ''
        }

        <div class="drawer-section">
          <h3>Verlauf</h3>
          ${
            chain.length === 0
              ? '<p class="muted">Keine Ereignisse.</p>'
              : `<ol class="dag-list">
                  ${[...chain]
                    .reverse()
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
        </div>

        ${
          !isHistorical
            ? `<div class="drawer-section dm-godmode">
          <h3>⚡ Eingriff</h3>
          <input type="text" id="dm-reason-input" placeholder="Grund" />
          <div class="btn-row">
            ${
              player.alive
                ? `<button type="button" class="btn btn-danger" id="dm-kill-btn">💀 Töten</button>`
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
          <form class="inline-form" id="dm-tag-form">
            <input type="text" id="dm-tag-input" placeholder="Notiz / Tag" autocomplete="off" />
            <button type="submit" class="btn btn-secondary btn-sm">+ Notiz</button>
          </form>
          ${
            player.tags.length > 0
              ? `<div class="dm-tags-row">
                  ${player.tags
                    .map(
                      (t) => `<button type="button" class="btn btn-ghost btn-sm" data-dm-rem-tag="${esc(t)}" title="Tag entfernen">🏷️ ${esc(t)} ×</button>`,
                    )
                    .join('')}
                </div>`
              : ''
          }
        </div>`
            : ''
        }
      </section>
    </div>
  `;

  container.querySelector('#inspector-close-btn')?.addEventListener('click', cb.onClose);

  const renameForm = container.querySelector<HTMLFormElement>('#inspector-rename-form');
  const renameInput = container.querySelector<HTMLInputElement>('#inspector-rename-input');
  renameForm?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    if (renameInput) cb.onRenamePlayer(playerId, renameInput.value);
  });

  container.querySelector('#inspector-swap-btn')?.addEventListener('click', () => {
    const sel = container.querySelector<HTMLSelectElement>('#inspector-swap-select');
    if (sel?.value) cb.onSwapSeatHot(playerId, sel.value);
  });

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

  const tagForm = container.querySelector<HTMLFormElement>('#dm-tag-form');
  const tagInput = container.querySelector<HTMLInputElement>('#dm-tag-input');
  tagForm?.addEventListener('submit', (ev) => {
    ev.preventDefault();
    const tag = tagInput?.value.trim() ?? '';
    if (!tag) return;
    cb.onDMOverride('add_tag', playerId, getReason(), tag);
  });

  container.querySelectorAll<HTMLElement>('[data-dm-rem-tag]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.dmRemTag;
      if (tag) cb.onDMOverride('remove_tag', playerId, getReason(), tag);
    });
  });

  return true;
}
