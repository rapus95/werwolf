import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compilePacks, loadBuiltinProgram } from '../src/dsl/compiler.ts';
import { tokenizeWerwolf } from '../src/dsl/lexer.ts';
import { parseWerwolf } from '../src/dsl/parser.ts';

describe('.werwolf DSL UTF-8 Lexer, Parser & Compiler', () => {
  it('reports exact line and column on syntax errors', () => {
    const badSource = `pack broken layer core\n\nrole Test {\n  traits: [Faction.Village\n}\n`;
    const parsed = parseWerwolf(badSource, 'broken.werwolf');
    expect(parsed.errors.length).toBeGreaterThan(0);
    expect(parsed.errors[0]?.file).toBe('broken.werwolf');
    expect(parsed.errors[0]?.line).toBe(5);
    expect(parsed.errors[0]?.col).toBeGreaterThan(0);
  });

  it('tokenizes strict UTF-8 identifiers (Zuhälter, WeißerWolf, Jäger, Böse) without transliteration', () => {
    const lexed = tokenizeWerwolf('// kommentar\npack demo layer core role Zuhälter role WeißerWolf role Jäger struct AuraBöse\n', 'demo.werwolf');
    expect(lexed.errors).toEqual([]);
    const values = lexed.tokens.filter((t) => t.kind !== 'eof').map((t) => t.value);
    expect(values).toEqual([
      'pack',
      'demo',
      'layer',
      'core',
      'role',
      'Zuhälter',
      'role',
      'WeißerWolf',
      'role',
      'Jäger',
      'struct',
      'AuraBöse',
    ]);
  });

  it('compiles all shipped .werwolf packs with zero errors and zero dispatch ambiguities', () => {
    const packsDir = path.resolve(__dirname, '..', 'src', 'packs');
    const files = fs.readdirSync(packsDir).filter((f) => f.endsWith('.werwolf')).sort();
    expect(files).toEqual(['core.werwolf', 'freiburg.werwolf', 'hausregeln.werwolf']);

    const sources = files.map((file) => ({
      file,
      source: fs.readFileSync(path.join(packsDir, file), 'utf8'),
    }));
    const program = compilePacks(sources);

    expect(program.errors).toEqual([]);
    expect(program.ambiguities).toEqual([]);

    // Roles registered into type hierarchy for 1D on_drug dispatch
    expect(program.types['Vampir']?.parent).toBe('Role');
    expect(program.types['Zuhälter']?.parent).toBe('Role');
    expect(program.types['WeißerWolf']?.parent).toBe('Role');
    expect(program.types['Jäger']?.parent).toBe('Role');

    // Role features
    expect(program.roles['Drogendealer']).toBeDefined();
    expect(program.roles['Guard']).toBeDefined();
    expect(program.roles['Prinz']?.intrinsicDefense).toBe('PrinzSchutz');
    expect(program.types['PrinzSchutz']?.parent).toBe('PassiveDefense');
    expect(program.roles['Vampir']?.intrinsicDefense).toBe('VampirImmunität');
    expect(program.roles['Gerber']?.winCondition?.day).toBe(1);
    expect(program.roles['Gerber']?.winCondition?.buff).toBe('GerberDrugWin');
    expect(program.roles['WeißerWolf']?.traits).toContain('Faction.Solo');
    expect(program.roles['WeißerWolf']?.traits).not.toContain('Faction.Wolf');
    expect(program.roles['Inquisitor']?.prompts[0]?.emits).toEqual([
      { kind: 'effect', effectType: 'InquisitorLinse' },
      { kind: 'effect', effectType: 'InquisitorBrand' },
    ]);
    expect(program.targetModes['GuardSchutz']).toBe('ByLocation');
    expect(program.targetModes['SeherLinse']).toBe('ByPlayer');
    expect(program.wakeOrder).toEqual({
      active: [
        'Drogendealer',
        'Amor',
        'Guard',
        'Dorfmatratze',
        'Zuhälter',
        'Vampir',
        'Werwolf',
        'WeißerWolf',
        'Hexe',
        'Seher',
      ],
      revealOnly: ['Jäger', 'Gerber', 'Inquisitor', 'Prinz'],
    });
  });

  it('supports loadBuiltinProgram with custom houserule overrides including 1D on_drug', () => {
    const extraHouseRule = `
pack lokale_hausregeln layer houserule
@layer(houserule)
rule resolve(Vampirbiss, Heiltrank) => Pierce("Heiltrank wirkt nicht gegen Vampirbiss")
@layer(houserule)
rule on_drug(Gerber) => Announce("Hausregel: Gerber feiert", "Override")
bind TargetMode(SeherLinse) = ByHouse
`;
    const program = loadBuiltinProgram(extraHouseRule);
    expect(program.errors).toEqual([]);
    expect(program.ambiguities).toEqual([]);
    expect(program.targetModes['SeherLinse']).toBe('ByHouse');
    const drugRule = program.rules.find(
      (r) => r.fn === 'on_drug' && r.layer === 'houserule' && r.argTypes[0] === 'Gerber',
    );
    expect(drugRule?.outcome.kind).toBe('Announce');
  });
});
