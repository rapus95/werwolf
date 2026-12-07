import type {
  BundleDef,
  DispatchFnName,
  DslDiagnostic,
  PackIR,
  PromptCadence,
  PromptDef,
  PromptHint,
  PromptScope,
  RoleDef,
  RuleDef,
  RuleLayer,
  RuleOutcomeSpec,
  Stage,
  TargetModeKind,
  TriggerRuleDef,
  TypeNode,
  WhereExpr,
} from './ir.ts';
import { tokenizeKreis, type Token } from './lexer.ts';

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

function parseTraitList(c: ParserCursor): string[] {
  const traits: string[] = [];
  if (!expectSym(c, '[')) return traits;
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
      traits.push(tr);
    }
    if (isSym(peek(c), ',')) {
      advance(c);
    } else {
      break;
    }
  }
  expectSym(c, ']');
  return traits;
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
  if (isIdent(t, 'has') || isIdent(t, 'has_tag') || isIdent(t, 'pending')) {
    advance(c);
    if (!expectSym(c, '(')) return undefined;
    const arg = parseDottedName(c);
    expectSym(c, ')');
    if (!arg) return undefined;
    return { kind: 'call', fn: t.value as 'has' | 'has_tag' | 'pending', arg };
  }
  addError(c, t, `Ungültiger Filterausdruck bei "${t.value || 'EOF'}".`);
  advance(c);
  return undefined;
}

function parsePromptBlock(c: ParserCursor): PromptDef | null {
  const idTok = expectIdent(c);
  if (!idTok) return null;
  if (!expectSym(c, '{')) return null;

  let label = idTok.value;
  let scope: PromptScope = { kind: 'self' };
  let at: { readonly phase: 'night' | 'day'; readonly order: number } = {
    phase: 'night',
    order: 50,
  };
  let select: PromptDef['select'] = { min: 1, max: 1, pool: 'alive' };
  let cadence: PromptCadence = { kind: 'every', interval: 1, from: 1 };
  let emit = '';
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
      case 'scope': {
        const sTok = expectIdent(c);
        if (sTok?.value === 'self') {
          scope = { kind: 'self' };
        } else if (sTok?.value === 'group') {
          expectSym(c, '(');
          const trait = parseDottedName(c);
          expectSym(c, ')');
          if (trait) scope = { kind: 'group', trait };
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
          if (pTok.value === 'night' || pTok.value === 'day' || pTok.value === 'reactive') {
            at = {
              phase: pTok.value === 'day' ? 'day' : 'night',
              order: pTok.value === 'reactive' ? -Math.abs(ord) : ord,
            };
          } else {
            addError(c, pTok, `Unbekannte Phase "${pTok.value}" (night|day|reactive).`);
          }
        }
        break;
      }
      case 'select': {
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
        select = { min: min ?? 1, max, pool, where };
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
      case 'emit': {
        const effTok = expectIdent(c);
        if (effTok) emit = effTok.value;
        break;
      }
      case 'hint': {
        const hTok = expectIdent(c);
        if (hTok?.value === 'speculative_wolf_victims') {
          hint = { kind: 'speculative_wolf_victims' };
        } else if (hTok?.value === 'none') {
          hint = { kind: 'none' };
        } else if (hTok?.value === 'aura_inspect') {
          expectSym(c, '(');
          const lensTok = expectIdent(c);
          expectSym(c, ')');
          if (lensTok) hint = { kind: 'aura_inspect', lens: lensTok.value };
        } else if (hTok) {
          addError(c, hTok, `Unbekannter hint "${hTok.value}".`);
        }
        break;
      }
      default:
        addError(c, keyTok, `Unbekanntes Prompt-Feld "${keyTok.value}".`);
        break;
    }
  }

  expectSym(c, '}');
  return { id: idTok.value, label, scope, at, select, cadence, emit, hint };
}

