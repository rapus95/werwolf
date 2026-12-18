import type {
  AmbiguityDiagnostic,
  DispatchFnName,
  EmitSpec,
  PhaseTime,
  PromptDef,
  RuleDef,
  RuleLayer,
  RuleOutcomeSpec,
  TargetModeKind,
} from '../dsl/ir.ts';

export type GroundFact =
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'PlayerAdded';
      readonly playerId: string;
      readonly name: string;
      readonly seatIndex: number;
    }
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'PlayerRenamed';
      readonly playerId: string;
      readonly name: string;
    }
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'SeatsReordered';
      readonly order: readonly string[];
    }
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'RoleAssigned';
      readonly playerId: string;
      readonly roleId: string;
    }
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'RoleRemoved';
      readonly playerId: string;
      readonly roleId: string;
    }
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'PhaseReached';
      readonly at: PhaseTime;
    }
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'ActionLogged';
      readonly at: PhaseTime;
      readonly promptId: string;
      readonly actorId: string;
      readonly emits: readonly EmitSpec[];
      readonly effectType: string;
      readonly targetIds: readonly string[];
      readonly skipped?: boolean;
    }
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'Lynched';
      readonly at: PhaseTime;
      readonly targetId: string;
    }
  | {
      readonly id: string;
      readonly seq: number;
      readonly ts?: number;
      readonly kind: 'DMOverride';
      readonly at: PhaseTime;
      readonly action: 'kill' | 'revive' | 'add_tag' | 'remove_tag' | 'note';
      readonly targetId: string;
      readonly tag?: string;
      readonly reason: string;
    };

export type ProvenanceKind =
  | 'GroundFact'
  | 'InHouse'
  | 'HousePull'
  | 'EmptyHouseMiss'
  | 'Drugged'
  | 'DrugDispatch'
  | 'DefenseGranted'
  | 'BuffGranted'
  | 'RelationLinked'
  | 'KillClaim'
  | 'SaveClaim'
  | 'Resolution'
  | 'DeferredTrigger'
  | 'InspectResult'
  | 'Died'
  | 'Survived'
  | 'PendingPrompt'
  | 'TagDelta'
  | 'Announcement'
  | 'WinAlert';

export type ProvenanceNode = {
  readonly id: string;
  readonly kind: ProvenanceKind;
  readonly stratum?: number;
  readonly factId?: string;
  readonly at: PhaseTime;
  readonly playerId?: string;
  readonly houseId?: string;
  readonly summary: string;
  readonly ruleId?: string;
  readonly ruleLayer?: RuleLayer;
  readonly overriddenRuleIds?: readonly string[];
  readonly parents: readonly string[];
  readonly meta?: Readonly<Record<string, unknown>>;
};

export type PlayerRuntimeState = {
  readonly playerId: string;
  readonly name: string;
  readonly seatIndex: number;
  readonly alive: boolean;
  readonly diedAt?: PhaseTime;
  readonly deathCause?: string;
  readonly roles: readonly string[];
  readonly resolvedTraits: readonly string[];
  readonly tags: readonly string[];
  readonly inHouseId: string;
  readonly guestsInOwnHouse: readonly string[];
  readonly relations: Readonly<Record<string, readonly string[]>>;
  readonly loversWith: readonly string[];
  readonly designatedWorkerId?: string;
  readonly pimpId?: string;
  readonly druggedDay?: number;
  readonly buffs: readonly string[];
  readonly protectedBy?: string;
  readonly bittenPending?: boolean;
  readonly lastInspection?: {
    readonly byPlayerId: string;
    readonly lens: string;
    readonly signal: string;
    readonly label: string;
    readonly at: PhaseTime;
  };
};

export type ScheduledPrompt = {
  readonly promptId: string;
  readonly roleId: string;
  readonly prompt: PromptDef;
  readonly actorId: string;
  readonly actorIds: readonly string[];
  readonly subjectPlayerId?: string;
  readonly anchorHouseId?: string;
  readonly at: PhaseTime;
  readonly allowedTargetIds: readonly string[];
  readonly reactive: boolean;
  readonly dmHintText?: string;
  readonly speculativeVictims?: readonly string[];
  readonly completed: boolean;
  readonly isDeadBluff?: boolean;
  readonly isRevealOnly?: boolean;
  readonly isRoleAssign?: boolean;
  readonly assignSlotId?: string;
  readonly assignRoles?: readonly string[];
  readonly assignCount?: number;
  readonly loggedTargetIds?: readonly string[];
  readonly skipped?: boolean;
};

export type NightEdge = {
  readonly id: string;
  readonly at: PhaseTime;
  readonly fromPlayerId: string;
  readonly toTargetIds: readonly string[];
  readonly effectType: string;
  readonly targetMode: TargetModeKind;
  readonly category: 'visit' | 'attack' | 'defense' | 'inspect' | 'relation' | 'drug';
  readonly label: string;
  readonly isGroupScope?: boolean;
  readonly groupIcon?: string;
  readonly groupColor?: string;
  readonly subjectPlayerId?: string;
  readonly pullAnchorHouseId?: string;
  readonly blockedBy?: {
    readonly defenseType: string;
    readonly sourcePlayerId: string;
    readonly icon: string;
    readonly label: string;
  };
};

export type PhaseReport = {
  readonly at: PhaseTime;
  readonly deaths: readonly { readonly playerId: string; readonly cause: string; readonly nodeId: string }[];
  readonly saved: readonly { readonly playerId: string; readonly by: string; readonly nodeId: string }[];
  readonly emptyMisses: readonly { readonly houseId: string; readonly effectType: string; readonly nodeId: string }[];
  readonly announcements: readonly { readonly text: string; readonly nodeId: string }[];
  readonly winAlerts: readonly { readonly playerId: string; readonly roleId: string; readonly message: string }[];
};

export type EvaluationResult = {
  readonly currentPhase: PhaseTime;
  readonly players: readonly PlayerRuntimeState[];
  readonly houseOccupancy: Readonly<Record<string, readonly string[]>>;
  readonly activeSwaps: readonly { readonly a: string; readonly b: string; readonly byPlayerId: string }[];
  readonly voteQuota: number;
  readonly lynchesUsedToday: number;
  readonly morningAnnouncements: readonly string[];
  readonly edges: readonly NightEdge[];
  readonly provenance: Readonly<Record<string, ProvenanceNode>>;
  readonly provenanceOrder: readonly string[];
  readonly playerOutcomeNodes: Readonly<Record<string, readonly string[]>>;
  readonly pendingPrompts: readonly ScheduledPrompt[];
  readonly reactivePrompts: readonly ScheduledPrompt[];
  readonly phaseReports: readonly PhaseReport[];
  readonly latestReport?: PhaseReport;
  readonly cacheStats?: { readonly hits: number; readonly misses: number };
};

export type DispatchOutcome =
  | {
      readonly ok: true;
      readonly fn: DispatchFnName;
      readonly argTypes: readonly string[];
      readonly winner: RuleDef;
      readonly overridden: readonly RuleDef[];
      readonly outcome: RuleOutcomeSpec;
    }
  | {
      readonly ok: false;
      readonly fn: DispatchFnName;
      readonly argTypes: readonly string[];
      readonly error: 'no_matching_rule' | 'ambiguous';
      readonly message: string;
      readonly ambiguity?: AmbiguityDiagnostic;
    };
