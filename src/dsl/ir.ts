export type RuleLayer = string;

export type TargetModeKind = 'ByHouse' | 'ByOwner' | 'ByPlayer' | 'ByLocation' | 'ByActorLocation';

export type Stage = 'Night' | 'Dawn' | 'Day' | 'Vote' | 'Nightfall';

export type SeerMode = 'drugged_reveal' | 'aura' | 'reveal';

export type PartyRef =
  | { readonly kind: 'self' }
  | { readonly kind: 'faction'; readonly factionId: string };

export type PhaseTime = {
  readonly day: number;
  readonly stage: Stage;
};

export type SourceSpan = {
  readonly file: string;
  readonly line: number;
  readonly col: number;
};

export type DslDiagnostic = {
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly file: string;
  readonly line: number;
  readonly col: number;
};

export type AmbiguityDiagnostic = {
  readonly fn: DispatchFnName;
  readonly layer: RuleLayer;
  readonly ruleA: RuleDef;
  readonly ruleB: RuleDef;
  readonly witnessTuple: readonly string[];
  readonly message: string;
};

export type TypeNode = {
  readonly name: string;
  readonly kind: 'abstract' | 'struct';
  readonly parent: string | null;
  readonly fields: readonly string[];
  readonly span?: SourceSpan;
};

export type WhereExpr =
  | { readonly kind: 'atom'; readonly name: 'self' | 'last_target' }
  | {
      readonly kind: 'call';
      readonly fn: 'has' | 'has_tag' | 'pending' | 'rel';
      readonly arg: string;
    }
  | { readonly kind: 'not'; readonly inner: WhereExpr }
  | { readonly kind: 'and' | 'or'; readonly left: WhereExpr; readonly right: WhereExpr };

export type PromptScope =
  | { readonly kind: 'self' }
  | { readonly kind: 'group'; readonly trait: string };

export type PromptCadence =
  | { readonly kind: 'every'; readonly interval: number; readonly from: number }
  | { readonly kind: 'once'; readonly from: number };

export type PromptHint =
  | { readonly kind: 'none' }
  | { readonly kind: 'speculative_wolf_victims' }
  | { readonly kind: 'aura_inspect'; readonly lens: string };

export type PromptGuard =
  | { readonly kind: 'always' }
  | { readonly kind: 'no_living_rel'; readonly rel: string }
  | { readonly kind: 'has_living_rel'; readonly rel: string };

export type EmitSpec =
  | { readonly kind: 'effect'; readonly effectType: string }
  | {
      readonly kind: 'move';
      readonly subject: 'self' | 'target' | { readonly rel: string };
      readonly toLocation?: boolean;
    }
  | {
      readonly kind: 'pull';
      readonly anchor: 'self' | { readonly rel: string };
      readonly scope?: 'house' | 'player';
    }
  | { readonly kind: 'link'; readonly rel: string; readonly mode: 'symmetric' | 'directed' }
  | { readonly kind: 'drug' };

export type PromptSelect = {
  readonly min: number;
  readonly max: number;
  readonly pool: 'alive' | 'dead' | 'any';
  readonly where?: WhereExpr;
};

export type PromptDef = {
  readonly id: string;
  readonly originFactionId?: string;
  readonly label: string;
  readonly scope: PromptScope;
  readonly at: { readonly phase: 'night' | 'day' | 'reactive'; readonly order: number };
  readonly guard: PromptGuard;
  readonly select: PromptSelect;
  readonly cadence: PromptCadence;
  readonly emits: readonly EmitSpec[];
  readonly hint: PromptHint;
};

export type TriggerRuleDef =
  | {
      readonly id: string;
      readonly kind: 'defer_effect';
      readonly effectType: string;
      readonly stage: Stage;
    }
  | {
      readonly id: string;
      readonly kind: 'on_rel_died';
      readonly rel: string;
      readonly killKind: string;
    }
  | {
      readonly id: string;
      readonly kind: 'on_self_died';
      readonly promptId: string;
    };

export type DispatchFnName = 'resolve' | 'inspect' | 'on_drug';

