import { checkAmbiguities, validateTypeHierarchy } from '../engine/dispatch.ts';
import type {
  BundleDef,
  CompiledProgram,
  DslDiagnostic,
  PackIR,
  PromptDef,
  RoleDef,
  RuleDef,
  RuleLayer,
  TargetModeKind,
  TriggerRuleDef,
  TypeNode,
  WakeOrderDef,
} from './ir.ts';
import { parseKreis } from './parser.ts';

export type PackSourceInput = {
  readonly file: string;
  readonly source: string;
};

const LAYER_RANK: Readonly<Record<RuleLayer, number>> = {
  core: 0,
  pack: 1,
  houserule: 2,
};

export function compilePacks(sources: readonly PackSourceInput[]): CompiledProgram {
  const errors: DslDiagnostic[] = [];
  const packs: PackIR[] = [];
  const types: Record<string, TypeNode> = {};
  const targetModes: Record<string, TargetModeKind> = {};
  const bundles: Record<string, BundleDef> = {};
  const rawRoles: RoleDef[] = [];
  const rules: RuleDef[] = [];

  let bestWakeOrder: WakeOrderDef = { active: [], revealOnly: [] };
  let bestWakeRank = -1;

  for (const input of sources) {
    const parsed = parseKreis(input.source, input.file);
    errors.push(...parsed.errors);
    if (!parsed.pack) continue;
    packs.push(parsed.pack);

    for (const t of parsed.pack.types) {
      types[t.name] = t;
    }
    for (const tm of parsed.pack.targetModes) {
      targetModes[tm.effectType] = tm.mode;
    }
    for (const b of parsed.pack.bundles) {
      bundles[b.name] = b;
    }
    rawRoles.push(...parsed.pack.roles);
    rules.push(...parsed.pack.rules);

    if (parsed.pack.wakeOrder && LAYER_RANK[parsed.pack.layer] >= bestWakeRank) {
      bestWakeOrder = parsed.pack.wakeOrder;
      bestWakeRank = LAYER_RANK[parsed.pack.layer];
    }
  }

  // Register every role automatically as `struct <RoleName> <: Role` for first-class `on_drugs` dispatch
  if (types['Role']) {
    for (const role of rawRoles) {
      if (!types[role.id]) {
        types[role.id] = {
          name: role.id,
          kind: 'struct',
          parent: 'Role',
          fields: [],
        };
      }
    }
  }

  errors.push(...validateTypeHierarchy(types));

  const roles: Record<string, RoleDef> = {};
  for (const role of rawRoles) {
    const traitSet = new Set<string>();
    const prompts: PromptDef[] = [];
    const triggers: TriggerRuleDef[] = [];

    for (const bundleName of role.uses) {
      const b = bundles[bundleName];
      if (!b) {
        errors.push({
          severity: 'error',
          message: `Rolle "${role.id}" referenziert unbekanntes Bundle "${bundleName}".`,
          file: `${role.packId}.kreis`,
          line: 1,
          col: 1,
        });
        continue;
      }
      b.traits.forEach((tr) => traitSet.add(tr));
      prompts.push(...b.prompts);
      triggers.push(...b.triggers);
    }

    role.traits.forEach((tr) => traitSet.add(tr));
    for (const rep of role.replacements) {
      traitSet.delete(rep.from);
      traitSet.add(rep.to);
    }

    prompts.push(...role.prompts);
    triggers.push(...role.triggers);

    const promptById = new Map<string, PromptDef>();
    for (const p of prompts) {
      promptById.set(p.id, p);
    }

    if (role.intrinsicDefense && !types[role.intrinsicDefense]) {
      errors.push({
        severity: 'error',
        message: `Rolle "${role.id}" referenziert unbekannte intrinsic_defense "${role.intrinsicDefense}".`,
        file: `${role.packId}.kreis`,
        line: 1,
        col: 1,
      });
    }

    roles[role.id] = {
      ...role,
      traits: Array.from(traitSet),
      prompts: Array.from(promptById.values()),
      triggers,
    };
  }

  for (const r of rules) {
    for (const arg of r.argTypes) {
      if (!types[arg]) {
        errors.push({
          severity: 'error',
          message: `Regel "${r.id}" referenziert unbekannten Typ "${arg}".`,
          file: r.span?.file ?? '<rules>',
          line: r.span?.line ?? 1,
          col: r.span?.col ?? 1,
        });
      }
    }
  }

  for (const role of Object.values(roles)) {
    for (const p of role.prompts) {
      if (p.emit && !types[p.emit]) {
        errors.push({
          severity: 'error',
          message: `Prompt "${p.id}" der Rolle "${role.id}" emittiert unbekannten Typ "${p.emit}".`,
          file: `${role.packId}.kreis`,
          line: 1,
          col: 1,
        });
      }
    }
  }

  for (const rId of [...bestWakeOrder.active, ...bestWakeOrder.revealOnly]) {
    if (!roles[rId]) {
      errors.push({
        severity: 'error',
        message: `wake_order referenziert unbekannte Rolle "${rId}".`,
        file: '<wake_order>',
        line: 1,
        col: 1,
      });
    }
  }

  const ambiguities = checkAmbiguities(rules, types);

  return {
    types,
    targetModes,
    bundles,
    roles,
    rules,
    wakeOrder: bestWakeOrder,
    packs,
    errors,
    ambiguities,
  };
}