function parseTriggerRule(c: ParserCursor, ownerName: string, index: number): TriggerRuleDef | null {
  const onTok = expectIdent(c);
  if (!onTok) return null;
  const on: TriggerRuleDef['on'] =
    onTok.value === 'Self'
      ? { kind: 'self' }
      : { kind: 'effect', effectType: onTok.value };

  if (!expectSym(c, '=>')) return null;
  expectIdent(c, 'defer');
  expectIdent(c, 'when');

  const patTok = expectIdent(c);
  if (!patTok) return null;

  let when: TriggerRuleDef['when'];
  if (patTok.value === 'PhaseReached') {
    expectSym(c, '(');
    const stageTok = expectIdent(c);
    expectSym(c, ')');
    const stage = (stageTok?.value ?? 'PostVote') as Stage;
    let guard: 'alive_target' | 'alive_actor' | 'always' = 'always';
    if (isSym(peek(c), '&&')) {
      advance(c);
      expectIdent(c, 'alive');
      expectSym(c, '(');
      const whoTok = expectIdent(c);
      expectSym(c, ')');
      if (whoTok?.value === 'target') guard = 'alive_target';
      else if (whoTok?.value === 'actor') guard = 'alive_actor';
    }
    when = { kind: 'phase_reached', stage, guard };
  } else if (patTok.value === 'Died') {
    expectSym(c, '(');
    const whoTok = expectIdent(c);
    expectSym(c, ')');
    const who = whoTok?.value === 'partner' ? 'partner' : 'self';
    let guard: 'alive_self' | 'always' = 'always';
    if (isSym(peek(c), '&&')) {
      advance(c);
      expectIdent(c, 'alive');
      expectSym(c, '(');
      expectIdent(c, 'self');
      expectSym(c, ')');
      guard = 'alive_self';
    }
    when = { kind: 'died', who, guard };
  } else {
    addError(c, patTok, `Unbekanntes Trigger-Muster "${patTok.value}".`);
    return null;
  }

  expectIdent(c, 'emit');
  const emitKindTok = expectIdent(c);
  expectSym(c, '(');
  const emitArgTok = expectIdent(c);
  expectSym(c, ')');
  if (!emitKindTok || !emitArgTok) return null;

  const emit: TriggerRuleDef['emit'] =
    emitKindTok.value === 'Kill'
      ? { kind: 'kill', killKind: emitArgTok.value }
      : { kind: 'prompt', promptId: emitArgTok.value };

  return {
    id: `${ownerName}_trigger_${index}`,
    on,
    when,
    emit,
  };
}

function parseRuleOutcome(c: ParserCursor): RuleOutcomeSpec | null {
  const kindTok = expectIdent(c);
  if (!kindTok) return null;
  expectSym(c, '(');

  if (kindTok.value === 'AuraSignal') {
    const sigTok = expectIdent(c);
    expectSym(c, ',');
    const label = expectString(c) ?? '';
    expectSym(c, ',');
    const reason = expectString(c) ?? '';
    expectSym(c, ')');
    const signal = (sigTok?.value ?? 'unknown') as
      | 'evil'
      | 'good'
      | 'neutral'
      | 'vampire'
      | 'unknown';
    return { kind: 'AuraSignal', signal, label, reason };
  }

  const reason = expectString(c) ?? '';
  expectSym(c, ')');

  switch (kindTok.value) {
    case 'Blocked':
      return { kind: 'Blocked', reason };
    case 'Pierced':
      return { kind: 'Pierced', reason };
    case 'Redirected':
      return { kind: 'Redirected', reason };
    case 'Bypassed':
      return { kind: 'Bypassed', reason };
    case 'BlockedRoute':
      return { kind: 'BlockedRoute', reason };
    default:
      addError(c, kindTok, `Unbekannter Regel-Outcome "${kindTok.value}".`);
      return null;
  }
}

