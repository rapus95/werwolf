import type {
  DispatchFnName,
  DslDiagnostic,
  EmitSpec,
  FactionDef,
  InlineDrugActionDef,
  PartyRef,
  PromptCadence,
  PromptDef,
  PromptGuard,
  PromptHint,
  PromptScope,
  PromptSelect,
  RoleDef,
  RuleDef,
  RuleOutcomeSpec,
  RulesetIR,
  Stage,
  TargetModeKind,
  TriggerRuleDef,
  TypeNode,
  WhereExpr,
  WinConditionDef,
} from './ir.ts';
import { tokenizeWerwolf, type Token } from './lexer.ts';

type ParserCursor = {
  readonly tokens: readonly Token[];
  readonly file: string;
  readonly errors: DslDiagnostic[];
  pos: number;
};

function peek(c: ParserCursor, offset = 0): Token {
  return c.tokens[Math.min(c.pos + offset, c.tokens.length - 1)]!;
}

function advance(c: ParserCursor): Token {
  const t = peek(c);
  if (c.pos < c.tokens.length - 1) c.pos += 1;
  return t;
}

function isSym(t: Token, val: string): boolean {
  return t.kind === 'symbol' && t.value === val;
}

function isIdent(t: Token, val?: string): boolean {
  return t.kind === 'ident' && (val === undefined || t.value === val);
}

function addError(c: ParserCursor, t: Token, message: string): void {
  c.errors.push({
    severity: 'error',
    message,
    file: c.file,
    line: t.line,
    col: t.col,
  });
}

function expectSym(c: ParserCursor, val: string): Token | null {
  const t = peek(c);
  if (isSym(t, val)) return advance(c);
  addError(c, t, `Erwartet "${val}", gefunden "${t.value || 'EOF'}".`);
  return null;
}

function expectIdent(c: ParserCursor, val?: string): Token | null {
  const t = peek(c);
  if (isIdent(t, val)) return advance(c);
  addError(c, t, `Erwartet Bezeichner${val ? ` "${val}"` : ''}, gefunden "${t.value || 'EOF'}".`);
  return null;
}

function expectNumber(c: ParserCursor): number | null {
  const t = peek(c);
  if (t.kind === 'number') {
    advance(c);
    return Number(t.value);
  }
  addError(c, t, `Erwartet Zahl, gefunden "${t.value || 'EOF'}".`);
  return null;
}

function expectString(c: ParserCursor): string | null {
  const t = peek(c);
  if (t.kind === 'string') {
    advance(c);
    return t.value;
  }
  addError(c, t, `Erwartet String "...", gefunden "${t.value || 'EOF'}".`);
  return null;
}

function parseDottedName(c: ParserCursor): string | null {
  const head = expectIdent(c);
  if (!head) return null;
  let name = head.value;
  while (isSym(peek(c), '.')) {
    advance(c);
    const part = expectIdent(c);
    if (!part) return null;
    name += `.${part.value}`;
  }
  return name;
}

function parseIdentOrDottedList(c: ParserCursor): string[] {
  const items: string[] = [];
  if (!expectSym(c, '[')) return items;
  while (peek(c).kind !== 'eof' && !isSym(peek(c), ']')) {
    const tr = parseDottedName(c);
    if (!tr) {
      while (
        peek(c).kind !== 'eof' &&
        !isSym(peek(c), ',') &&
        !isSym(peek(c), ']') &&
        !isSym(peek(c), '}')
      ) {
        advance(c);
      }
    } else {
      items.push(tr);
    }
    if (isSym(peek(c), ',')) {
      advance(c);
    } else {
      break;
    }
  }
  expectSym(c, ']');
  return items;
}

function parseWhereOr(c: ParserCursor): WhereExpr | undefined {
  let left = parseWhereAnd(c);
  if (!left) return undefined;
  while (isSym(peek(c), '||')) {
    advance(c);
    const right = parseWhereAnd(c);
    if (!right) return undefined;
    left = { kind: 'or', left, right };
  }
  return left;
}

function parseWhereAnd(c: ParserCursor): WhereExpr | undefined {
  let left = parseWhereUnary(c);
  if (!left) return undefined;
  while (isSym(peek(c), '&&')) {
    advance(c);
    const right = parseWhereUnary(c);
    if (!right) return undefined;
    left = { kind: 'and', left, right };
  }
  return left;
}

