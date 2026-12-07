export const builtinPackModules: Record<string, string> = import.meta.glob(
  '../packs/**/*.kreis',
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;
