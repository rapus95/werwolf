import { builtinPackModules } from './builtinSources.ts';
import { compilePacks, type PackSourceInput } from './compilePacks.ts';
import type { CompiledProgram } from './ir.ts';

export { compilePacks, type PackSourceInput };

export function getBuiltinPackSources(): readonly PackSourceInput[] {
  const entries = Object.entries(builtinPackModules).sort(([a], [b]) => {
    const order = (p: string) =>
      p.endsWith('core.kreis') ? 0 : p.endsWith('houserules.kreis') ? 2 : 1;
    return order(a) - order(b) || a.localeCompare(b);
  });
  return entries.map(([file, source]) => ({
    file: file.replace(/^.*\/packs\//, ''),
    source,
  }));
}

export function loadBuiltinProgram(extraHouseRulesSource?: string): CompiledProgram {
  const sources = [...getBuiltinPackSources()];
  if (extraHouseRulesSource && extraHouseRulesSource.trim().length > 0) {
    sources.push({
      file: 'local-houserules.kreis',
      source: extraHouseRulesSource,
    });
  }
  return compilePacks(sources);
}
