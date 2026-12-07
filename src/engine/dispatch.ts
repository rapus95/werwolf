import type {
  AmbiguityDiagnostic,
  DispatchFnName,
  DslDiagnostic,
  RuleDef,
  RuleLayer,
  TypeNode,
} from '../dsl/ir.ts';
import type { DispatchOutcome } from './types.ts';

const LAYER_RANK: Readonly<Record<RuleLayer, number>> = {
  core: 0,
  pack: 1,
  houserule: 2,
};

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
  a: readonly [string, string],
  b: readonly [string, string],
): boolean {
  const d0 = subtypeDistance(types, a[0], b[0]);
  const d1 = subtypeDistance(types, a[1], b[1]);
  if (d0 === null || d1 === null) return false;
  return d0 > 0 || d1 > 0;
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
  argTypes: readonly [string, string],
  rules: readonly RuleDef[],
  types: Readonly<Record<string, TypeNode>>,
): DispatchOutcome {
  const matching = rules.filter(
    (r) =>
      r.fn === fn &&
      subtypeDistance(types, argTypes[0], r.argTypes[0]) !== null &&
      subtypeDistance(types, argTypes[1], r.argTypes[1]) !== null,
  );

  if (matching.length === 0) {
    return {
      ok: false,
      fn,
      argTypes,
      error: 'no_matching_rule',
      message: `Keine Dispatch-Regel für ${fn}(${argTypes[0]}, ${argTypes[1]}) gefunden.`,
    };
  }

  let maxRank = -1;
  for (const r of matching) {
    const rank = LAYER_RANK[r.layer];
    if (rank > maxRank) maxRank = rank;
  }

  const topLayer = matching.filter((r) => LAYER_RANK[r.layer] === maxRank);
  const minimal = minimalDominantRules(topLayer, types);

  if (minimal.length > 1) {
    const ruleA = minimal[0]!;
    const ruleB = minimal[1]!;
    const message = `AmbiguousMethodError in ${fn}(${argTypes[0]}, ${argTypes[1]}) auf Layer "${ruleA.layer}": "${ruleA.id}" (${ruleA.argTypes.join(', ')}) kollidiert mit "${ruleB.id}" (${ruleB.argTypes.join(', ')}).`;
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

export function checkAmbiguities(
  rules: readonly RuleDef[],
  types: Readonly<Record<string, TypeNode>>,
): readonly AmbiguityDiagnostic[] {
  const concreteTypes = Object.values(types)
    .filter((t) => t.kind === 'struct')
    .map((t) => t.name);

  if (concreteTypes.length === 0) return [];

  const fns: readonly DispatchFnName[] = ['resolve', 'reroute', 'inspect', 'on_drugs'];
  const layers: readonly RuleLayer[] = ['core', 'pack', 'houserule'];
  const found = new Map<string, AmbiguityDiagnostic>();

  for (const fn of fns) {
    for (const layer of layers) {
      const layerRules = rules.filter((r) => r.fn === fn && r.layer === layer);
      if (layerRules.length < 2) continue;

      for (const t0 of concreteTypes) {
        for (const t1 of concreteTypes) {
          const matching = layerRules.filter(
            (r) =>
              subtypeDistance(types, t0, r.argTypes[0]) !== null &&
              subtypeDistance(types, t1, r.argTypes[1]) !== null,
          );
          if (matching.length < 2) continue;

          const minimal = minimalDominantRules(matching, types);
          if (minimal.length > 1) {
            const ruleA = minimal[0]!;
            const ruleB = minimal[1]!;
            const pairKey = [fn, layer, ruleA.id, ruleB.id].sort().join('|');
            if (!found.has(pairKey)) {
              found.set(pairKey, {
                fn,
                layer,
                ruleA,
                ruleB,
                witnessTuple: [t0, t1],
                message: `AmbiguousMethodError in ${fn} auf Layer "${layer}" für (${t0}, ${t1}): (${ruleA.argTypes.join(', ')}) vs. (${ruleB.argTypes.join(', ')})`,
              });
            }
          }
        }
      }
    }
  }

  return Array.from(found.values());
}
