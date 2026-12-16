import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileRulesets, loadBuiltinProgram } from '../src/dsl/compiler.ts';
import { tokenizeWerwolf } from '../src/dsl/lexer.ts';
import { parseWerwolf } from '../src/dsl/parser.ts';

describe('.werwolf DSL UTF-8 Lexer, Parser & Compiler', () => {
  it('reports exact line and column on syntax errors', () => {
    const badSource = `ruleset broken\n\nrole Test {\n  traits: [Trait.Village\n}\n`;
    const parsed = parseWerwolf(badSource, 'broken.werwolf');
    expect(parsed.errors.length).toBeGreaterThan(0);
    expect(parsed.errors[0]?.file).toBe('broken.werwolf');
    expect(parsed.errors[0]?.line).toBe(5);
    expect(parsed.errors[0]?.col).toBeGreaterThan(0);
  });

  it('tokenizes strict UTF-8 identifiers (Zuhälter, WeißerWolf, Jäger, Böse) without transliteration', () => {
    const lexed = tokenizeWerwolf(
      '// kommentar\nruleset demo role Zuhälter role WeißerWolf role Jäger struct AuraBöse\n',
      'demo.werwolf',
    );
    expect(lexed.errors).toEqual([]);
    const values = lexed.tokens.filter((t) => t.kind !== 'eof').map((t) => t.value);
    expect(values).toEqual([
      'ruleset',
      'demo',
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

  it('compiles all shipped .werwolf rulesets with zero errors and zero dispatch ambiguities', () => {
    const rulesetsDir = path.resolve(__dirname, '..', 'src', 'rulesets');
    const files = fs.readdirSync(rulesetsDir).filter((f) => f.endsWith('.werwolf')).sort();
    expect(files).toEqual(['core.werwolf', 'freiburg.werwolf', 'hausregeln.werwolf']);

    const sources = files.map((file) => ({
      file,
      source: fs.readFileSync(path.join(rulesetsDir, file), 'utf8'),
    }));
    const program = compileRulesets(sources);

    expect(program.errors).toEqual([]);
    expect(program.ambiguities).toEqual([]);

    // Roles registered into type hierarchy for 1D on_drug dispatch
    expect(program.types['Vampir']?.parent).toBe('Role');
    expect(program.types['Zuhälter']?.parent).toBe('Role');
    expect(program.types['WeißerWolf']?.parent).toBe('Role');
    expect(program.types['Jäger']?.parent).toBe('Role');

    // Faction & Kotlin-style delegation checks
    expect(program.factions['Wolves']?.icon).toBe('🐺');
    expect(program.factions['Wolves']?.color).toBe('#ef4444');
    expect(program.roles['Werwolf']?.icon).toBe('🐺');
    expect(program.roles['Werwolf']?.color).toBe('#ef4444');
    expect(program.roles['Werwolf']?.aura).toBe('AuraBöse');
    expect(program.roles['Werwolf']?.winsWith).toEqual({ kind: 'faction', factionId: 'Wolves' });
    expect(program.roles['Werwolf']?.traits).toContain('Group.Wolves');

    expect(program.roles['Vampir']?.icon).toBe('🧛');
    expect(program.roles['Vampir']?.color).toBe('#dc2626');
    expect(program.roles['Vampir']?.aura).toBe('AuraVampir');
    expect(program.roles['Vampir']?.winsWith).toEqual({ kind: 'faction', factionId: 'Vampires' });

    expect(program.roles['WeißerWolf']?.winsWith).toEqual({ kind: 'self' });
    expect(program.roles['WeißerWolf']?.traits).toContain('Group.Wolves');
    expect(program.roles['WeißerWolf']?.traits).not.toContain('Faction.Wolves');
    expect(program.roles['WeißerWolf']?.icon).toBe('🐺‍❄️');

    expect(program.roles['Gerber']?.winsWith).toEqual({ kind: 'faction', factionId: 'Village' });
    expect(program.roles['Gerber']?.winCondition?.day).toBe(1);
    expect(program.roles['Gerber']?.winCondition?.buff).toBe('GerberDrugWin');

    expect(program.roles['Drogendealer']).toBeDefined();
    expect(program.roles['Guard']).toBeDefined();
    expect(program.roles['Prinz']?.intrinsicDefense).toBe('PrinzSchutz');
    expect(program.types['PrinzSchutz']?.parent).toBe('PassiveDefense');
    expect(program.roles['Vampir']?.intrinsicDefense).toBe('VampirImmunität');
    expect(program.roles['Inquisitor']?.prompts[0]?.emits).toEqual([
      { kind: 'effect', effectType: 'InquisitorLinse' },
      { kind: 'effect', effectType: 'InquisitorBrand' },
    ]);
    const pimpDrugRule = program.rules.find(
      (r) => r.fn === 'on_drug' && r.argTypes[0] === 'Zuhälter' && r.layer === 'freiburg',
    );
    expect(pimpDrugRule?.outcome.kind).toBe('Action');
    if (pimpDrugRule?.outcome.kind === 'Action') {
      expect(pimpDrugRule.outcome.action.select).toEqual({ min: 2, max: 2, pool: 'alive' });
      expect(pimpDrugRule.outcome.action.emits).toEqual([{ kind: 'move', subject: 'target' }]);
    }
    expect(program.targetModes['GuardSchutz']).toBe('ByActorLocation');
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

  it('supports ruleset extends precedence, anonymous prompts, and wins_with delegation without @layer', () => {
    const aaronRuleset = `
ruleset aaron extends freiburg

rule resolve(Vampirbiss, Heiltrank) => Pierce("Heiltrank wirkt nicht gegen Vampirbiss")
rule on_drug(Gerber) => Announce("Hausregel: Gerber feiert", "Override")
bind TargetMode(SeherLinse) = ByHouse

faction Freimaurer {
  label: "Freimaurer"
  icon: "🧱"
  color: "#38bdf8"
  wins_with: Village
  prompt {
    label: "Freimaurer sehen sich"
    at: night(15)
    select: 0..1 from alive where !self
    emit: [Link(mason, symmetric)]
  }
}

role Maurer joins Freimaurer {}
`;
    const program = loadBuiltinProgram(aaronRuleset);
    expect(program.errors).toEqual([]);
    expect(program.ambiguities).toEqual([]);
    expect(program.targetModes['SeherLinse']).toBe('ByHouse');

    const aaronRs = program.rulesets.find((r) => r.id === 'aaron');
    expect(aaronRs?.extends).toBe('freiburg');

    const drugRule = program.rules.find(
      (r) => r.fn === 'on_drug' && r.layer === 'aaron' && r.argTypes[0] === 'Gerber',
    );
    expect(drugRule?.outcome.kind).toBe('Announce');
    expect(drugRule?.layerRank).toBe(2);

    const mason = program.roles['Maurer'];
    expect(mason?.icon).toBe('🧱');
    expect(mason?.winsWith).toEqual({ kind: 'faction', factionId: 'Village' });
    expect(mason?.prompts[0]?.id).toBe('Freimaurer#1');
    expect(mason?.prompts[0]?.scope).toEqual({ kind: 'group', trait: 'Group.Freimaurer' });

    // Verify all 3 SeerModes compile cleanly with 0 errors and 0 ambiguities
    const revealProg = loadBuiltinProgram(undefined, 'reveal');
    expect(revealProg.errors).toEqual([]);
    expect(revealProg.ambiguities).toEqual([]);
    expect(revealProg.types['SeherLinse']?.parent).toBe('RevealInfo');

    const auraProg = loadBuiltinProgram(undefined, 'aura');
    expect(auraProg.errors).toEqual([]);
    expect(auraProg.ambiguities).toEqual([]);
    expect(auraProg.types['SeherLinse']?.parent).toBe('AuraInfo');

    const druggedRevealProg = loadBuiltinProgram(undefined, 'drugged_reveal');
    expect(druggedRevealProg.errors).toEqual([]);
    expect(druggedRevealProg.ambiguities).toEqual([]);
    expect(druggedRevealProg.types['SeherLinse']?.parent).toBe('AuraInfo');
    expect(druggedRevealProg.types['SeherVollLinse']?.parent).toBe('RevealInfo');
  });
});
