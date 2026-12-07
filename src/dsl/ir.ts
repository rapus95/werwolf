export type RuleLayer = 'core' | 'pack' | 'houserule';

export type TargetModeKind = 'ByHouse' | 'ByOwner' | 'ByPlayer' | 'ByLocation';

export type Stage = 'Night' | 'Junkie' | 'Dawn' | 'Day' | 'Vote' | 'PostVote';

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
  readonly witnessTuple: readonly [string, string];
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
  | { readonly kind: 'atom'; readonly name: 'self' | 'last_target' | 'designated_worker' }
  | { readonly kind: 'call'; readonly fn: 'has' | 'has_tag' | 'pending'; readonly arg: string }
  | { readonly kind: 'not'; readonly inner: WhereExpr }
  | { readonly kind: 'and' | 'or'; readonly left: WhereExpr; readonly right: WhereExpr };

export type PromptScope =
  | { readonly kind: 'self' }
  | { readonly kind: 'group'; readonly trait: string };

export type PromptCadence =
  | { readonly kind: 'every'; readonly interval: number; readonly from: number }
  | { readonly kind: 'once'; readonly from: number }
  | { readonly kind: 'on_drugs' };

export type PromptHint =
  | { readonly kind: 'none' }
  | { readonly kind: 'speculative_wolf_victims' }
  | { readonly kind: 'aura_inspect'; readonly lens: string };

export type PromptGuard = 'always' | 'no_living_designated' | 'has_living_designated';

export type SpatialHint =
  | 'none'
  | 'move_self'
  | 'move_designated'
  | 'pull_to_self'
  | 'pull_to_designated';

export type PromptDef = {
  readonly id: string;
  readonly label: string;
  readonly scope: PromptScope;
  readonly at: { readonly phase: 'night' | 'junkie' | 'day' | 'reactive'; readonly order: number };
  readonly guard: PromptGuard;
  readonly spatial: SpatialHint;
  readonly select: {
    readonly min: number;
    readonly max: number;
    readonly pool: 'alive' | 'dead' | 'any';
    readonly where?: WhereExpr;
  };
  readonly cadence: PromptCadence;
  readonly emit: string;
  readonly hint: PromptHint;
};

export type TriggerRuleDef = {
  readonly id: string;
  readonly on:
    | { readonly kind: 'effect'; readonly effectType: string }
    | { readonly kind: 'self' };
  readonly when:
    | {
        readonly kind: 'phase_reached';
        readonly stage: Stage;
        readonly guard: 'alive_target' | 'alive_actor' | 'always';
      }
    | {
        readonly kind: 'died';
        readonly who: 'partner' | 'self';
        readonly guard: 'alive_self' | 'always';
      };
  readonly emit:
    | { readonly kind: 'kill'; readonly killKind: string }
    | { readonly kind: 'prompt'; readonly promptId: string };
};

export type DispatchFnName = 'resolve' | 'reroute' | 'inspect' | 'on_drugs';

export type RuleOutcomeSpec =
  | { readonly kind: 'Blocked'; readonly reason: string }
  | { readonly kind: 'RevealAndBlock'; readonly reason: string }
  | { readonly kind: 'Pierced'; readonly reason: string }
  | { readonly kind: 'SacrificeDefender'; readonly reason: string }
  | { readonly kind: 'CollateralDefender'; readonly reason: string }
  | { readonly kind: 'Redirected'; readonly reason: string }
  | { readonly kind: 'Bypassed'; readonly reason: string }
  | { readonly kind: 'BlockedRoute'; readonly reason: string }
  | {
      readonly kind: 'AuraSignal';
      readonly signal: 'evil' | 'good' | 'neutral' | 'vampire' | 'unknown';
      readonly label: string;
      readonly reason: string;
    }
  | {
      readonly kind: 'GrantPrompt';
      readonly promptId: string;
      readonly reason: string;
    }
  | {
      readonly kind: 'GrantPrompts';
      readonly promptIds: readonly string[];
      readonly reason: string;
    }
  | {
      readonly kind: 'GrantBuff';
      readonly buffKind: string;
      readonly reason: string;
    }
  | {
      readonly kind: 'GrantPhaseMod';
      readonly modKind: string;
      readonly value: number;
      readonly reason: string;
    }
  | {
      readonly kind: 'Announce';
      readonly text: string;
      readonly reason: string;
    };

export type RuleDef = {
  readonly id: string;
  readonly fn: DispatchFnName;
  readonly argTypes: readonly [string, string];
  readonly layer: RuleLayer;
  readonly outcome: RuleOutcomeSpec;
  readonly span?: SourceSpan;
};

export type BundleDef = {
  readonly name: string;
  readonly traits: readonly string[];
  readonly prompts: readonly PromptDef[];
  readonly triggers: readonly TriggerRuleDef[];
  readonly packId: string;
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
  readonly uses: readonly string[];
  readonly traits: readonly string[];
  readonly intrinsicDefense?: string;
  readonly winCondition?: WinConditionDef;
  readonly replacements: readonly { readonly from: string; readonly to: string }[];
  readonly prompts: readonly PromptDef[];
  readonly triggers: readonly TriggerRuleDef[];
  readonly winOn?: string;
  readonly packId: string;
};

export type WakeOrderDef = {
  readonly active: readonly string[];
  readonly revealOnly: readonly string[];
};

export type PackIR = {
  readonly id: string;
  readonly layer: RuleLayer;
  readonly sourceFile: string;
  readonly types: readonly TypeNode[];
  readonly targetModes: readonly { readonly effectType: string; readonly mode: TargetModeKind }[];
  readonly bundles: readonly BundleDef[];
  readonly roles: readonly RoleDef[];
  readonly rules: readonly RuleDef[];
  readonly wakeOrder?: WakeOrderDef;
};

export type CompiledProgram = {
  readonly types: Readonly<Record<string, TypeNode>>;
  readonly targetModes: Readonly<Record<string, TargetModeKind>>;
  readonly bundles: Readonly<Record<string, BundleDef>>;
  readonly roles: Readonly<Record<string, RoleDef>>;
  readonly rules: readonly RuleDef[];
  readonly wakeOrder: WakeOrderDef;
  readonly packs: readonly PackIR[];
  readonly errors: readonly DslDiagnostic[];
  readonly ambiguities: readonly AmbiguityDiagnostic[];
};
