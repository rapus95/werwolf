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

  const winsWithText =
    role.winsWith.kind === 'faction'
      ? `Gewinnt mit: ${ir.factions[role.winsWith.factionId]?.label ?? role.winsWith.factionId}`
      : 'Gewinnt als Solo (self)';

  return `
    <div class="role-info-box" role="region" aria-label="Rollen-Kurzinfo">
      <div class="role-info-head">
        <span style="color:${esc(role.color)}">${esc(role.icon)} <strong>${esc(role.name)}</strong> <small class="muted">(${esc(role.rulesetId)})</small></span>
        <button type="button" class="btn btn-ghost btn-sm" data-close-role-info="true" aria-label="Info schließen">✕</button>
      </div>
      <div class="role-info-traits">
        <span class="badge">${esc(winsWithText)}</span>
        ${role.joins.length > 0 ? `<span class="badge">joins ${esc(role.joins.join(', '))}</span>` : ''}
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

export type SoleWinner = {
  readonly icon: string;
  readonly label: string;
};

type WinningParty = {
  readonly key: string;
  readonly icon: string;
  readonly label: string;
};

function getPlayerWinningParty(ir: CompiledProgram, p: PlayerRuntimeState): WinningParty | null {
  if (p.roles.length === 0) return null;
  let soloRoleId: string | undefined;
  const targetFactions: string[] = [];

  for (const rId of p.roles) {
    const def = ir.roles[rId];
    if (!def) continue;
    if (def.winsWith.kind === 'self') {
      soloRoleId = soloRoleId ?? def.id;
    } else {
      targetFactions.push(def.winsWith.factionId);
    }
  }

  if (soloRoleId) {
    const def = ir.roles[soloRoleId]!;
    return {
      key: `solo:${p.playerId}`,
      icon: def.icon,
      label: `${def.name} gewinnt!`,
    };
  }

  if (targetFactions.length === 0) return null;
  const uniqueFactions = Array.from(new Set(targetFactions));
  const chosen =
    uniqueFactions.find((fId) => (ir.factions[fId]?.prompts.length ?? 0) > 0) ?? uniqueFactions[0]!;
  const faction = ir.factions[chosen];
  const factionLabel = faction?.label ?? chosen;
  return {
    key: `faction:${chosen}`,
    icon: faction?.icon ?? '🏆',
    label: factionLabel === 'Dorf' ? 'Dorf gewinnt!' : `${factionLabel} gewinnen!`,
  };
}

export function detectSoleWinningFaction(
  ir: CompiledProgram,
  players: readonly PlayerRuntimeState[],
): SoleWinner | null {
  const living = players.filter((p) => p.alive);
  if (living.length === 0 || living.some((p) => p.roles.length === 0)) return null;

  if (living.length === 2 && living[0]!.loversWith.includes(living[1]!.playerId)) {
    const pa = getPlayerWinningParty(ir, living[0]!);
    const pb = getPlayerWinningParty(ir, living[1]!);
    if (pa && pb && pa.key !== pb.key) {
      return { icon: '💘', label: 'Liebespaar gewinnt!' };
    }
  }

  const parties = living
    .map((p) => getPlayerWinningParty(ir, p))
    .filter((party): party is WinningParty => party !== null);
  if (parties.length !== living.length) return null;

  const uniqueKeys = new Set(parties.map((party) => party.key));
  if (uniqueKeys.size !== 1) return null;

  const sole = parties[0]!;
  return { icon: sole.icon, label: sole.label };
}

export function computeAliveFactionSummary(
  ir: CompiledProgram,
  players: readonly PlayerRuntimeState[],
): readonly FactionCount[] {
  const living = players.filter((p) => p.alive);
  if (living.length === 0) return [];

  const factionCounts = new Map<string, number>();
  const soloBuckets = new Map<string, { icon: string; label: string; count: number }>();
  let lovers = 0;

  for (const p of living) {
    if (p.loversWith.some((partnerId) => living.some((o) => o.playerId === partnerId))) {
      lovers += 1;
    }
    if (p.roles.length === 0) continue;

    let soloRoleId: string | undefined;
    const targetFactions: string[] = [];

    for (const rId of p.roles) {
      const def = ir.roles[rId];
      if (!def) continue;
      if (def.winsWith.kind === 'self') {
        soloRoleId = soloRoleId ?? def.id;
      } else {
        targetFactions.push(def.winsWith.factionId);
      }
    }

    if (soloRoleId) {
      const def = ir.roles[soloRoleId]!;
      const cur = soloBuckets.get(def.id);
      if (cur) cur.count += 1;
      else soloBuckets.set(def.id, { icon: def.icon, label: def.name, count: 1 });
    } else if (targetFactions.length > 0) {
      const uniqueFactions = Array.from(new Set(targetFactions));
      const chosen =
        uniqueFactions.find((fId) => (ir.factions[fId]?.prompts.length ?? 0) > 0) ??
        uniqueFactions[0]!;
      factionCounts.set(chosen, (factionCounts.get(chosen) ?? 0) + 1);
    }
  }

  const out: FactionCount[] = [];
  const declaredFactions = Object.values(ir.factions);
  for (const f of declaredFactions) {
    if (f.prompts.length === 0) continue;
    const count = factionCounts.get(f.id) ?? 0;
    if (count > 0) out.push({ icon: f.icon, label: f.label, count });
  }
  for (const f of declaredFactions) {
    if (f.prompts.length > 0) continue;
    const count = factionCounts.get(f.id) ?? 0;
    if (count > 0) out.push({ icon: f.icon, label: f.label, count });
  }
  for (const [fId, count] of factionCounts.entries()) {
    if (!ir.factions[fId] && count > 0) {
      out.push({ icon: '🛡️', label: fId, count });
    }
  }
  for (const solo of soloBuckets.values()) {
    out.push({ icon: solo.icon, label: solo.label, count: solo.count });
  }
  if (lovers > 0) {
    out.push({ icon: '💘', label: 'Verliebt', count: lovers });
  }
  return out;
}