function parseWhereUnary(c: ParserCursor): WhereExpr | undefined {
  if (isSym(peek(c), '!')) {
    advance(c);
    const inner = parseWhereUnary(c);
    if (!inner) return undefined;
    return { kind: 'not', inner };
  }
  return parseWherePrimary(c);
}

function parseWherePrimary(c: ParserCursor): WhereExpr | undefined {
  const t = peek(c);
  if (isSym(t, '(')) {
    advance(c);
    const inner = parseWhereOr(c);
    expectSym(c, ')');
    return inner;
  }
  if (isIdent(t, 'self') || isIdent(t, 'last_target')) {
    advance(c);
    return { kind: 'atom', name: t.value as 'self' | 'last_target' };
  }
  if (isIdent(t, 'has') || isIdent(t, 'has_tag') || isIdent(t, 'pending') || isIdent(t, 'rel')) {
    advance(c);
    if (!expectSym(c, '(')) return undefined;
    const arg = parseDottedName(c);
    expectSym(c, ')');
    if (!arg) return undefined;
    return { kind: 'call', fn: t.value as 'has' | 'has_tag' | 'pending' | 'rel', arg };
  }
  addError(c, t, `Ungültiger Filterausdruck bei "${t.value || 'EOF'}".`);
  advance(c);
  return undefined;
}

function parseGuardExpr(c: ParserCursor): PromptGuard {
  const gTok = expectIdent(c);
  if (!gTok) return { kind: 'always' };
  if (gTok.value === 'always') return { kind: 'always' };
  if (gTok.value === 'no_living' || gTok.value === 'has_living') {
    expectSym(c, '(');
    const relTok = expectIdent(c);
    expectSym(c, ')');
    if (relTok) {
      return gTok.value === 'no_living'
        ? { kind: 'no_living_rel', rel: relTok.value }
        : { kind: 'has_living_rel', rel: relTok.value };
    }
    return { kind: 'always' };
  }
  addError(c, gTok, `Unbekannter guard "${gTok.value}".`);
  return { kind: 'always' };
}

function parseEmitItem(c: ParserCursor): EmitSpec | null {
  const tok = expectIdent(c);
  if (!tok) return null;

  if (tok.value === 'Move') {
    expectSym(c, '(');
    const argTok = expectIdent(c);
    let toLocation = false;
    if (isSym(peek(c), ',')) {
      advance(c);
      const modeTok = expectIdent(c);
      if (modeTok?.value === 'location') {
        toLocation = true;
      } else if (modeTok && modeTok.value !== 'house') {
        addError(c, modeTok, `Move-Ziel muss house|location sein, nicht "${modeTok.value}".`);
      }
    }
    expectSym(c, ')');
    if (!argTok) return null;
    return {
      kind: 'move',
      subject:
        argTok.value === 'self'
          ? 'self'
          : argTok.value === 'target'
            ? 'target'
            : { rel: argTok.value },
      ...(toLocation ? { toLocation: true } : {}),
    };
  }

  if (tok.value === 'Pull') {
    expectSym(c, '(');
    const argTok = expectIdent(c);
    let scope: 'house' | 'player' = 'house';
    if (isSym(peek(c), ',')) {
      advance(c);
      const scopeTok = expectIdent(c);
      if (scopeTok?.value === 'player') {
        scope = 'player';
      } else if (scopeTok && scopeTok.value !== 'house') {
        addError(c, scopeTok, `Pull-Umfang muss house|player sein, nicht "${scopeTok.value}".`);
      }
    }
    expectSym(c, ')');
    if (!argTok) return null;
    return {
      kind: 'pull',
      anchor: argTok.value === 'self' ? 'self' : { rel: argTok.value },
      ...(scope === 'player' ? { scope: 'player' } : {}),
    };
  }

  if (tok.value === 'Link') {
    expectSym(c, '(');
    const relTok = expectIdent(c);
    let mode: 'symmetric' | 'directed' = 'directed';
    if (isSym(peek(c), ',')) {
      advance(c);
      const mTok = expectIdent(c);
      if (mTok?.value === 'symmetric' || mTok?.value === 'directed') {
        mode = mTok.value;
      } else if (mTok) {
        addError(c, mTok, `Link-Modus muss symmetric|directed sein, nicht "${mTok.value}".`);
      }
    }
    expectSym(c, ')');
    if (!relTok) return null;
    return { kind: 'link', rel: relTok.value, mode };
  }

  if (tok.value === 'Drug') {
    expectSym(c, '(');
    expectSym(c, ')');
    return { kind: 'drug' };
  }

  return { kind: 'effect', effectType: tok.value };
}

