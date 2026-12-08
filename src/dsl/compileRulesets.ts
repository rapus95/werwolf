import { checkAmbiguities, isSubtype, validateTypeHierarchy } from '../engine/dispatch.ts';
import type {
  CompiledProgram,
  DslDiagnostic,
  EmitSpec,
  FactionDef,
  PartyRef,
  PromptDef,
  RoleDef,
  RuleDef,
  RulesetIR,
  TargetModeKind,
  TriggerRuleDef,
  TypeNode,
  WakeOrderDef,
} from './ir.ts';
import { parseWerwolf } from './parser.ts';

export type RulesetSourceInput = {
  readonly file: string;
  readonly source: string;
  readonly overrideBuiltinIfNoExtends?: boolean;
};

function validateEmits(
  emits: readonly EmitSpec[],
  types: Readonly<Record<string, TypeNode>>,
  contextLabel: string,
  file: string,
  errors: DslDiagnostic[],
): void {
  for (const em of emits) {
    if (em.kind === 'effect' && !types[em.effectType]) {
      errors.push({
        severity: 'error',
        message: `${contextLabel} emittiert unbekannten Typ "${em.effectType}".`,
        file,
        line: 1,
        col: 1,
      });
    }
  }
}

export function compileRulesets(sources: readonly RulesetSourceInput[]): CompiledProgram {
  const errors: DslDiagnostic[] = [];
  const parsedItems: {
    readonly ruleset: RulesetIR;
    readonly index: number;
    readonly overrideBuiltinIfNoExtends: boolean;
  }[] = [];

  sources.forEach((input, index) => {
    const parsed = parseWerwolf(input.source, input.file);
    errors.push(...parsed.errors);
    if (parsed.ruleset) {
      parsedItems.push({
        ruleset: parsed.ruleset,
        index,
        overrideBuiltinIfNoExtends: Boolean(input.overrideBuiltinIfNoExtends),
      });
    }
  });

  const byId = new Map<string, RulesetIR>();
  for (const item of parsedItems) {
    byId.set(item.ruleset.id, item.ruleset);
  }

  for (const item of parsedItems) {
    const ext = item.ruleset.extends;
    if (ext && !byId.has(ext)) {
      errors.push({
        severity: 'error',
        message: `Ruleset "${item.ruleset.id}" erweitert unbekanntes Ruleset "${ext}".`,
        file: item.ruleset.sourceFile,
        line: 1,
        col: 1,
      });
    }
  }

  const depthMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const reportedCycles = new Set<string>();

  const computeDepth = (id: string): number => {
    if (depthMemo.has(id)) return depthMemo.get(id)!;
    if (visiting.has(id)) {
      const rs = byId.get(id);
      if (!reportedCycles.has(id)) {
        reportedCycles.add(id);
        errors.push({
          severity: 'error',
          message: `Zyklus in ruleset extends erkannt bei "${id}".`,
          file: rs?.sourceFile ?? '<rulesets>',
          line: 1,
          col: 1,
        });
      }
      return 0;
    }
    visiting.add(id);
    const rs = byId.get(id);
    const parentId = rs?.extends;
    const depth = parentId && byId.has(parentId) ? computeDepth(parentId) + 1 : 0;
    visiting.delete(id);
    depthMemo.set(id, depth);
    return depth;
  };

  for (const item of parsedItems) {
    computeDepth(item.ruleset.id);
  }

  let maxBaseRank = 0;
  for (const item of parsedItems) {
    if (item.overrideBuiltinIfNoExtends && !item.ruleset.extends && item.ruleset.id !== 'core') {
      continue;
    }
    const d = depthMemo.get(item.ruleset.id) ?? 0;
    if (d > maxBaseRank) maxBaseRank = d;
  }

  const rankedItems = parsedItems
    .map((item) => {
      const isAdhocOverride =
        item.overrideBuiltinIfNoExtends && !item.ruleset.extends && item.ruleset.id !== 'core';
      const rank = isAdhocOverride ? maxBaseRank + 1 : (depthMemo.get(item.ruleset.id) ?? 0);
      return { ...item, rank };
    })
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  const rulesets: RulesetIR[] = [];
  const types: Record<string, TypeNode> = {};
  const targetModes: Record<string, TargetModeKind> = {};
  const factions: Record<string, FactionDef> = {};
  const rawRolesMap = new Map<string, RoleDef>();
  const rules: RuleDef[] = [];

  let bestWakeOrder: WakeOrderDef = { active: [], revealOnly: [] };
  let bestWakeRank = -1;

  for (const item of rankedItems) {
    const rs = item.ruleset;
    rulesets.push(rs);

    for (const t of rs.types) {
      types[t.name] = t;
    }
    for (const tm of rs.targetModes) {
      targetModes[tm.effectType] = tm.mode;
    }
    for (const f of rs.factions) {
      factions[f.id] = f;
    }
    for (const r of rs.roles) {
      rawRolesMap.set(r.id, r);
    }
    for (const rule of rs.rules) {
      rules.push({ ...rule, layerRank: item.rank });
    }

    if (rs.wakeOrder && item.rank >= bestWakeRank) {
      bestWakeOrder = rs.wakeOrder;
      bestWakeRank = item.rank;
    }
  }

  // Register every role automatically as `struct <RoleName> <: Role` for first-class 1D `on_drug` dispatch
  if (types['Role']) {
    for (const role of rawRolesMap.values()) {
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

  // Validate faction wins_with and aura references
  for (const f of Object.values(factions)) {
    if (f.winsWith.kind === 'faction' && !factions[f.winsWith.factionId]) {
      errors.push({
        severity: 'error',
        message: `Faction "${f.id}" referenziert unbekannte wins_with-Faction "${f.winsWith.factionId}".`,
        file: `${f.rulesetId}.werwolf`,
        line: 1,
        col: 1,
      });
    }
    if (f.aura && types['AuraTag'] && (!types[f.aura] || !isSubtype(types, f.aura, 'AuraTag'))) {
      errors.push({
        severity: 'error',
        message: `Faction "${f.id}" referenziert ungültige Aura "${f.aura}" (muss Subtyp von AuraTag sein).`,
        file: `${f.rulesetId}.werwolf`,
        line: 1,
        col: 1,
      });
    }
  }

  const reportedWinCycles = new Set<string>();
  const resolveFactionWinTarget = (factionId: string): PartyRef => {
    const visited = new Set<string>();
    let cur = factionId;
    while (factions[cur]) {
      if (visited.has(cur)) {
        if (!reportedWinCycles.has(cur)) {
          reportedWinCycles.add(cur);
          errors.push({
            severity: 'error',
            message: `Zyklus in wins_with bei Faction "${cur}".`,
            file: `${factions[cur]!.rulesetId}.werwolf`,
            line: 1,
            col: 1,
          });
        }
        return { kind: 'faction', factionId: cur };
      }
      visited.add(cur);
      const w = factions[cur]!.winsWith;
      if (w.kind === 'self') return { kind: 'faction', factionId: cur };
      if (!factions[w.factionId]) return { kind: 'faction', factionId: cur };
      cur = w.factionId;
    }
    return { kind: 'faction', factionId: cur };
  };

  for (const f of Object.values(factions)) {
    resolveFactionWinTarget(f.id);
    for (const p of f.prompts) {
      validateEmits(
        p.emits,
        types,
        `Prompt "${p.id}" der Faction "${f.id}"`,
        `${f.rulesetId}.werwolf`,
        errors,
      );
      if (p.hint.kind === 'aura_inspect' && !types[p.hint.lens]) {
        errors.push({
          severity: 'error',
          message: `Prompt "${p.id}" der Faction "${f.id}" nutzt unbekannte Linse "${p.hint.lens}".`,
          file: `${f.rulesetId}.werwolf`,
          line: 1,
          col: 1,
        });
      }
    }
  }

  const roles: Record<string, RoleDef> = {};
  for (const role of rawRolesMap.values()) {
    const joinedFactions: FactionDef[] = [];
    for (const factionId of role.joins) {
      const f = factions[factionId];
      if (!f) {
        errors.push({
          severity: 'error',
          message: `Rolle "${role.id}" joint unbekannter Faction "${factionId}".`,
          file: `${role.rulesetId}.werwolf`,
          line: 1,
          col: 1,
        });
        continue;
      }
      joinedFactions.push(f);
    }

    const icon = role.hasExplicitIcon
      ? role.icon
      : (joinedFactions[0]?.icon ?? role.icon);
    const color = role.hasExplicitColor
      ? role.color
      : (joinedFactions[0]?.color ?? role.color);
    const aura =
      role.aura ?? [...joinedFactions].reverse().find((f) => Boolean(f.aura))?.aura;

    if (aura && types['AuraTag'] && (!types[aura] || !isSubtype(types, aura, 'AuraTag'))) {
      errors.push({
        severity: 'error',
        message: `Rolle "${role.id}" referenziert ungültige Aura "${aura}" (muss Subtyp von AuraTag sein).`,
        file: `${role.rulesetId}.werwolf`,
        line: 1,
        col: 1,
      });
    }

    let resolvedWinsWith: PartyRef;
    if (role.explicitWinsWith) {
      if (role.explicitWinsWith.kind === 'self') {
        resolvedWinsWith = { kind: 'self' };
      } else {
        const targetId = role.explicitWinsWith.factionId;
        if (!factions[targetId]) {
          errors.push({
            severity: 'error',
            message: `Rolle "${role.id}" referenziert unbekannte wins_with-Faction "${targetId}".`,
            file: `${role.rulesetId}.werwolf`,
            line: 1,
            col: 1,
          });
          resolvedWinsWith = { kind: 'self' };
        } else {
          resolvedWinsWith = resolveFactionWinTarget(targetId);
        }
      }
    } else if (joinedFactions.length > 0) {
      resolvedWinsWith = resolveFactionWinTarget(joinedFactions[0]!.id);
    } else {
      resolvedWinsWith = { kind: 'self' };
    }

    const traitSet = new Set<string>();
    const prompts: PromptDef[] = [];
    const triggers: TriggerRuleDef[] = [];

    for (const f of joinedFactions) {
      f.traits.forEach((tr) => traitSet.add(tr));
      traitSet.add(`Group.${f.id}`);
      prompts.push(...f.prompts);
      triggers.push(...f.triggers);
    }

    if (resolvedWinsWith.kind === 'faction') {
      traitSet.add(`Faction.${resolvedWinsWith.factionId}`);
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
        file: `${role.rulesetId}.werwolf`,
        line: 1,
        col: 1,
      });
    }

    roles[role.id] = {
      ...role,
      icon,
      color,
      winsWith: resolvedWinsWith,
      aura,
      traits: Array.from(traitSet),
      prompts: Array.from(promptById.values()),
      triggers,
    };
  }

  for (const r of rules) {
    const ruleFile = r.span?.file ?? '<rules>';
    for (const arg of r.argTypes) {
      if (!types[arg]) {
        errors.push({
          severity: 'error',
          message: `Regel "${r.id}" referenziert unbekannten Typ "${arg}".`,
          file: ruleFile,
          line: r.span?.line ?? 1,
          col: r.span?.col ?? 1,
        });
      }
    }

    if (r.outcome.kind === 'GrantDefense' && !types[r.outcome.defenseType]) {
      errors.push({
        severity: 'error',
        message: `Regel "${r.id}" gewährt unbekannte Defense "${r.outcome.defenseType}".`,
        file: ruleFile,
        line: r.span?.line ?? 1,
        col: r.span?.col ?? 1,
      });
    } else if (
      (r.outcome.kind === 'SacrificeDefender' || r.outcome.kind === 'CollateralDefender') &&
      !types[r.outcome.selfKillType]
    ) {
      errors.push({
        severity: 'error',
        message: `Regel "${r.id}" referenziert unbekannten Kill-Typ "${r.outcome.selfKillType}".`,
        file: ruleFile,
        line: r.span?.line ?? 1,
        col: r.span?.col ?? 1,
      });
    } else if (r.outcome.kind === 'Action') {
      validateEmits(r.outcome.action.emits, types, `Drogen-Aktion in "${r.id}"`, ruleFile, errors);
    } else if (r.outcome.kind === 'Actions') {
      for (const act of r.outcome.actions) {
        validateEmits(act.emits, types, `Drogen-Aktion in "${r.id}"`, ruleFile, errors);
      }
    }
  }

  for (const role of Object.values(roles)) {
    for (const p of role.prompts) {
      validateEmits(
        p.emits,
        types,
        `Prompt "${p.id}" der Rolle "${role.id}"`,
        `${role.rulesetId}.werwolf`,
        errors,
      );
      if (p.hint.kind === 'aura_inspect' && !types[p.hint.lens]) {
        errors.push({
          severity: 'error',
          message: `Prompt "${p.id}" der Rolle "${role.id}" nutzt unbekannte Linse "${p.hint.lens}".`,
          file: `${role.rulesetId}.werwolf`,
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
    factions,
    roles,
    rules,
    wakeOrder: bestWakeOrder,
    rulesets,
    errors,
    ambiguities,
  };
}
