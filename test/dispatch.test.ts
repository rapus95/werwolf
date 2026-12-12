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
    Kill: { name: 'Kill', kind: 'abstract', parent: 'Effect', fields: [] },
    NachtAngriff: { name: 'NachtAngriff', kind: 'abstract', parent: 'Kill', fields: [] },
    WolfAngriff: { name: 'WolfAngriff', kind: 'abstract', parent: 'NachtAngriff', fields: [] },
    GiftAngriff: { name: 'GiftAngriff', kind: 'abstract', parent: 'NachtAngriff', fields: [] },
    Unblockbar: { name: 'Unblockbar', kind: 'abstract', parent: 'Kill', fields: [] },
    DefenseOrNone: { name: 'DefenseOrNone', kind: 'abstract', parent: 'Effect', fields: [] },
    KeinSchutz: { name: 'KeinSchutz', kind: 'struct', parent: 'DefenseOrNone', fields: [] },
    Defense: { name: 'Defense', kind: 'abstract', parent: 'DefenseOrNone', fields: [] },
    Wolfsbiss: { name: 'Wolfsbiss', kind: 'struct', parent: 'WolfAngriff', fields: [] },
    Gifttrank: { name: 'Gifttrank', kind: 'struct', parent: 'GiftAngriff', fields: [] },
    Vampirbiss: { name: 'Vampirbiss', kind: 'struct', parent: 'NachtAngriff', fields: [] },
    Liebeskummer: { name: 'Liebeskummer', kind: 'struct', parent: 'Unblockbar', fields: [] },
    WächterOpfer: { name: 'WächterOpfer', kind: 'struct', parent: 'Unblockbar', fields: [] },
    GuardSchutz: { name: 'GuardSchutz', kind: 'struct', parent: 'Defense', fields: [] },
    Heiltrank: { name: 'Heiltrank', kind: 'struct', parent: 'Defense', fields: [] },
    VampirImmunität: { name: 'VampirImmunität', kind: 'struct', parent: 'Defense', fields: [] },
    Role: { name: 'Role', kind: 'abstract', parent: null, fields: [] },
    Vampir: { name: 'Vampir', kind: 'struct', parent: 'Role', fields: [] },
    Dorfbewohner: { name: 'Dorfbewohner', kind: 'struct', parent: 'Role', fields: [] },
  };
}

