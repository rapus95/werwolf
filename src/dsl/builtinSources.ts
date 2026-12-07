export const builtinPackModules: Record<string, string> = import.meta.glob(
  '../packs/**/*.werwolf',
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>;
