import type {
  AmbiguityDiagnostic,
  DispatchFnName,
  DslDiagnostic,
  RuleDef,
  RuleLayer,
  TypeNode,
} from '../dsl/ir.ts';
import type { DispatchOutcome } from './types.ts';

const LEGACY_LAYER_RANK: Readonly<Record<string, number>> = {
  core: 0,
  pack: 1,
  houserule: 2,
};

function getRuleRank(rule: RuleDef): number {
  return rule.layerRank ?? LEGACY_LAYER_RANK[rule.layer] ?? 0;
}

export function validateTypeHierarchy(
  types: Readonly<Record<string, TypeNode>>,
): readonly DslDiagnostic[] {
  const diagnostics: DslDiagnostic[] = [];

  for (const node of Object.values(types)) {
    if (node.parent !== null && !types[node.parent]) {
      diagnostics.push({
        severity: 'error',
        message: `Typ "${node.name}" erbt von unbekanntem Basistyp "${node.parent}".`,
        file: node.span?.file ?? '<types>',
        line: node.span?.line ?? 1,
        col: node.span?.col ?? 1,
      });
    }

    const visited = new Set<string>([node.name]);
    let cur = node.parent;
    while (cur !== null) {
      if (visited.has(cur)) {
        diagnostics.push({
          severity: 'error',
          message: `Zyklus in Typ-Hierarchie erkannt bei "${node.name}" -> "${cur}".`,
          file: node.span?.file ?? '<types>',
          line: node.span?.line ?? 1,
          col: node.span?.col ?? 1,
        });
        break;
      }
      visited.add(cur);
      cur = types[cur]?.parent ?? null;
    }
  }

  return diagnostics;
}

export function subtypeDistance(
  types: Readonly<Record<string, TypeNode>>,
  sub: string,
  sup: string,
): number | null {
  if (sub === sup) return 0;
  let dist = 0;
  let cur: string | null = sub;
  const visited = new Set<string>();

  while (cur !== null) {
    if (visited.has(cur)) return null;
    visited.add(cur);
    if (cur === sup) return dist;
    const node: TypeNode | undefined = types[cur];
    if (!node) return null;
    cur = node.parent;
    dist += 1;
  }

  return null;
}

export function isSubtype(
  types: Readonly<Record<string, TypeNode>>,
  sub: string,
  sup: string,
): boolean {
  return subtypeDistance(types, sub, sup) !== null;
}

function strictlyMoreSpecific(
  types: Readonly<Record<string, TypeNode>>,
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  let hasStrict = false;
  for (let i = 0; i < a.length; i += 1) {
    const d = subtypeDistance(types, a[i]!, b[i]!);
    if (d === null) return false;
    if (d > 0) hasStrict = true;
  }
  return hasStrict;
}

function minimalDominantRules(
  rules: readonly RuleDef[],
  types: Readonly<Record<string, TypeNode>>,
): readonly RuleDef[] {
  return rules.filter((candidate) => {
    const dominated = rules.some(
      (other) =>
        other.id !== candidate.id &&
        strictlyMoreSpecific(types, other.argTypes, candidate.argTypes),
    );
    return !dominated;
  });
}

