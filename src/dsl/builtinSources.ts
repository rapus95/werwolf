export const builtinRulesetModules: Record<string, string> = import.meta.glob(
  '../rulesets/**/*.werwolf',
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;
