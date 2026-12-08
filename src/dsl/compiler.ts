import { builtinRulesetModules } from './builtinSources.ts';
import { compileRulesets, type RulesetSourceInput } from './compileRulesets.ts';
import type { CompiledProgram } from './ir.ts';

export { compileRulesets, type RulesetSourceInput };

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

export function loadBuiltinProgram(extraHouseRulesSource?: string): CompiledProgram {
  const sources = [...getBuiltinRulesetSources()];
  if (extraHouseRulesSource && extraHouseRulesSource.trim().length > 0) {
    sources.push({
      file: 'lokale-hausregeln.werwolf',
      source: extraHouseRulesSource,
      overrideBuiltinIfNoExtends: true,
    });
  }
  return compileRulesets(sources);
}
