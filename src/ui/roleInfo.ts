import type { CompiledProgram, RuleOutcomeSpec } from '../dsl/ir.ts';
import { dispatchMethod, isSubtype } from '../engine/dispatch.ts';
import type { PlayerRuntimeState } from '../engine/types.ts';

export type FactionCount = {
  readonly icon: string;
  readonly label: string;
  readonly count: number;
};

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatOutcomeText(outcome: RuleOutcomeSpec): string {
  switch (outcome.kind) {
    case 'Action':
      return `Zusatz-Aktion: ${outcome.action.label}`;
    case 'Actions':
      return `Zusatz-Aktionen: ${outcome.actions.map((a) => a.label).join(' + ')}`;
    case 'Announce':
      return `Durchsage: „${outcome.text}“ (${outcome.reason})`;
    case 'GrantDefense':
    case 'GrantBuff':
    case 'GrantPhaseMod':
      return outcome.reason;
    default:
      return outcome.reason;
  }
}

export function renderRoleInfoBox(ir: CompiledProgram, roleId: string): string {
  const role = ir.roles[roleId];
  if (!role) return '';

  const drugDispatch = dispatchMethod('on_drug', [roleId], ir.rules, ir.types);
  const drugSummary = drugDispatch.ok
    ? `${formatOutcomeText(drugDispatch.outcome)} [${drugDispatch.winner.layer}]`
    : 'Keine spezielle Drogen-Regel';

  const effectTypes = new Set<string>();
  for (const p of role.prompts) {
    for (const em of p.emits) {
      if (em.kind === 'effect') effectTypes.add(em.effectType);
    }
  }
  const passiveDefs = new Set(role.intrinsicDefense ? [role.intrinsicDefense] : []);
  const relevantResolveRules = ir.rules.filter((r) => {
    if (r.fn !== 'resolve') return false;
    return r.argTypes.some(
      (arg) =>
        effectTypes.has(arg) ||
        passiveDefs.has(arg) ||
        Array.from(effectTypes).some((eff) => isSubtype(ir.types, eff, arg)),
    );
  });

  const promptLines =
    role.prompts.length > 0
      ? role.prompts
          .map((p) => {
            const eff = p.emits.find((e) => e.kind === 'effect')?.effectType;
            const mode = eff ? (ir.targetModes[eff] ?? 'ByHouse') : null;
            const phaseLabel =
              p.at.phase === 'night'
                ? 'Nacht'
                : p.at.phase === 'day'
                  ? 'Tag'
                  : p.at.phase === 'junkie'
                    ? 'Junkie'
                    : 'Reaktiv';
            const cad =
              p.cadence.kind === 'once'
                ? `einmalig ab T${p.cadence.from}`
                : p.cadence.interval > 1
                  ? `alle ${p.cadence.interval} Nächte`
                  : 'jede Runde';
            return `<li><strong>${esc(phaseLabel)}</strong> (${esc(cad)}${mode ? ` · ${esc(mode)}` : ''}): ${esc(p.label)}</li>`;
          })
          .join('')
      : '<li class="muted">Passive Rolle (keine eigene Aufruf-Aktion).</li>';

  return `
    <div class="role-info-box" role="region" aria-label="Rollen-Kurzinfo">
      <div class="role-info-head">
        <span style="color:${esc(role.color)}">${esc(role.icon)} <strong>${esc(role.name)}</strong> <small class="muted">(${esc(role.packId)})</small></span>
        <button type="button" class="btn btn-ghost btn-sm" data-close-role-info="true" aria-label="Info schließen">✕</button>
      </div>
      <div class="role-info-traits">
        <span class="badge">${esc(role.traits.join(' · ') || 'Keine Traits')}</span>
        ${
          role.intrinsicDefense
            ? `<span class="badge badge-ok">Schutz: ${esc(role.intrinsicDefense)}</span>`
            : ''
        }
      </div>
      <ul class="role-info-list">${promptLines}</ul>
      <div class="role-info-drug">
        <strong>💊 Auf Drogen:</strong> ${esc(drugSummary)}
      </div>
      ${
        relevantResolveRules.length > 0
          ? `<div class="role-info-rules">
              <strong>⚖️ Wechselwirkungen:</strong>
              <ul>
                ${relevantResolveRules
                  .slice(0, 4)
                  .map(
                    (r) =>
                      `<li><code>${esc(r.argTypes.join(' × '))}</code>: ${esc(formatOutcomeText(r.outcome))}</li>`,
                  )
                  .join('')}
              </ul>
            </div>`
          : ''
      }
    </div>
  `;
}

export function computeAliveFactionSummary(
  ir: CompiledProgram,
  players: readonly PlayerRuntimeState[],
): readonly FactionCount[] {
  const living = players.filter((p) => p.alive);
  if (living.length === 0) return [];

  let wolves = 0;
  let vampires = 0;
  let solo = 0;
  let village = 0;
  let lovers = 0;

  for (const p of living) {
    const traits = new Set<string>(p.resolvedTraits);
    for (const rId of p.roles) {
      const def = ir.roles[rId];
      if (def) {
        for (const t of def.traits) traits.add(t);
      }
    }
    if (traits.has('Faction.Wolf') || p.roles.some((r) => isSubtype(ir.types, r, 'Werwolf'))) {
      wolves += 1;
    } else if (traits.has('Faction.Vampire')) {
      vampires += 1;
    } else if (traits.has('Faction.Solo')) {
      solo += 1;
    } else if (p.roles.length > 0 || traits.has('Faction.Village')) {
      village += 1;
    }

    if (p.loversWith.some((partnerId) => living.some((o) => o.playerId === partnerId))) {
      lovers += 1;
    }
  }

  const out: FactionCount[] = [];
  if (wolves > 0) out.push({ icon: '🐺', label: 'Wölfe', count: wolves });
  if (vampires > 0) out.push({ icon: '🧛', label: 'Vampire', count: vampires });
  if (solo > 0) out.push({ icon: '🎯', label: 'Solo', count: solo });
  if (village > 0) out.push({ icon: '🏘️', label: 'Dorf', count: village });
  if (lovers > 0) out.push({ icon: '💘', label: 'Verliebt', count: lovers });
  return out;
}
