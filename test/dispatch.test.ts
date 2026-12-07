import { describe, expect, it } from 'vitest';
import type { RuleDef, TypeNode } from '../src/dsl/ir.ts';
import {
  checkAmbiguities,
  dispatchMethod,
  isSubtype,
  subtypeDistance,
  validateTypeHierarchy,
} from '../src/engine/dispatch.ts';

function makeHierarchy(): Record<string, TypeNode> {
  return {
    Effect: { name: 'Effect', kind: 'abstract', parent: null, fields: [] },
    Lethal: { name: 'Lethal', kind: 'abstract', parent: 'Effect', fields: [] },
    NightAttack: { name: 'NightAttack', kind: 'abstract', parent: 'Lethal', fields: [] },
    WolfLethal: { name: 'WolfLethal', kind: 'abstract', parent: 'NightAttack', fields: [] },
    PoisonAttack: { name: 'PoisonAttack', kind: 'abstract', parent: 'NightAttack', fields: [] },
    UnblockableLethal: { name: 'UnblockableLethal', kind: 'abstract', parent: 'Lethal', fields: [] },
    DefenseOrNone: { name: 'DefenseOrNone', kind: 'abstract', parent: 'Effect', fields: [] },
    NoDefense: { name: 'NoDefense', kind: 'struct', parent: 'DefenseOrNone', fields: [] },
    Defense: { name: 'Defense', kind: 'abstract', parent: 'DefenseOrNone', fields: [] },
    WolfAttack: { name: 'WolfAttack', kind: 'struct', parent: 'WolfLethal', fields: ['actor', 'target'] },
    WitchPoison: { name: 'WitchPoison', kind: 'struct', parent: 'PoisonAttack', fields: ['actor', 'target'] },
    VampireBite: { name: 'VampireBite', kind: 'struct', parent: 'NightAttack', fields: ['actor', 'target'] },
    Heartbreak: { name: 'Heartbreak', kind: 'struct', parent: 'UnblockableLethal', fields: ['actor', 'target'] },
    GuardHouse: { name: 'GuardHouse', kind: 'struct', parent: 'Defense', fields: ['actor', 'target'] },
    WitchHeal: { name: 'WitchHeal', kind: 'struct', parent: 'Defense', fields: ['actor', 'target'] },
    VampireImmunity: { name: 'VampireImmunity', kind: 'struct', parent: 'Defense', fields: [] },
    Role: { name: 'Role', kind: 'abstract', parent: null, fields: [] },
    Vampir: { name: 'Vampir', kind: 'struct', parent: 'Role', fields: [] },
    Dorfbewohner: { name: 'Dorfbewohner', kind: 'struct', parent: 'Role', fields: [] },
    DrugKind: { name: 'DrugKind', kind: 'abstract', parent: null, fields: [] },
    StandardDrug: { name: 'StandardDrug', kind: 'struct', parent: 'DrugKind', fields: [] },
  };
}