export function parseKreis(
  source: string,
  file = '<input>',
): { readonly pack: PackIR | null; readonly errors: readonly DslDiagnostic[] } {
  const lexed = tokenizeKreis(source, file);
  const errors: DslDiagnostic[] = [...lexed.errors];
  const c: ParserCursor = {
    tokens: lexed.tokens,
    file,
    errors,
    pos: 0,
  };

  let packId = file.replace(/\.kreis$/, '');
  let defaultLayer: RuleLayer = 'pack';

  if (isIdent(peek(c), 'pack')) {
    advance(c);
    const idTok = expectIdent(c);
    if (idTok) packId = idTok.value;
    if (isIdent(peek(c), 'layer')) {
      advance(c);
      const layerTok = expectIdent(c);
      if (
        layerTok?.value === 'core' ||
        layerTok?.value === 'pack' ||
        layerTok?.value === 'houserule'
      ) {
        defaultLayer = layerTok.value;
      } else if (layerTok) {
        addError(c, layerTok, `Ungültiger Layer "${layerTok.value}" (core|pack|houserule).`);
      }
    }
  }

  const types: TypeNode[] = [];
  const targetModes: { readonly effectType: string; readonly mode: TargetModeKind }[] = [];
  const bundles: BundleDef[] = [];
  const roles: RoleDef[] = [];
  const rules: RuleDef[] = [];
  let ruleCounter = 0;

  while (peek(c).kind !== 'eof') {
    let explicitLayer: RuleLayer | null = null;
    if (isSym(peek(c), '@')) {
      advance(c);
      expectIdent(c, 'layer');
      expectSym(c, '(');
      const lTok = expectIdent(c);
      expectSym(c, ')');
      if (lTok?.value === 'core' || lTok?.value === 'pack' || lTok?.value === 'houserule') {
        explicitLayer = lTok.value;
      } else if (lTok) {
        addError(c, lTok, `Ungültiger @layer("${lTok.value}").`);
      }
    }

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
          modeTok.value === 'ByPlayer'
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
      const arg0 = expectIdent(c);
      expectSym(c, ',');
      const arg1 = expectIdent(c);
      expectSym(c, ')');
      expectSym(c, '=>');
      const outcome = parseRuleOutcome(c);
      if (fnTok && arg0 && arg1 && outcome) {
        if (
          fnTok.value === 'resolve' ||
          fnTok.value === 'reroute' ||
          fnTok.value === 'inspect'
        ) {
          ruleCounter += 1;
          rules.push({
            id: `${packId}:${fnTok.value}:${arg0.value},${arg1.value}#${ruleCounter}`,
            fn: fnTok.value as DispatchFnName,
            argTypes: [arg0.value, arg1.value],
            layer: explicitLayer ?? defaultLayer,
            outcome,
            span: { file, line: fnTok.line, col: fnTok.col },
          });
        } else {
          addError(c, fnTok, `Unbekannte Dispatch-Funktion "${fnTok.value}".`);
        }
      }
      continue;
    }

    if (isIdent(head, 'bundle')) {
      advance(c);
      const nameTok = expectIdent(c);
      if (!expectSym(c, '{')) continue;
      let traits: string[] = [];
      const prompts: PromptDef[] = [];
      const triggers: TriggerRuleDef[] = [];
      let tIdx = 0;

      while (peek(c).kind !== 'eof' && !isSym(peek(c), '}')) {
        const inner = peek(c);
        if (isIdent(inner, 'traits')) {
          advance(c);
          expectSym(c, ':');
          traits = [...traits, ...parseTraitList(c)];
        } else if (isIdent(inner, 'prompt')) {
          advance(c);
          const p = parsePromptBlock(c);
          if (p) prompts.push(p);
        } else if (isIdent(inner, 'on')) {
          advance(c);
          tIdx += 1;
          const tr = parseTriggerRule(c, nameTok?.value ?? 'bundle', tIdx);
          if (tr) triggers.push(tr);
        } else {
          addError(c, inner, `Unerwartetes Token "${inner.value}" im Bundle.`);
          advance(c);
        }
      }
      expectSym(c, '}');
      if (nameTok) {
        bundles.push({ name: nameTok.value, traits, prompts, triggers, packId });
      }
      continue;
    }

    if (isIdent(head, 'role')) {
      advance(c);
      const nameTok = expectIdent(c);
      const uses: string[] = [];
      if (isIdent(peek(c), 'with')) {
        advance(c);
        while (peek(c).kind !== 'eof' && !isSym(peek(c), '{')) {
          const bTok = expectIdent(c);
          if (bTok) uses.push(bTok.value);
          if (isSym(peek(c), ',')) advance(c);
          else break;
        }
      }
      if (!expectSym(c, '{')) continue;

      let icon = '🎭';
      let color = '#94a3b8';
      let traits: string[] = [];
      const replacements: { readonly from: string; readonly to: string }[] = [];
      const prompts: PromptDef[] = [];
      const triggers: TriggerRuleDef[] = [];
      let winOn: string | undefined;
      let tIdx = 0;

      while (peek(c).kind !== 'eof' && !isSym(peek(c), '}')) {
        const inner = peek(c);
        if (isIdent(inner, 'icon')) {
          advance(c);
          expectSym(c, ':');
          const s = expectString(c);
          if (s !== null) icon = s;
        } else if (isIdent(inner, 'color')) {
          advance(c);
          expectSym(c, ':');
          const s = expectString(c);
          if (s !== null) color = s;
        } else if (isIdent(inner, 'win_on')) {
          advance(c);
          expectSym(c, ':');
          const w = expectIdent(c);
          if (w) winOn = w.value;
        } else if (isIdent(inner, 'traits')) {
          advance(c);
          expectSym(c, ':');
          traits = [...traits, ...parseTraitList(c)];
        } else if (isIdent(inner, 'replace')) {
          advance(c);
          const from = parseDottedName(c);
          expectSym(c, '->');
          const to = parseDottedName(c);
          if (from && to) replacements.push({ from, to });
        } else if (isIdent(inner, 'prompt')) {
          advance(c);
          const p = parsePromptBlock(c);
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
          uses,
          traits,
          replacements,
          prompts,
          triggers,
          winOn,
          packId,
        });
      }
      continue;
    }

    addError(c, head, `Unbekanntes Top-Level-Konstrukt "${head.value}".`);
    advance(c);
  }

  return {
    pack: {
      id: packId,
      layer: defaultLayer,
      sourceFile: file,
      types,
      targetModes,
      bundles,
      roles,
      rules,
    },
    errors,
  };
}