function parseEmitList(c: ParserCursor): EmitSpec[] {
  const emits: EmitSpec[] = [];
  if (isSym(peek(c), '[')) {
    advance(c);
    while (peek(c).kind !== 'eof' && !isSym(peek(c), ']')) {
      const em = parseEmitItem(c);
      if (em) emits.push(em);
      if (isSym(peek(c), ',')) advance(c);
      else break;
    }
    expectSym(c, ']');
    return emits;
  }
  const single = parseEmitItem(c);
  if (single) emits.push(single);
  return emits;
}

function parseSelectSpec(c: ParserCursor): PromptSelect {
  const min = expectNumber(c);
  let max = min ?? 1;
  if (isSym(peek(c), '..')) {
    advance(c);
    const m = expectNumber(c);
    if (m !== null) max = m;
  }
  expectIdent(c, 'from');
  const poolTok = expectIdent(c);
  const pool =
    poolTok?.value === 'dead' || poolTok?.value === 'any' ? poolTok.value : 'alive';
  let where: WhereExpr | undefined;
  if (isIdent(peek(c), 'where')) {
    advance(c);
    where = parseWhereOr(c);
  }
  return { min: min ?? 1, max, pool, where };
}

function parseHintSpec(c: ParserCursor): PromptHint {
  const hTok = expectIdent(c);
  if (hTok?.value === 'speculative_wolf_victims') {
    return { kind: 'speculative_wolf_victims' };
  }
  if (hTok?.value === 'none') {
    return { kind: 'none' };
  }
  if (hTok?.value === 'aura_inspect') {
    expectSym(c, '(');
    const lensTok = expectIdent(c);
    expectSym(c, ')');
    if (lensTok) return { kind: 'aura_inspect', lens: lensTok.value };
    return { kind: 'none' };
  }
  if (hTok) addError(c, hTok, `Unbekannter hint "${hTok.value}".`);
  return { kind: 'none' };
}

type ParsedActionBody = {
  readonly label: string;
  readonly scope: PromptScope;
  readonly at: PromptDef['at'];
  readonly guard: PromptGuard;
  readonly select: PromptSelect;
  readonly cadence: PromptCadence;
  readonly emits: readonly EmitSpec[];
  readonly hint: PromptHint;
};