describe('Type Hierarchy & Layered Multiple Dispatch', () => {
  it('computes subtype distances and detects cycles', () => {
    const types = makeHierarchy();
    expect(validateTypeHierarchy(types)).toEqual([]);
    expect(subtypeDistance(types, 'WolfAttack', 'Effect')).toBe(4);
    expect(subtypeDistance(types, 'WolfAttack', 'WolfAttack')).toBe(0);
    expect(subtypeDistance(types, 'WolfAttack', 'Defense')).toBeNull();
    expect(isSubtype(types, 'WitchPoison', 'NightAttack')).toBe(true);

    const cyclic: Record<string, TypeNode> = {
      A: { name: 'A', kind: 'abstract', parent: 'B', fields: [] },
      B: { name: 'B', kind: 'abstract', parent: 'A', fields: [] },
    };
    const errors = validateTypeHierarchy(cyclic);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]?.severity).toBe('error');
  });

  it('picks the more specific tuple via Julia-style specificity and supports Guard/Vampire outcomes', () => {
    const types = makeHierarchy();
    const rules: RuleDef[] = [
      {
        id: 'r_heal',
        fn: 'resolve',
        argTypes: ['NightAttack', 'WitchHeal'],
        layer: 'core',
        outcome: { kind: 'Blocked', reason: 'Heiltrank rettet' },
      },
      {
        id: 'r_poison_heal',
        fn: 'resolve',
        argTypes: ['PoisonAttack', 'WitchHeal'],
        layer: 'core',
        outcome: { kind: 'Pierced', reason: 'Gifttrank durchdringt Heiltrank' },
      },
      {
        id: 'r_guard',
        fn: 'resolve',
        argTypes: ['NightAttack', 'GuardHouse'],
        layer: 'core',
        outcome: { kind: 'SacrificeDefender', reason: 'Guard opfert sich' },
      },
      {
        id: 'r_guard_poison',
        fn: 'resolve',
        argTypes: ['PoisonAttack', 'GuardHouse'],
        layer: 'core',
        outcome: { kind: 'CollateralDefender', reason: 'Gift tötet Guard mit' },
      },
    ];

    const wolfVsGuard = dispatchMethod('resolve', ['WolfAttack', 'GuardHouse'], rules, types);
    expect(wolfVsGuard.ok).toBe(true);
    if (wolfVsGuard.ok) expect(wolfVsGuard.outcome.kind).toBe('SacrificeDefender');

    const poisonVsGuard = dispatchMethod('resolve', ['WitchPoison', 'GuardHouse'], rules, types);
    expect(poisonVsGuard.ok).toBe(true);
    if (poisonVsGuard.ok) expect(poisonVsGuard.outcome.kind).toBe('CollateralDefender');

    const poisonVsHeal = dispatchMethod('resolve', ['WitchPoison', 'WitchHeal'], rules, types);
    expect(poisonVsHeal.ok).toBe(true);
    if (poisonVsHeal.ok) expect(poisonVsHeal.outcome.kind).toBe('Pierced');
  });

  it('dispatches on_drugs(Role, StandardDrug) with fallback and role specialization', () => {
    const types = makeHierarchy();
    const rules: RuleDef[] = [
      {
        id: 'drug_fallback',
        fn: 'on_drugs',
        argTypes: ['Role', 'DrugKind'],
        layer: 'core',
        outcome: { kind: 'Announce', text: 'Spritzenproblem', reason: 'Fallback' },
      },
      {
        id: 'drug_vamp',
        fn: 'on_drugs',
        argTypes: ['Vampir', 'StandardDrug'],
        layer: 'pack',
        outcome: { kind: 'GrantPrompt', promptId: 'vampire_drug_bite', reason: 'Extra Biss' },
      },
    ];

    const dorfi = dispatchMethod('on_drugs', ['Dorfbewohner', 'StandardDrug'], rules, types);
    expect(dorfi.ok).toBe(true);
    if (dorfi.ok) expect(dorfi.outcome.kind).toBe('Announce');

    const vampir = dispatchMethod('on_drugs', ['Vampir', 'StandardDrug'], rules, types);
    expect(vampir.ok).toBe(true);
    if (vampir.ok) {
      expect(vampir.outcome.kind).toBe('GrantPrompt');
      expect(vampir.overridden.map((r) => r.id)).toContain('drug_fallback');
    }
  });

  it('resolves cross-layer Type Piracy deterministically (houserule > pack > core)', () => {
    const types = makeHierarchy();
    const rules: RuleDef[] = [
      {
        id: 'core_generic',
        fn: 'resolve',
        argTypes: ['NightAttack', 'WitchHeal'],
        layer: 'core',
        outcome: { kind: 'Blocked', reason: 'Core block' },
      },
      {
        id: 'house_piracy',
        fn: 'resolve',
        argTypes: ['VampireBite', 'WitchHeal'],
        layer: 'houserule',
        outcome: { kind: 'Pierced', reason: 'House rule: heal fails on bite' },
      },
    ];

    const resExact = dispatchMethod('resolve', ['VampireBite', 'WitchHeal'], rules, types);
    expect(resExact.ok).toBe(true);
    if (resExact.ok) {
      expect(resExact.winner.id).toBe('house_piracy');
      expect(resExact.overridden.map((r) => r.id)).toContain('core_generic');
    }
  });

  it('detects static AmbiguousMethodError when two same-layer rules are incomparable', () => {
    const types = makeHierarchy();
    const ambiguousRules: RuleDef[] = [
      {
        id: 'r_left',
        fn: 'resolve',
        argTypes: ['WolfAttack', 'Defense'],
        layer: 'pack',
        outcome: { kind: 'Pierced', reason: 'Left' },
      },
      {
        id: 'r_right',
        fn: 'resolve',
        argTypes: ['Lethal', 'GuardHouse'],
        layer: 'pack',
        outcome: { kind: 'Blocked', reason: 'Right' },
      },
    ];

    const ambiguities = checkAmbiguities(ambiguousRules, types);
    expect(ambiguities.length).toBeGreaterThan(0);
    expect(ambiguities[0]?.witnessTuple).toEqual(['WolfAttack', 'GuardHouse']);
  });
});
