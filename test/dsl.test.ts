import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compilePacks, loadBuiltinProgram } from '../src/dsl/compiler.ts';
import { tokenizeKreis } from '../src/dsl/lexer.ts';
import { parseKreis } from '../src/dsl/parser.ts';

describe('.kreis DSL Lexer, Parser & Compiler', () => {
  it('reports exact line and column on syntax errors', () => {
    const badSource = `pack broken layer core\n\nrole Test {\n  traits: [Faction.Village\n}\n`;
    const parsed = parseKreis(badSource, 'broken.kreis');
    expect(parsed.errors.length).toBeGreaterThan(0);
    expect(parsed.errors[0]?.file).toBe('broken.kreis');
    expect(parsed.errors[0]?.line).toBe(5);
    expect(parsed.errors[0]?.col).toBeGreaterThan(0);
  });

  it('tokenizes identifiers, numbers, strings, and skips line comments', () => {
    const lexed = tokenizeKreis('// comment\npack demo layer core\n', 'demo.kreis');
    expect(lexed.errors).toEqual([]);
    const values = lexed.tokens.filter((t) => t.kind !== 'eof').map((t) => t.value);
    expect(values).toEqual(['pack', 'demo', 'layer', 'core']);
  });

  it('compiles all shipped packs with zero errors and zero dispatch ambiguities', () => {
    const packsDir = path.resolve(__dirname, '..', 'src', 'packs');
    const files = fs.readdirSync(packsDir).filter((f) => f.endsWith('.kreis')).sort();
    expect(files).toEqual(['core.kreis', 'freiburg-house.kreis', 'houserules.kreis']);

    const sources = files.map((file) => ({
      file,
      source: fs.readFileSync(path.join(packsDir, file), 'utf8'),
    }));
    const program = compilePacks(sources);

    expect(program.errors).toEqual([]);
    expect(program.ambiguities).toEqual([]);
    expect(program.roles['Werwolf']).toBeDefined();
    expect(program.roles['WeisserWolf']?.traits).toContain('Faction.Solo');
    expect(program.roles['WeisserWolf']?.traits).not.toContain('Faction.Wolf');
    expect(program.roles['WeisserWolf']?.traits).toContain('Group.Pack');
    expect(program.targetModes['WolfAttack']).toBe('ByHouse');
    expect(program.targetModes['SeerLens']).toBe('ByPlayer');
  });

  it('supports loadBuiltinProgram with custom houserule overrides', () => {
    const extraHouseRule = `
pack custom_house layer houserule
@layer(houserule)
rule resolve(VampireBite, WitchHeal) => Pierced("Heiltrank wirkt nicht gegen Vampirbiss")
bind TargetMode(SeerLens) = ByHouse
`;
    const program = loadBuiltinProgram(extraHouseRule);
    expect(program.errors).toEqual([]);
    expect(program.ambiguities).toEqual([]);
    expect(program.targetModes['SeerLens']).toBe('ByHouse');
    const houseRule = program.rules.find(
      (r) => r.layer === 'houserule' && r.argTypes[0] === 'VampireBite',
    );
    expect(houseRule?.outcome.kind).toBe('Pierced');
  });
});
