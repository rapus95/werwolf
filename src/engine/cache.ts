import type { CompiledProgram } from '../dsl/ir.ts';
import { evaluateLog } from './evaluator.ts';
import type { EvaluationResult, GroundFact } from './types.ts';

export type EvaluationCache = {
  readonly byProgram: WeakMap<CompiledProgram, Map<string, EvaluationResult>>;
  hits: number;
  misses: number;
};

export function createEvaluationCache(): EvaluationCache {
  return {
    byProgram: new WeakMap<CompiledProgram, Map<string, EvaluationResult>>(),
    hits: 0,
    misses: 0,
  };
}

export function hashFactPrefix(facts: readonly GroundFact[]): string {
  // FNV-1a 32-bit dual hash for deterministic fast cache keying
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const serialized = JSON.stringify(facts);
  for (let i = 0; i < serialized.length; i += 1) {
    const code = serialized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${facts.length}:${(h1 >>> 0).toString(16)}_${(h2 >>> 0).toString(16)}`;
}

export function evaluateWithCache(
  log: readonly GroundFact[],
  ir: CompiledProgram,
  cache: EvaluationCache,
): EvaluationResult {
  let entries = cache.byProgram.get(ir);
  if (!entries) {
    entries = new Map<string, EvaluationResult>();
    cache.byProgram.set(ir, entries);
  }
  const key = hashFactPrefix(log);

  const cached = entries.get(key);
  if (cached) {
    cache.hits += 1;
    return {
      ...cached,
      cacheStats: { hits: cache.hits, misses: cache.misses },
    };
  }

  cache.misses += 1;
  const result = evaluateLog(log, ir);
  if (entries.size > 256) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
  entries.set(key, result);

  return {
    ...result,
    cacheStats: { hits: cache.hits, misses: cache.misses },
  };
}
