import { builtinRulesetModules } from './builtinSources.ts';
import { compileRulesets, type RulesetSourceInput } from './compileRulesets.ts';
import type { CompiledProgram, SeerMode } from './ir.ts';

export { compileRulesets, type RulesetSourceInput };

const SEER_MODE_SOURCES: Readonly<Record<Exclude<SeerMode, 'drugged_reveal'>, string>> = {
  aura: `ruleset seer_mode_aura extends core

rule on_drug(Seher) => Action {
  label: "Seherin (auf Drogen): zusätzlicher Aura-Scan"
  select: 0..1 from alive where !self
  emit: [SeherLinse]
  hint: aura_inspect(SeherLinse)
}
`,
  reveal: `ruleset seer_mode_reveal extends core

struct SeherLinse <: RevealInfo

rule on_drug(Seher) => Action {
  label: "Seherin (auf Drogen): Haus-Rollen-Scan"
  select: 0..1 from alive where !self
  emit: [SeherVollLinse]
  hint: aura_inspect(SeherVollLinse)
}
`,
};

export function getBuiltinRulesetSources(): readonly RulesetSourceInput[] {
  const entries = Object.entries(builtinRulesetModules).sort(([a], [b]) => {
    const order = (p: string) =>
      p.endsWith('core.werwolf') ? 0 : p.endsWith('hausregeln.werwolf') ? 2 : 1;
    return order(a) - order(b) || a.localeCompare(b);
  });
  return entries.map(([file, source]) => ({
    file: file.replace(/^.*\/rulesets\//, ''),
    source,
  }));
}

export function loadBuiltinProgram(
  extraHouseRulesSource?: string,
  seerMode: SeerMode = 'drugged_reveal',
): CompiledProgram {
  const sources = [...getBuiltinRulesetSources()];
  if (seerMode !== 'drugged_reveal') {
    sources.push({
      file: `seer-mode-${seerMode}.werwolf`,
      source: SEER_MODE_SOURCES[seerMode],
    });
  }
  if (extraHouseRulesSource && extraHouseRulesSource.trim().length > 0) {
    sources.push({
      file: 'lokale-hausregeln.werwolf',
      source: extraHouseRulesSource,
      overrideBuiltinIfNoExtends: true,
    });
  }
  return compileRulesets(sources);
}
