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
    Defense: { name: 'Defense', kind: 'abstract', parent: 'Effect', fields: [] },
    WolfAttack: { name: 'WolfAttack', kind: 'struct', parent: 'Lethal', fields: ['actor', 'target'] },
    WitchPoison: { name: 'WitchPoison', kind: 'struct', parent: 'Lethal', fields: ['actor', 'target'] },
    VampireBite: { name: 'VampireBite', kind: 'struct', parent: 'Lethal', fields: ['actor', 'target'] },
    Protect: { name: 'Protect', kind: 'struct', parent: 'Defense', fields: ['actor', 'target'] },
    WitchHeal: { name: 'WitchHeal', kind: 'struct', parent: 'Defense', fields: ['actor', 'target'] },
  };
}

describe('Type Hierarchy & Layered Multiple Dispatch', () => {
  it('computes subtype distances and detects cycles', () => {
    const types = makeHierarchy();
    expect(validateTypeHierarchy(types)).toEqual([]);
    expect(subtypeDistance(types, 'WolfAttack', 'Effect')).toBe(2);
    expect(subtypeDistance(types, 'WolfAttack', 'WolfAttack')).toBe(0);
    expect(subtypeDistance(types, 'WolfAttack', 'Defense')).toBeNull();
    expect(isSubtype(types, 'WitchPoison', 'Lethal')).toBe(true);

    const cyclic: Record<string, TypeNode> = {
      A: { name: 'A', kind: 'abstract', parent: 'B', fields: [] },
      B: { name: 'B', kind: 'abstract', parent: 'A', fields: [] },
    };
    const errors = validateTypeHierarchy(cyclic);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]?.severity).toBe('error');
  });

  it('picks the more specific tuple via Julia-style specificity partial order', () => {
    const types = makeHierarchy();
    const rules: RuleDef[] = [
      {
        id: 'r1',
        fn: 'resolve',
        argTypes: ['Lethal', 'Defense'],
        layer: 'core',
        outcome: { kind: 'Blocked', reason: 'Standard block' },
      },
      {
        id: 'r2',
        fn: 'resolve',
        argTypes: ['WitchPoison', 'Protect'],
        layer: 'core',
        outcome: { kind: 'Pierced', reason: 'Poison pierces normal protect' },
      },
    ];

    const wolfVsProtect = dispatchMethod('resolve', ['WolfAttack', 'Protect'], rules, types);
    expect(wolfVsProtect.ok).toBe(true);
    if (wolfVsProtect.ok) {
      expect(wolfVsProtect.winner.id).toBe('r1');
      expect(wolfVsProtect.outcome.kind).toBe('Blocked');
    }

    const poisonVsProtect = dispatchMethod('resolve', ['WitchPoison', 'Protect'], rules, types);
    expect(poisonVsProtect.ok).toBe(true);
    if (poisonVsProtect.ok) {
      expect(poisonVsProtect.winner.id).toBe('r2');
      expect(poisonVsProtect.outcome.kind).toBe('Pierced');
      expect(poisonVsProtect.overridden.map((r) => r.id)).toContain('r1');
    }
  });

  it('resolves cross-layer Type Piracy deterministically (houserule > pack > core)', () => {
    const types = makeHierarchy();
    const rules: RuleDef[] = [
      {
        id: 'core_generic',
        fn: 'resolve',
        argTypes: ['Lethal', 'Defense'],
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

    // Even if a houserule matches a broader or exact tuple, higher layer wins deterministically
    const broadHouseRule: RuleDef = {
      id: 'house_broad',
      fn: 'resolve',
      argTypes: ['Lethal', 'WitchHeal'],
      layer: 'houserule',
      outcome: { kind: 'Pierced', reason: 'House rule overrides core' },
    };

    const res = dispatchMethod(
      'resolve',
      ['WolfAttack', 'WitchHeal'],
      [rules[0]!, broadHouseRule],
      types,
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.winner.id).toBe('house_broad');
      expect(res.winner.layer).toBe('houserule');
      expect(res.overridden.map((r) => r.id)).toContain('core_generic');
    }

    const resExact = dispatchMethod('resolve', ['VampireBite', 'WitchHeal'], rules, types);
    expect(resExact.ok).toBe(true);
    if (resExact.ok) {
      expect(resExact.winner.id).toBe('house_piracy');
    }
  });

  it('detects static AmbiguousMethodError when two same-layer rules are incomparable', () => {
    const types = makeHierarchy();
    const ambiguousRules: RuleDef[] = [
      {
        id: 'r_left',
        fn: 'resolve',
        argTypes: ['WolfAttack', 'Defense'], // distances on (WolfAttack, Protect): (0, 1)
        layer: 'pack',
        outcome: { kind: 'Pierced', reason: 'Left' },
      },
      {
        id: 'r_right',
        fn: 'resolve',
        argTypes: ['Lethal', 'Protect'], // distances on (WolfAttack, Protect): (1, 0)
        layer: 'pack',
        outcome: { kind: 'Blocked', reason: 'Right' },
      },
    ];

    const ambiguities = checkAmbiguities(ambiguousRules, types);
    expect(ambiguities.length).toBeGreaterThan(0);
    expect(ambiguities[0]?.layer).toBe('pack');
    expect(ambiguities[0]?.witnessTuple).toEqual(['WolfAttack', 'Protect']);

    const runtimeRes = dispatchMethod(
      'resolve',
      ['WolfAttack', 'Protect'],
      ambiguousRules,
      types,
    );
    expect(runtimeRes.ok).toBe(false);
    if (!runtimeRes.ok) {
      expect(runtimeRes.error).toBe('ambiguous');
    }
  });
});