export function dispatchMethod(
  fn: DispatchFnName,
  argTypes: readonly string[],
  rules: readonly RuleDef[],
  types: Readonly<Record<string, TypeNode>>,
): DispatchOutcome {
  const matching = rules.filter(
    (r) =>
      r.fn === fn &&
      r.argTypes.length === argTypes.length &&
      r.argTypes.every((expected, i) => subtypeDistance(types, argTypes[i]!, expected) !== null),
  );

  if (matching.length === 0) {
    return {
      ok: false,
      fn,
      argTypes,
      error: 'no_matching_rule',
      message: `Keine Dispatch-Regel für ${fn}(${argTypes.join(', ')}) gefunden.`,
    };
  }

  let maxRank = -1;
  for (const r of matching) {
    const rank = getRuleRank(r);
    if (rank > maxRank) maxRank = rank;
  }

  const topLayer = matching.filter((r) => getRuleRank(r) === maxRank);
  const minimal = minimalDominantRules(topLayer, types);

  if (minimal.length > 1) {
    const ruleA = minimal[0]!;
    const ruleB = minimal[1]!;
    const message = `AmbiguousMethodError in ${fn}(${argTypes.join(', ')}) auf Layer "${ruleA.layer}": "${ruleA.id}" (${ruleA.argTypes.join(', ')}) kollidiert mit "${ruleB.id}" (${ruleB.argTypes.join(', ')}).`;
    return {
      ok: false,
      fn,
      argTypes,
      error: 'ambiguous',
      message,
      ambiguity: {
        fn,
        layer: ruleA.layer,
        ruleA,
        ruleB,
        witnessTuple: argTypes,
        message,
      },
    };
  }

  const winner = minimal[0]!;
  const overridden = matching.filter((r) => r.id !== winner.id);

  return {
    ok: true,
    fn,
    argTypes,
    winner,
    overridden,
    outcome: winner.outcome,
  };
}

function recordAmbiguity(
  found: Map<string, AmbiguityDiagnostic>,
  fn: DispatchFnName,
  layer: RuleLayer,
  tuple: readonly string[],
  minimal: readonly RuleDef[],
): void {
  const ruleA = minimal[0]!;
  const ruleB = minimal[1]!;
  const pairKey = [fn, layer, ruleA.id, ruleB.id].sort().join('|');
  if (!found.has(pairKey)) {
    found.set(pairKey, {
      fn,
      layer,
      ruleA,
      ruleB,
      witnessTuple: tuple,
      message: `AmbiguousMethodError in ${fn} auf Layer "${layer}" für (${tuple.join(', ')}): (${ruleA.argTypes.join(', ')}) vs. (${ruleB.argTypes.join(', ')})`,
    });
  }
}

export function checkAmbiguities(
  rules: readonly RuleDef[],
  types: Readonly<Record<string, TypeNode>>,
): readonly AmbiguityDiagnostic[] {
  const concreteTypes = Object.values(types)
    .filter((t) => t.kind === 'struct')
    .map((t) => t.name);

  if (concreteTypes.length === 0) return [];

  const fns: readonly DispatchFnName[] = ['resolve', 'inspect', 'on_drug'];
  const layers = Array.from(new Set(rules.map((r) => r.layer)));
  const found = new Map<string, AmbiguityDiagnostic>();

  for (const fn of fns) {
    for (const layer of layers) {
      const layerRules = rules.filter((r) => r.fn === fn && r.layer === layer);
      if (layerRules.length < 2) continue;

      if (fn === 'on_drug') {
        const unaryRules = layerRules.filter((r) => r.argTypes.length === 1);
        for (const t0 of concreteTypes) {
          const matching = unaryRules.filter(
            (r) => subtypeDistance(types, t0, r.argTypes[0]!) !== null,
          );
          if (matching.length < 2) continue;
          const minimal = minimalDominantRules(matching, types);
          if (minimal.length > 1) {
            recordAmbiguity(found, fn, layer, [t0], minimal);
          }
        }
        continue;
      }

      const binaryRules = layerRules.filter((r) => r.argTypes.length === 2);
      for (const t0 of concreteTypes) {
        for (const t1 of concreteTypes) {
          const matching = binaryRules.filter(
            (r) =>
              subtypeDistance(types, t0, r.argTypes[0]!) !== null &&
              subtypeDistance(types, t1, r.argTypes[1]!) !== null,
          );
          if (matching.length < 2) continue;
          const minimal = minimalDominantRules(matching, types);
          if (minimal.length > 1) {
            recordAmbiguity(found, fn, layer, [t0, t1], minimal);
          }
        }
      }
    }
  }

  return Array.from(found.values());
}