function parseActionBody(
  c: ParserCursor,
  defaultLabel: string,
  allowPromptOnlyFields: boolean,
  defaultGroupTrait?: string,
  defaultScopeKind: 'self' | 'group' = 'self',
): ParsedActionBody | null {
  if (!expectSym(c, '{')) return null;

  let label = defaultLabel;
  let scope: PromptScope =
    defaultScopeKind === 'group' && defaultGroupTrait
      ? { kind: 'group', trait: defaultGroupTrait }
      : { kind: 'self' };
  let at: PromptDef['at'] = { phase: 'night', order: allowPromptOnlyFields ? 50 : 90 };
  let guard: PromptGuard = { kind: 'always' };
  let select: PromptSelect = { min: 1, max: 1, pool: 'alive' };
  let cadence: PromptCadence = { kind: 'every', interval: 1, from: 1 };
  let emits: EmitSpec[] = [];
  let hint: PromptHint = { kind: 'none' };

  while (peek(c).kind !== 'eof' && !isSym(peek(c), '}')) {
    const keyTok = expectIdent(c);
    if (!keyTok) {
      advance(c);
      continue;
    }
    if (!expectSym(c, ':')) continue;

    switch (keyTok.value) {
      case 'label': {
        const val = expectString(c);
        if (val !== null) label = val;
        break;
      }
      case 'guard': {
        guard = parseGuardExpr(c);
        break;
      }
      case 'select': {
        select = parseSelectSpec(c);
        break;
      }
      case 'emit': {
        emits = parseEmitList(c);
        break;
      }
      case 'hint': {
        hint = parseHintSpec(c);
        break;
      }
      case 'scope': {
        const sTok = expectIdent(c);
        if (sTok?.value === 'self') {
          scope = { kind: 'self' };
        } else if (sTok?.value === 'group') {
          if (isSym(peek(c), '(')) {
            advance(c);
            const trait = parseDottedName(c);
            expectSym(c, ')');
            if (trait) scope = { kind: 'group', trait };
          } else if (defaultGroupTrait) {
            scope = { kind: 'group', trait: defaultGroupTrait };
          } else {
            addError(c, sTok, `scope: group ohne Argument ist nur innerhalb einer faction erlaubt.`);
          }
        } else if (sTok) {
          addError(c, sTok, `Unbekannter scope "${sTok.value}".`);
        }
        break;
      }
      case 'at': {
        const pTok = expectIdent(c);
        expectSym(c, '(');
        const ord = expectNumber(c);
        expectSym(c, ')');
        if (pTok && ord !== null) {
          if (
            pTok.value === 'night' ||
            pTok.value === 'day' ||
            pTok.value === 'reactive'
          ) {
            at = { phase: pTok.value, order: ord };
          } else {
            addError(c, pTok, `Unbekannte Phase "${pTok.value}" (night|day|reactive).`);
          }
        }
        break;
      }
      case 'cadence': {
        const kindTok = expectIdent(c);
        if (kindTok?.value === 'once') {
          let from = 1;
          if (isSym(peek(c), '(')) {
            advance(c);
            expectIdent(c, 'from');
            expectSym(c, ':');
            from = expectNumber(c) ?? 1;
            expectSym(c, ')');
          }
          cadence = { kind: 'once', from };
        } else if (kindTok?.value === 'every') {
          expectSym(c, '(');
          const interval = expectNumber(c) ?? 1;
          let from = 1;
          if (isSym(peek(c), ',')) {
            advance(c);
            expectIdent(c, 'from');
            expectSym(c, ':');
            from = expectNumber(c) ?? 1;
          }
          expectSym(c, ')');
          cadence = { kind: 'every', interval, from };
        } else if (kindTok) {
          addError(c, kindTok, `Unbekannte cadence "${kindTok.value}".`);
        }
        break;
      }
      default:
        addError(c, keyTok, `Unbekanntes Aktions-Feld "${keyTok.value}".`);
        break;
    }
  }

  expectSym(c, '}');
  return { label, scope, at, guard, select, cadence, emits, hint };
}

function parsePromptBlock(
  c: ParserCursor,
  ownerName: string,
  index: number,
  defaultGroupTrait?: string,
  originFactionId?: string,
): PromptDef | null {
  let promptId: string;
  if (isSym(peek(c), '{')) {
    promptId = `${ownerName}#${index}`;
  } else {
    const idTok = expectIdent(c);
    if (!idTok) return null;
    promptId = idTok.value;
  }
  const body = parseActionBody(
    c,
    promptId,
    true,
    defaultGroupTrait,
    originFactionId ? 'group' : 'self',
  );
  if (!body) return null;
  return {
    id: promptId,
    ...(originFactionId ? { originFactionId } : {}),
    ...body,
  };
}

function parseTriggerRule(c: ParserCursor, ownerName: string, index: number): TriggerRuleDef | null {
  const headTok = expectIdent(c);
  if (!headTok) return null;
  const id = `${ownerName}_trigger_${index}`;

  if (headTok.value === 'rel') {
    expectSym(c, '(');
    const relTok = expectIdent(c);
    expectSym(c, ')');
    expectIdent(c, 'died');
    expectSym(c, '=>');
    expectIdent(c, 'kill');
    expectSym(c, '(');
    const killTok = expectIdent(c);
    expectSym(c, ')');
    if (!relTok || !killTok) return null;
    return { id, kind: 'on_rel_died', rel: relTok.value, killKind: killTok.value };
  }

  if (headTok.value === 'self') {
    expectIdent(c, 'died');
    expectSym(c, '=>');
    expectIdent(c, 'prompt');
    expectSym(c, '(');
    const promptTok = expectIdent(c);
    expectSym(c, ')');
    if (!promptTok) return null;
    return { id, kind: 'on_self_died', promptId: promptTok.value };
  }

  expectSym(c, '=>');
  expectIdent(c, 'defer');
  expectSym(c, '(');
  const stageTok = expectIdent(c);
  expectSym(c, ')');
  if (!stageTok) return null;
  return {
    id,
    kind: 'defer_effect',
    effectType: headTok.value,
    stage: stageTok.value as Stage,
  };
}

