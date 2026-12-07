import type { DslDiagnostic } from './ir.ts';

export type TokenKind = 'ident' | 'number' | 'string' | 'symbol' | 'eof';

export type Token = {
  readonly kind: TokenKind;
  readonly value: string;
  readonly line: number;
  readonly col: number;
};

const TWO_CHAR_SYMBOLS = new Set(['<:', '=>', '->', '..', '&&', '||']);
const ONE_CHAR_SYMBOLS = new Set(['.', ':', ',', '(', ')', '{', '}', '[', ']', '=', '!', '@']);

function isIdentStart(ch: string): boolean {
  return /[\p{L}_]/u.test(ch);
}

function isIdentPart(ch: string): boolean {
  return /[\p{L}\p{N}_]/u.test(ch);
}

function isDigit(ch: string): boolean {
  return /[0-9]/.test(ch);
}

export function tokenizeWerwolf(
  source: string,
  file = '<input>',
): { readonly tokens: readonly Token[]; readonly errors: readonly DslDiagnostic[] } {
  const tokens: Token[] = [];
  const errors: DslDiagnostic[] = [];

  let idx = 0;
  let line = 1;
  let col = 1;

  const advance = (count = 1): void => {
    for (let k = 0; k < count; k += 1) {
      if (source[idx] === '\n') {
        line += 1;
        col = 1;
      } else {
        col += 1;
      }
      idx += 1;
    }
  };

  while (idx < source.length) {
    const ch = source[idx]!;

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }

    if (ch === '/' && source[idx + 1] === '/') {
      while (idx < source.length && source[idx] !== '\n') {
        advance();
      }
      continue;
    }

    if (ch === '/' && source[idx + 1] === '*') {
      const startLine = line;
      const startCol = col;
      advance(2);
      let closed = false;
      while (idx < source.length) {
        if (source[idx] === '*' && source[idx + 1] === '/') {
          advance(2);
          closed = true;
          break;
        }
        advance();
      }
      if (!closed) {
        errors.push({
          severity: 'error',
          message: 'Nicht geschlossener Block-Kommentar /* ... */.',
          file,
          line: startLine,
          col: startCol,
        });
      }
      continue;
    }

    if (ch === '"') {
      const startLine = line;
      const startCol = col;
      advance();
      let str = '';
      let closed = false;
      while (idx < source.length) {
        const cur = source[idx]!;
        if (cur === '"') {
          advance();
          closed = true;
          break;
        }
        if (cur === '\\' && idx + 1 < source.length) {
          const esc = source[idx + 1]!;
          if (esc === 'n') str += '\n';
          else if (esc === 't') str += '\t';
          else str += esc;
          advance(2);
          continue;
        }
        if (cur === '\n') {
          break;
        }
        str += cur;
        advance();
      }
      if (!closed) {
        errors.push({
          severity: 'error',
          message: 'Nicht geschlossenes String-Literal.',
          file,
          line: startLine,
          col: startCol,
        });
      }
      tokens.push({ kind: 'string', value: str, line: startLine, col: startCol });
      continue;
    }

    const two = source.slice(idx, idx + 2);
    if (TWO_CHAR_SYMBOLS.has(two)) {
      tokens.push({ kind: 'symbol', value: two, line, col });
      advance(2);
      continue;
    }

    if (ONE_CHAR_SYMBOLS.has(ch)) {
      tokens.push({ kind: 'symbol', value: ch, line, col });
      advance();
      continue;
    }

    if (isDigit(ch)) {
      const startLine = line;
      const startCol = col;
      let num = '';
      while (idx < source.length && isDigit(source[idx]!)) {
        num += source[idx]!;
        advance();
      }
      tokens.push({ kind: 'number', value: num, line: startLine, col: startCol });
      continue;
    }

    if (isIdentStart(ch)) {
      const startLine = line;
      const startCol = col;
      let ident = '';
      while (idx < source.length && isIdentPart(source[idx]!)) {
        ident += source[idx]!;
        advance();
      }
      tokens.push({ kind: 'ident', value: ident, line: startLine, col: startCol });
      continue;
    }

    errors.push({
      severity: 'error',
      message: `Unerwartetes Zeichen "${ch}".`,
      file,
      line,
      col,
    });
    advance();
  }

  tokens.push({ kind: 'eof', value: '', line, col });
  return { tokens, errors };
}
