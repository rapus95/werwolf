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

  it('compiles all shipped v0.2 packs with zero errors and zero dispatch ambiguities', () => {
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

    // Roles registered into type hierarchy for on_drugs dispatch
    expect(program.types['Vampir']?.parent).toBe('Role');
    expect(program.types['Gerber']?.parent).toBe('Role');

    // Role features
    expect(program.roles['Drogendealer']).toBeDefined();
    expect(program.roles['Guard']).toBeDefined();
    expect(program.roles['Prinz']).toBeDefined();
    expect(program.roles['Prinz']?.intrinsicDefense).toBe('PrincePardon');
    expect(program.types['PrincePardon']?.parent).toBe('PassiveDefense');
    expect(program.roles['Vampir']?.intrinsicDefense).toBe('VampireImmunity');
    expect(program.roles['Gerber']?.winCondition?.day).toBe(1);
    expect(program.roles['Gerber']?.winCondition?.buff).toBe('GerberDrugWin');
    expect(program.roles['WeisserWolf']?.traits).toContain('Faction.Solo');
    expect(program.roles['WeisserWolf']?.traits).not.toContain('Faction.Wolf');
    expect(program.targetModes['GuardHouse']).toBe('ByLocation');
    expect(program.targetModes['SeerLens']).toBe('ByPlayer');
    expect((program as { wakeOrder?: { active: readonly string[]; revealOnly: readonly string[] } }).wakeOrder).toEqual({
      active: [
        'Drogendealer',
        'Amor',
        'Guard',
        'Dorfmatratze',
        'Zuhaelter',
        'Vampir',
        'Werwolf',
        'WeisserWolf',
        'Hexe',
        'Seher',
      ],
      revealOnly: ['Jaeger', 'Gerber', 'Inquisitor', 'Prinz'],
    });
  });

  it('supports loadBuiltinProgram with custom houserule overrides including on_drugs', () => {
    const extraHouseRule = `
pack custom_house layer houserule
@layer(houserule)
rule resolve(VampireBite, WitchHeal) => Pierced("Heiltrank wirkt nicht gegen Vampirbiss")
@layer(houserule)
rule on_drugs(Gerber, StandardDrug) => Announce("Hausregel: Gerber feiert", "Override")
bind TargetMode(SeerLens) = ByHouse
`;
    const program = loadBuiltinProgram(extraHouseRule);
    expect(program.errors).toEqual([]);
    expect(program.ambiguities).toEqual([]);
    expect(program.targetModes['SeerLens']).toBe('ByHouse');
    const drugRule = program.rules.find(
      (r) => r.fn === 'on_drugs' && r.layer === 'houserule' && r.argTypes[0] === 'Gerber',
    );
    expect(drugRule?.outcome.kind).toBe('Announce');
  });
});