describe('Type Hierarchy & 1D/2D Layered Multiple Dispatch', () => {
  it('computes subtype distances and detects cycles', () => {
    const types = makeHierarchy();
    expect(validateTypeHierarchy(types)).toEqual([]);
    expect(subtypeDistance(types, 'Wolfsbiss', 'Effect')).toBe(4);
    expect(subtypeDistance(types, 'Wolfsbiss', 'Wolfsbiss')).toBe(0);
    expect(subtypeDistance(types, 'Wolfsbiss', 'Defense')).toBeNull();
    expect(isSubtype(types, 'Gifttrank', 'NachtAngriff')).toBe(true);

    const cyclic: Record<string, TypeNode> = {
      A: { name: 'A', kind: 'abstract', parent: 'B', fields: [] },
      B: { name: 'B', kind: 'abstract', parent: 'A', fields: [] },
    };
    const errors = validateTypeHierarchy(cyclic);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]?.severity).toBe('error');
  });

  it('picks the more specific tuple via Julia-style specificity and supports Guard outcomes', () => {
    const types = makeHierarchy();
    const rules: RuleDef[] = [
      {
        id: 'r_heal',
        fn: 'resolve',
        argTypes: ['NachtAngriff', 'Heiltrank'],
        layer: 'core',
        outcome: { kind: 'Block', reason: 'Heiltrank rettet' },
      },
      {
        id: 'r_poison_heal',
        fn: 'resolve',
        argTypes: ['GiftAngriff', 'Heiltrank'],
        layer: 'core',
        outcome: { kind: 'Pierce', reason: 'Gifttrank durchdringt Heiltrank' },
      },
      {
        id: 'r_guard',
        fn: 'resolve',
        argTypes: ['NachtAngriff', 'GuardSchutz'],
        layer: 'core',
        outcome: { kind: 'SacrificeDefender', selfKillType: 'WächterOpfer', reason: 'Guard opfert sich' },
      },
      {
        id: 'r_guard_poison',
        fn: 'resolve',
        argTypes: ['GiftAngriff', 'GuardSchutz'],
        layer: 'core',
        outcome: { kind: 'CollateralDefender', selfKillType: 'WächterOpfer', reason: 'Gift tötet Guard mit' },
      },
    ];

    const wolfVsGuard = dispatchMethod('resolve', ['Wolfsbiss', 'GuardSchutz'], rules, types);
    expect(wolfVsGuard.ok).toBe(true);
    if (wolfVsGuard.ok) expect(wolfVsGuard.outcome.kind).toBe('SacrificeDefender');

    const poisonVsGuard = dispatchMethod('resolve', ['Gifttrank', 'GuardSchutz'], rules, types);
    expect(poisonVsGuard.ok).toBe(true);
    if (poisonVsGuard.ok) expect(poisonVsGuard.outcome.kind).toBe('CollateralDefender');

    const poisonVsHeal = dispatchMethod('resolve', ['Gifttrank', 'Heiltrank'], rules, types);
    expect(poisonVsHeal.ok).toBe(true);
    if (poisonVsHeal.ok) expect(poisonVsHeal.outcome.kind).toBe('Pierce');
  });

  it('dispatches 1D on_drug(Role) with fallback and role specialization', () => {
    const types = makeHierarchy();
    const rules: RuleDef[] = [
      {
        id: 'drug_fallback',
        fn: 'on_drug',
        argTypes: ['Role'],
        layer: 'core',
        outcome: { kind: 'Announce', text: 'Spritzenproblem', reason: 'Fallback' },
      },
      {
        id: 'drug_vamp',
        fn: 'on_drug',
        argTypes: ['Vampir'],
        layer: 'pack',
        outcome: {
          kind: 'Action',
          action: {
            label: 'Extra Biss',
            guard: { kind: 'always' },
            select: { min: 0, max: 1, pool: 'alive' },
            emits: [{ kind: 'effect', effectType: 'Vampirbiss' }],
            hint: { kind: 'none' },
          },
          reason: 'Extra Biss',
        },
      },
    ];

    const dorfi = dispatchMethod('on_drug', ['Dorfbewohner'], rules, types);
    expect(dorfi.ok).toBe(true);
    if (dorfi.ok) expect(dorfi.outcome.kind).toBe('Announce');

    const vampir = dispatchMethod('on_drug', ['Vampir'], rules, types);
    expect(vampir.ok).toBe(true);
    if (vampir.ok) {
      expect(vampir.outcome.kind).toBe('Action');
      expect(vampir.overridden.map((r) => r.id)).toContain('drug_fallback');
    }
  });

  it('resolves cross-layer Type Piracy deterministically (houserule > pack > core)', () => {
    const types = makeHierarchy();
    const rules: RuleDef[] = [
      {
        id: 'core_generic',
        fn: 'resolve',
        argTypes: ['NachtAngriff', 'Heiltrank'],
        layer: 'core',
        outcome: { kind: 'Block', reason: 'Core block' },
      },
      {
        id: 'house_piracy',
        fn: 'resolve',
        argTypes: ['Vampirbiss', 'Heiltrank'],
        layer: 'houserule',
        outcome: { kind: 'Pierce', reason: 'House rule: heal fails on bite' },
      },
    ];

    const resExact = dispatchMethod('resolve', ['Vampirbiss', 'Heiltrank'], rules, types);
    expect(resExact.ok).toBe(true);
    if (resExact.ok) {
      expect(resExact.winner.id).toBe('house_piracy');
      expect(resExact.overridden.map((r) => r.id)).toContain('core_generic');
    }
  });

  it('prevents broad higher-layer rules from swallowing stricter lower-layer rules and catches cross-layer ambiguities', () => {
    const types = makeHierarchy();
    const withGuard: RuleDef[] = [
      {
        id: 'pack_guard',
        fn: 'resolve',
        argTypes: ['NachtAngriff', 'GuardSchutz'],
        layer: 'pack',
        layerRank: 1,
        outcome: { kind: 'SacrificeDefender', selfKillType: 'WächterOpfer', reason: 'Guard opfert sich' },
      },
      {
        id: 'house_broad',
        fn: 'resolve',
        argTypes: ['Kill', 'Defense'],
        layer: 'houserule',
        layerRank: 2,
        outcome: { kind: 'Pierce', reason: 'Breite Hausregel' },
      },
    ];

    // Strict pack rule GuardSchutz dominates broad houserule (Kill, Defense)
    const guarded = dispatchMethod('resolve', ['Wolfsbiss', 'GuardSchutz'], withGuard, types);
    expect(guarded.ok).toBe(true);
    if (guarded.ok) {
      expect(guarded.winner.id).toBe('pack_guard');
    }

    // Incomparable rules across DIFFERENT layers must be reported globally
    const crossLayerConflict: RuleDef[] = [
      {
        id: 'core_left',
        fn: 'resolve',
        argTypes: ['Wolfsbiss', 'Defense'],
        layer: 'core',
        layerRank: 0,
        outcome: { kind: 'Pierce', reason: 'Left' },
      },
      {
        id: 'house_right',
        fn: 'resolve',
        argTypes: ['Kill', 'GuardSchutz'],
        layer: 'houserule',
        layerRank: 2,
        outcome: { kind: 'Block', reason: 'Right' },
      },
    ];
    expect(checkAmbiguities(crossLayerConflict, types).length).toBeGreaterThan(0);

    // Same-signature override in higher layer breaks ties cleanly without ambiguity
    const exactOverride: RuleDef[] = [
      {
        id: 'core_rule',
        fn: 'resolve',
        argTypes: ['NachtAngriff', 'Heiltrank'],
        layer: 'core',
        layerRank: 0,
        outcome: { kind: 'Block', reason: 'Core' },
      },
      {
        id: 'house_exact',
        fn: 'resolve',
        argTypes: ['NachtAngriff', 'Heiltrank'],
        layer: 'houserule',
        layerRank: 2,
        outcome: { kind: 'Pierce', reason: 'House override' },
      },
    ];
    expect(checkAmbiguities(exactOverride, types)).toEqual([]);
    const overridden = dispatchMethod('resolve', ['Wolfsbiss', 'Heiltrank'], exactOverride, types);
    expect(overridden.ok).toBe(true);
    if (overridden.ok) expect(overridden.winner.id).toBe('house_exact');
  });

  it('detects static AmbiguousMethodError when two same-layer rules are incomparable', () => {
    const types = makeHierarchy();
    const ambiguousRules: RuleDef[] = [
      {
        id: 'r_left',
        fn: 'resolve',
        argTypes: ['Wolfsbiss', 'Defense'],
        layer: 'pack',
        outcome: { kind: 'Pierce', reason: 'Left' },
      },
      {
        id: 'r_right',
        fn: 'resolve',
        argTypes: ['Kill', 'GuardSchutz'],
        layer: 'pack',
        outcome: { kind: 'Block', reason: 'Right' },
      },
    ];

    const ambiguities = checkAmbiguities(ambiguousRules, types);
    expect(ambiguities.length).toBeGreaterThan(0);
    expect(ambiguities[0]?.witnessTuple).toEqual(['Wolfsbiss', 'GuardSchutz']);
  });
});