export type InlineDrugActionDef = {
  readonly label: string;
  readonly guard: PromptGuard;
  readonly select: PromptSelect;
  readonly emits: readonly EmitSpec[];
  readonly hint: PromptHint;
};

export type RuleOutcomeSpec =
  | { readonly kind: 'Block'; readonly reason: string }
  | { readonly kind: 'ConsumeAndBlock'; readonly reason: string }
  | { readonly kind: 'RevealAndBlock'; readonly reason: string }
  | { readonly kind: 'Pierce'; readonly reason: string }
  | { readonly kind: 'SacrificeDefender'; readonly selfKillType: string; readonly reason: string }
  | { readonly kind: 'CollateralDefender'; readonly selfKillType: string; readonly reason: string }
  | {
      readonly kind: 'AuraSignal';
      readonly signal: string;
      readonly label: string;
      readonly reason: string;
    }
  | { readonly kind: 'RevealRole'; readonly reason: string }
  | { readonly kind: 'Action'; readonly action: InlineDrugActionDef; readonly reason: string }
  | {
      readonly kind: 'Actions';
      readonly actions: readonly InlineDrugActionDef[];
      readonly reason: string;
    }
  | { readonly kind: 'GrantDefense'; readonly defenseType: string; readonly reason: string }
  | { readonly kind: 'GrantBuff'; readonly buffKind: string; readonly reason: string }
  | {
      readonly kind: 'GrantPhaseMod';
      readonly modKind: string;
      readonly value: number;
      readonly reason: string;
    }
  | { readonly kind: 'Announce'; readonly text: string; readonly reason: string };

export type RuleDef = {
  readonly id: string;
  readonly fn: DispatchFnName;
  readonly argTypes: readonly string[];
  readonly layer: RuleLayer;
  readonly layerRank?: number;
  readonly outcome: RuleOutcomeSpec;
  readonly span?: SourceSpan;
};

export type FactionDef = {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly color: string;
  readonly winsWith: PartyRef;
  readonly aura?: string;
  readonly traits: readonly string[];
  readonly prompts: readonly PromptDef[];
  readonly triggers: readonly TriggerRuleDef[];
  readonly rulesetId: string;
};

export type WinConditionDef = {
  readonly triggerCause: string;
  readonly day?: number;
  readonly buff?: string;
};

export type RoleDef = {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly color: string;
  readonly joins: readonly string[];
  readonly winsWith: PartyRef;
  readonly explicitWinsWith?: PartyRef;
  readonly aura?: string;
  readonly hasExplicitIcon?: boolean;
  readonly hasExplicitColor?: boolean;
  readonly traits: readonly string[];
  readonly intrinsicDefense?: string;
  readonly winCondition?: WinConditionDef;
  readonly replacements: readonly { readonly from: string; readonly to: string }[];
  readonly prompts: readonly PromptDef[];
  readonly triggers: readonly TriggerRuleDef[];
  readonly winOn?: string;
  readonly rulesetId: string;
};

export type WakeOrderDef = {
  readonly active: readonly string[];
  readonly revealOnly: readonly string[];
};

export type RulesetIR = {
  readonly id: string;
  readonly extends?: string;
  readonly sourceFile: string;
  readonly types: readonly TypeNode[];
  readonly targetModes: readonly { readonly effectType: string; readonly mode: TargetModeKind }[];
  readonly factions: readonly FactionDef[];
  readonly roles: readonly RoleDef[];
  readonly rules: readonly RuleDef[];
  readonly wakeOrder?: WakeOrderDef;
};

export type CompiledProgram = {
  readonly types: Readonly<Record<string, TypeNode>>;
  readonly targetModes: Readonly<Record<string, TargetModeKind>>;
  readonly factions: Readonly<Record<string, FactionDef>>;
  readonly roles: Readonly<Record<string, RoleDef>>;
  readonly rules: readonly RuleDef[];
  readonly wakeOrder: WakeOrderDef;
  readonly rulesets: readonly RulesetIR[];
  readonly errors: readonly DslDiagnostic[];
  readonly ambiguities: readonly AmbiguityDiagnostic[];
};