function parseInlineAction(c: ParserCursor): InlineDrugActionDef | null {
  const body = parseActionBody(c, 'Drogen-Aktion', false);
  if (!body) return null;
  return {
    label: body.label,
    guard: body.guard,
    select: body.select,
    emits: body.emits,
    hint: body.hint,
  };
}

function parseRuleOutcome(c: ParserCursor): RuleOutcomeSpec | null {
  const kindTok = expectIdent(c);
  if (!kindTok) return null;

  if (kindTok.value === 'Action') {
    const action = parseInlineAction(c);
    if (!action) return null;
    let reason = action.label;
    if (isSym(peek(c), ',')) {
      advance(c);
      reason = expectString(c) ?? reason;
    }
    return { kind: 'Action', action, reason };
  }

  if (kindTok.value === 'Actions') {
    expectSym(c, '[');
    const actions: InlineDrugActionDef[] = [];
    while (peek(c).kind !== 'eof' && !isSym(peek(c), ']')) {
      expectIdent(c, 'Action');
      const act = parseInlineAction(c);
      if (act) actions.push(act);
      if (isSym(peek(c), ',')) advance(c);
      else break;
    }
    expectSym(c, ']');
    let reason = actions.map((a) => a.label).join(' + ');
    if (isSym(peek(c), ',')) {
      advance(c);
      reason = expectString(c) ?? reason;
    }
    return { kind: 'Actions', actions, reason };
  }

  expectSym(c, '(');

  if (kindTok.value === 'AuraSignal') {
    const sigTok = expectIdent(c);
    expectSym(c, ',');
    const label = expectString(c) ?? '';
    expectSym(c, ',');
    const reason = expectString(c) ?? '';
    expectSym(c, ')');
    const signal = sigTok?.value ?? 'unknown';
    return { kind: 'AuraSignal', signal, label, reason };
  }

  if (kindTok.value === 'RevealRole') {
    const reason = expectString(c) ?? '';
    expectSym(c, ')');
    return { kind: 'RevealRole', reason };
  }

  if (kindTok.value === 'SacrificeDefender' || kindTok.value === 'CollateralDefender') {
    const killTok = expectIdent(c);
    expectSym(c, ',');
    const reason = expectString(c) ?? '';
    expectSym(c, ')');
    return {
      kind: kindTok.value,
      selfKillType: killTok?.value ?? 'Kill',
      reason,
    };
  }

  if (kindTok.value === 'GrantDefense') {
    const defType = expectIdent(c)?.value ?? '';
    expectSym(c, ',');
    const reason = expectString(c) ?? '';
    expectSym(c, ')');
    return { kind: 'GrantDefense', defenseType: defType, reason };
  }

  if (kindTok.value === 'GrantBuff') {
    const buffKind = expectIdent(c)?.value ?? '';
    expectSym(c, ',');
    const reason = expectString(c) ?? '';
    expectSym(c, ')');
    return { kind: 'GrantBuff', buffKind, reason };
  }

  if (kindTok.value === 'GrantPhaseMod') {
    const modKind = expectIdent(c)?.value ?? '';
    expectSym(c, ',');
    const value = expectNumber(c) ?? 1;
    expectSym(c, ',');
    const reason = expectString(c) ?? '';
    expectSym(c, ')');
    return { kind: 'GrantPhaseMod', modKind, value, reason };
  }

  if (kindTok.value === 'Announce') {
    const text = expectString(c) ?? '';
    expectSym(c, ',');
    const reason = expectString(c) ?? '';
    expectSym(c, ')');
    return { kind: 'Announce', text, reason };
  }

  const reason = expectString(c) ?? '';
  expectSym(c, ')');

  switch (kindTok.value) {
    case 'Block':
      return { kind: 'Block', reason };
    case 'ConsumeAndBlock':
      return { kind: 'ConsumeAndBlock', reason };
    case 'RevealAndBlock':
      return { kind: 'RevealAndBlock', reason };
    case 'Pierce':
      return { kind: 'Pierce', reason };
    default:
      addError(c, kindTok, `Unbekannter Regel-Outcome "${kindTok.value}".`);
      return null;
  }
}

function parsePartyRef(c: ParserCursor): PartyRef | undefined {
  const refTok = expectIdent(c);
  if (!refTok) return undefined;
  if (refTok.value === 'self') return { kind: 'self' };
  return { kind: 'faction', factionId: refTok.value };
}

export function parseWerwolf(
  source: string,
  file = '<input>',
): { readonly ruleset: RulesetIR | null; readonly errors: readonly DslDiagnostic[] } {
  const lexed = tokenizeWerwolf(source, file);
  const errors: DslDiagnostic[] = [...lexed.errors];
  const c: ParserCursor = {
    tokens: lexed.tokens,
    file,
    errors,
    pos: 0,
  };

  let rulesetId = file.replace(/\.(werwolf|kreis)$/, '');
  let extendsRuleset: string | undefined;

  if (isIdent(peek(c), 'ruleset')) {
    advance(c);
    const idTok = expectIdent(c);
    if (idTok) rulesetId = idTok.value;
    if (isIdent(peek(c), 'extends')) {
      advance(c);
      const parentTok = expectIdent(c);
      if (parentTok) extendsRuleset = parentTok.value;
    }
  }

  const types: TypeNode[] = [];
  const targetModes: { readonly effectType: string; readonly mode: TargetModeKind }[] = [];
  const factions: FactionDef[] = [];
  const roles: RoleDef[] = [];
  const rules: RuleDef[] = [];
  let wakeOrder: RulesetIR['wakeOrder'];
  let ruleCounter = 0;

  while (peek(c).kind !== 'eof') {
    const head = peek(c);
    if (head.kind === 'eof') break;

    if (isIdent(head, 'abstract') || isIdent(head, 'struct')) {
      const kind = head.value as 'abstract' | 'struct';
      advance(c);
      const nameTok = expectIdent(c);
      const fields: string[] = [];
      if (isSym(peek(c), '(')) {
        advance(c);
        while (peek(c).kind !== 'eof' && !isSym(peek(c), ')')) {
          const fTok = expectIdent(c);
          if (fTok) fields.push(fTok.value);
          if (isSym(peek(c), ',')) advance(c);
          else break;
        }
        expectSym(c, ')');
      }
      let parent: string | null = null;
      if (isSym(peek(c), '<:')) {
        advance(c);
        const pTok = expectIdent(c);
        if (pTok) parent = pTok.value;
      }
      if (nameTok) {
        types.push({
          name: nameTok.value,
          kind,
          parent,
          fields,
          span: { file, line: nameTok.line, col: nameTok.col },
        });
      }
      continue;
    }

    if (isIdent(head, 'bind')) {
      advance(c);
      expectIdent(c, 'TargetMode');
      expectSym(c, '(');
      const effTok = expectIdent(c);
      expectSym(c, ')');
      expectSym(c, '=');
      const modeTok = expectIdent(c);
      if (effTok && modeTok) {
        if (
          modeTok.value === 'ByHouse' ||
          modeTok.value === 'ByOwner' ||
          modeTok.value === 'ByPlayer' ||
          modeTok.value === 'ByLocation' ||
          modeTok.value === 'ByActorLocation'
        ) {
          targetModes.push({ effectType: effTok.value, mode: modeTok.value });
        } else {
          addError(c, modeTok, `Ungültiger TargetMode "${modeTok.value}".`);
        }
      }
      continue;
    }

    if (isIdent(head, 'rule')) {
      advance(c);
      const fnTok = expectIdent(c);
      expectSym(c, '(');
      const args: string[] = [];
      const firstArg = expectIdent(c);
      if (firstArg) args.push(firstArg.value);
      while (isSym(peek(c), ',')) {
        advance(c);
        const nextArg = expectIdent(c);
        if (nextArg) args.push(nextArg.value);
      }
      expectSym(c, ')');
      expectSym(c, '=>');
      const outcome = parseRuleOutcome(c);
      if (fnTok && args.length > 0 && outcome) {
        const fn = fnTok.value;
        if (fn === 'on_drug' && args.length !== 1) {
          addError(c, fnTok, `on_drug erwartet genau 1 Rollen-Argument, erhalten: ${args.length}.`);
        } else if ((fn === 'resolve' || fn === 'inspect') && args.length !== 2) {
          addError(c, fnTok, `${fn} erwartet genau 2 Argumente, erhalten: ${args.length}.`);
        } else if (fn === 'resolve' || fn === 'inspect' || fn === 'on_drug') {
          ruleCounter += 1;
          rules.push({
            id: `${rulesetId}:${fn}:${args.join(',')}#${ruleCounter}`,
            fn: fn as DispatchFnName,
            argTypes: args,
            layer: rulesetId,
            outcome,
            span: { file, line: fnTok.line, col: fnTok.col },
          });
        } else {
          addError(c, fnTok, `Unbekannte Dispatch-Funktion "${fn}".`);
        }
      }
      continue;
    }

    if (isIdent(head, 'faction')) {
      advance(c);
      const nameTok = expectIdent(c);
      if (!expectSym(c, '{')) continue;
      const factionId = nameTok?.value ?? 'Faction';
      let label = factionId;
      let icon = '🛡️';
      let color = '#94a3b8';
      let winsWith: PartyRef = { kind: 'self' };
      let aura: string | undefined;
      let traits: string[] = [];
      const prompts: PromptDef[] = [];
      const triggers: TriggerRuleDef[] = [];
      let pIdx = 0;
      let tIdx = 0;

      while (peek(c).kind !== 'eof' && !isSym(peek(c), '}')) {
        const inner = peek(c);
        if (isIdent(inner, 'label')) {
          advance(c);
          expectSym(c, ':');
          const s = expectString(c);
          if (s !== null) label = s;
        } else if (isIdent(inner, 'icon')) {
          advance(c);
          expectSym(c, ':');
          const s = expectString(c);
          if (s !== null) icon = s;
        } else if (isIdent(inner, 'color')) {
          advance(c);
          expectSym(c, ':');
          const s = expectString(c);
          if (s !== null) color = s;
        } else if (isIdent(inner, 'wins_with')) {
          advance(c);
          expectSym(c, ':');
          const w = parsePartyRef(c);
          if (w) winsWith = w;
        } else if (isIdent(inner, 'aura')) {
          advance(c);
          expectSym(c, ':');
          const aTok = expectIdent(c);
          if (aTok) aura = aTok.value;
        } else if (isIdent(inner, 'traits')) {
          advance(c);
          expectSym(c, ':');
          traits = [...traits, ...parseIdentOrDottedList(c)];
        } else if (isIdent(inner, 'prompt')) {
          advance(c);
          pIdx += 1;
          const p = parsePromptBlock(c, factionId, pIdx, `Group.${factionId}`, factionId);
          if (p) prompts.push(p);
        } else if (isIdent(inner, 'on')) {
          advance(c);
          tIdx += 1;
          const tr = parseTriggerRule(c, factionId, tIdx);
          if (tr) triggers.push(tr);
        } else {
          addError(c, inner, `Unerwartetes Token "${inner.value}" in Faction.`);
          advance(c);
        }
      }
      expectSym(c, '}');
      if (nameTok) {
        factions.push({
          id: factionId,
          label,
          icon,
          color,
          winsWith,
          aura,
          traits,
          prompts,
          triggers,
          rulesetId,
        });
      }
      continue;
    }

    if (isIdent(head, 'role')) {
      advance(c);
      const nameTok = expectIdent(c);
      const joins: string[] = [];
      if (isIdent(peek(c), 'joins')) {
        advance(c);
        while (peek(c).kind !== 'eof' && !isSym(peek(c), '{')) {
          const fTok = expectIdent(c);
          if (fTok) joins.push(fTok.value);
          if (isSym(peek(c), ',')) advance(c);
          else break;
        }
      }
      if (!expectSym(c, '{')) continue;

      let icon = '🎭';
      let color = '#94a3b8';
      let hasExplicitIcon = false;
      let hasExplicitColor = false;
      let explicitWinsWith: PartyRef | undefined;
      let aura: string | undefined;
      let traits: string[] = [];
      let intrinsicDefense: string | undefined;
      let winCondition: WinConditionDef | undefined;
      const replacements: { readonly from: string; readonly to: string }[] = [];
      const prompts: PromptDef[] = [];
      const triggers: TriggerRuleDef[] = [];
      let winOn: string | undefined;
      let pIdx = 0;
      let tIdx = 0;

      while (peek(c).kind !== 'eof' && !isSym(peek(c), '}')) {
        const inner = peek(c);
        if (isIdent(inner, 'icon')) {
          advance(c);
          expectSym(c, ':');
          const s = expectString(c);
          if (s !== null) {
            icon = s;
            hasExplicitIcon = true;
          }
        } else if (isIdent(inner, 'color')) {
          advance(c);
          expectSym(c, ':');
          const s = expectString(c);
          if (s !== null) {
            color = s;
            hasExplicitColor = true;
          }
        } else if (isIdent(inner, 'wins_with')) {
          advance(c);
          expectSym(c, ':');
          const w = parsePartyRef(c);
          if (w) explicitWinsWith = w;
        } else if (isIdent(inner, 'aura')) {
          advance(c);
          expectSym(c, ':');
          const aTok = expectIdent(c);
          if (aTok) aura = aTok.value;
        } else if (isIdent(inner, 'intrinsic_defense')) {
          advance(c);
          expectSym(c, ':');
          const defTok = expectIdent(c);
          if (defTok) intrinsicDefense = defTok.value;
        } else if (isIdent(inner, 'win_on')) {
          advance(c);
          expectSym(c, ':');
          const w = expectIdent(c);
          if (w) {
            winOn = w.value;
            let day: number | undefined;
            let buff: string | undefined;
            if (isSym(peek(c), '(')) {
              advance(c);
              while (peek(c).kind !== 'eof' && !isSym(peek(c), ')')) {
                const paramTok = expectIdent(c);
                expectSym(c, ':');
                if (paramTok?.value === 'day') {
                  day = expectNumber(c) ?? undefined;
                } else if (paramTok?.value === 'buff') {
                  buff = expectIdent(c)?.value;
                } else {
                  advance(c);
                }
                if (isSym(peek(c), ',')) advance(c);
                else break;
              }
              expectSym(c, ')');
            }
            winCondition = { triggerCause: w.value, day, buff };
          }
        } else if (isIdent(inner, 'traits')) {
          advance(c);
          expectSym(c, ':');
          traits = [...traits, ...parseIdentOrDottedList(c)];
        } else if (isIdent(inner, 'replace')) {
          advance(c);
          const from = parseDottedName(c);
          expectSym(c, '->');
          const to = parseDottedName(c);
          if (from && to) replacements.push({ from, to });
        } else if (isIdent(inner, 'prompt')) {
          advance(c);
          pIdx += 1;
          const p = parsePromptBlock(c, nameTok?.value ?? 'role', pIdx);
          if (p) prompts.push(p);
        } else if (isIdent(inner, 'on')) {
          advance(c);
          tIdx += 1;
          const tr = parseTriggerRule(c, nameTok?.value ?? 'role', tIdx);
          if (tr) triggers.push(tr);
        } else {
          addError(c, inner, `Unerwartetes Token "${inner.value}" in Rolle.`);
          advance(c);
        }
      }
      expectSym(c, '}');
      if (nameTok) {
        roles.push({
          id: nameTok.value,
          name: nameTok.value,
          icon,
          color,
          joins,
          winsWith: explicitWinsWith ?? { kind: 'self' },
          explicitWinsWith,
          aura,
          hasExplicitIcon,
          hasExplicitColor,
          traits,
          intrinsicDefense,
          winCondition,
          replacements,
          prompts,
          triggers,
          winOn,
          rulesetId,
        });
      }
      continue;
    }

    if (isIdent(head, 'wake_order')) {
      advance(c);
      if (!expectSym(c, '{')) continue;
      let active: string[] = [];
      let revealOnly: string[] = [];
      while (peek(c).kind !== 'eof' && !isSym(peek(c), '}')) {
        const inner = peek(c);
        if (isIdent(inner, 'active')) {
          advance(c);
          expectSym(c, ':');
          active = parseIdentOrDottedList(c);
        } else if (isIdent(inner, 'reveal_only')) {
          advance(c);
          expectSym(c, ':');
          revealOnly = parseIdentOrDottedList(c);
        } else {
          addError(c, inner, `Unbekanntes Feld "${inner.value}" in wake_order.`);
          advance(c);
        }
      }
      expectSym(c, '}');
      wakeOrder = { active, revealOnly };
      continue;
    }

    addError(c, head, `Unbekanntes Top-Level-Konstrukt "${head.value}".`);
    advance(c);
  }

  return {
    ruleset: {
      id: rulesetId,
      extends: extendsRuleset,
      sourceFile: file,
      types,
      targetModes,
      factions,
      roles,
      rules,
      wakeOrder,
    },
    errors,
  };
}
