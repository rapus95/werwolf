import { describe, expect, it } from 'vitest';
import { loadBuiltinProgram } from '../src/dsl/compiler.ts';
import type { PhaseTime } from '../src/dsl/ir.ts';
import { createEvaluationCache, evaluateWithCache } from '../src/engine/cache.ts';
import {
  evaluateLog,
  evaluateSpeculativeNight,
  sliceProvenanceForPlayer,
} from '../src/engine/evaluator.ts';
import { computePhasePrompts } from '../src/engine/scheduler.ts';
import type { GroundFact } from '../src/engine/types.ts';

function setupBasePlayers(assignments: Record<string, string[]>): GroundFact[] {
  const facts: GroundFact[] = [];
  let seq = 1;
  const names = Object.keys(assignments);
  names.forEach((name, idx) => {
    facts.push({
      id: `f_${seq}`,
      seq: seq++,
      kind: 'PlayerAdded',
      playerId: name,
      name,
      seatIndex: idx,
    });
  });
  for (const [playerId, roles] of Object.entries(assignments)) {
    for (const roleId of roles) {
      facts.push({
        id: `f_${seq}`,
        seq: seq++,
        kind: 'RoleAssigned',
        playerId,
        roleId,
      });
    }
  }
  return facts;
}

function addPhase(facts: GroundFact[], day: number, stage: PhaseTime['stage']): void {
  const seq = facts.length + 1;
  facts.push({
    id: `f_${seq}`,
    seq,
    kind: 'PhaseReached',
    at: { day, stage },
  });
}

function addAction(
  facts: GroundFact[],
  day: number,
  stage: PhaseTime['stage'],
  promptId: string,
  actorId: string,
  effectType: string,
  targetIds: string[],
): void {
  const seq = facts.length + 1;
  facts.push({
    id: `f_${seq}`,
    seq,
    kind: 'ActionLogged',
    at: { day, stage },
    promptId,
    actorId,
    effectType,
    targetIds,
  });
}

describe('Event-Calculus Evaluator, House Model & Provenance-DAG', () => {
  const ir = loadBuiltinProgram();

  it('Scenario 1: Dorfmatratze leaves house empty -> survives wolf attack on her house', () => {
    const log = setupBasePlayers({
      Sina: ['Dorfmatratze'],
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'visit_house', 'Sina', 'Visit', ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Sina']);
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    const sina = res.players.find((p) => p.playerId === 'Sina')!;
    const paulina = res.players.find((p) => p.playerId === 'Paulina')!;
    expect(sina.alive).toBe(true);
    expect(paulina.alive).toBe(true);
    expect(res.latestReport?.deaths).toEqual([]);
    expect(res.latestReport?.emptyMisses.length).toBe(1);
    expect(res.latestReport?.emptyMisses[0]?.houseId).toBe('Sina');

    const slice = sliceProvenanceForPlayer(res, 'Sina');
    expect(slice.some((n) => n.kind === 'EmptyHouseMiss' || n.summary.includes('Visit'))).toBe(true);
  });

  it('Scenario 2: Dorfmatratze visits host attacked by wolves -> collateral death + full provenance', () => {
    const log = setupBasePlayers({
      Sina: ['Dorfmatratze'],
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'visit_house', 'Sina', 'Visit', ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Paulina']);
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    expect(res.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Sina')?.alive).toBe(false);

    const sinaChain = sliceProvenanceForPlayer(res, 'Sina');
    expect(sinaChain.some((n) => n.kind === 'Died' && n.playerId === 'Sina')).toBe(true);
    expect(sinaChain.some((n) => n.kind === 'InHouse' && n.houseId === 'Paulina')).toBe(true);
    expect(sinaChain.some((n) => n.kind === 'GroundFact' && n.summary.includes('WolfAttack'))).toBe(true);
  });

  it('Scenario 3: Zuhaelter SwapHouses + speculative Witch preview + WitchHeal saves swapped victim', () => {
    const log = setupBasePlayers({
      Zoe: ['Zuhaelter'],
      Paulina: ['Dorfbewohner'],
      Esther: ['Dorfbewohner'],
      Sabrina: ['Hexe'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'swap_houses', 'Zoe', 'SwapHouses', ['Paulina', 'Esther']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Paulina']);

    // Speculative evaluation before Witch acts must predict Esther (swapped!) as victim
    const spec = evaluateSpeculativeNight(log, ir);
    expect(spec.players.find((p) => p.playerId === 'Esther')?.alive).toBe(false);
    expect(spec.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);

    const prompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    const healPrompt = prompts.find((p) => p.promptId === 'witch_heal');
    expect(healPrompt?.speculativeVictims).toEqual(['Esther']);
    expect(healPrompt?.allowedTargetIds).toContain('Esther');

    // Hexe heals Esther
    addAction(log, 1, 'Night', 'witch_heal', 'Sabrina', 'WitchHeal', ['Esther']);
    addPhase(log, 1, 'Dawn');

    const dawnRes = evaluateLog(log, ir);
    expect(dawnRes.players.find((p) => p.playerId === 'Esther')?.alive).toBe(true);
    expect(dawnRes.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    const estherChain = sliceProvenanceForPlayer(dawnRes, 'Esther');
    expect(estherChain.some((n) => n.kind === 'Resolution' && n.summary.includes('Blocked'))).toBe(true);
  });

  it('Scenario 4: WitchPoison pierces Protect while WolfAttack is blocked by Protect', () => {
    const log = setupBasePlayers({
      Ben: ['Beschuetzer'],
      Sabrina: ['Hexe'],
      Lukas: ['Werwolf'],
      Tim: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'protect_house', 'Ben', 'Protect', ['Tim']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Tim']);
    addAction(log, 1, 'Night', 'witch_poison', 'Sabrina', 'WitchPoison', ['Tim']);
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    expect(res.players.find((p) => p.playerId === 'Tim')?.alive).toBe(false);
    const timChain = sliceProvenanceForPlayer(res, 'Tim');
    expect(timChain.some((n) => n.kind === 'Resolution' && n.summary.includes('Pierced'))).toBe(true);
  });

  it('Scenario 5: House-rule Type Piracy and TargetMode rebinding work via DSL without code change', () => {
    const customIr = loadBuiltinProgram(`
pack test_house layer houserule
@layer(houserule)
rule resolve(VampireBite, WitchHeal) => Pierced("Hausregel: Heiltrank scheitert an Biss")
bind TargetMode(SeerLens) = ByHouse
`);
    const log = setupBasePlayers({
      Vanessa: ['Vampir'],
      Sabrina: ['Hexe'],
      Lea: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'vampire_bite', 'Vanessa', 'VampireBite', ['Lea']);
    addAction(log, 1, 'Night', 'witch_heal', 'Sabrina', 'WitchHeal', ['Lea']);
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'PostVote');

    const res = evaluateLog(log, customIr);
    // Notice WitchHeal was on Night 1 -> Dawn 1; VampireBite fires at PostVote 1.
    // Even if WitchHeal is saved or applied, let's also check TargetMode(SeerLens) == ByHouse in IR
    expect(customIr.targetModes['SeerLens']).toBe('ByHouse');
    expect(res.players.find((p) => p.playerId === 'Lea')?.alive).toBe(false);
  });

  it('Scenario 6: Vampire delayed death binds Night(1) house occupancy and triggers at PostVote(1)', () => {
    const log = setupBasePlayers({
      Vanessa: ['Vampir'],
      Lea: ['Dorfbewohner'],
      Sina: ['Dorfmatratze'],
      GerberTim: ['Gerber'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'visit_house', 'Sina', 'Visit', ['Lea']);
    addAction(log, 1, 'Night', 'vampire_bite', 'Vanessa', 'VampireBite', ['Lea']);
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');

    // Both Lea and Sina are still alive at Day 1
    const dayRes = evaluateLog(log, ir);
    expect(dayRes.players.find((p) => p.playerId === 'Lea')?.alive).toBe(true);
    expect(dayRes.players.find((p) => p.playerId === 'Sina')?.alive).toBe(true);
    expect(dayRes.players.find((p) => p.playerId === 'Lea')?.bittenPending).toBe(true);
    expect(dayRes.players.find((p) => p.playerId === 'Sina')?.bittenPending).toBe(true);

    // Vote 1: Village lynches Lea (also test Gerber alert if Gerber were lynched separately)
    addPhase(log, 1, 'Vote');
    log.push({
      id: `f_${log.length + 1}`,
      seq: log.length + 1,
      kind: 'Lynched',
      at: { day: 1, stage: 'Vote' },
      targetId: 'Lea',
    });
    addPhase(log, 1, 'PostVote');

    const postVoteRes = evaluateLog(log, ir);
    expect(postVoteRes.players.find((p) => p.playerId === 'Lea')?.alive).toBe(false);
    // Sina was in Lea's house during Night 1 -> bound at Night 1 -> dies at PostVote 1!
    expect(postVoteRes.players.find((p) => p.playerId === 'Sina')?.alive).toBe(false);

    const sinaChain = sliceProvenanceForPlayer(postVoteRes, 'Sina');
    expect(sinaChain.some((n) => n.kind === 'DeferredTrigger')).toBe(true);
    expect(sinaChain.some((n) => n.kind === 'InHouse' && n.houseId === 'Lea')).toBe(true);
  });

  it('Scenario 7: Verliebte symmetric heartbreak terminates cleanly and pierces Protect', () => {
    const log = setupBasePlayers({
      Amelie: ['Amor'],
      Ben: ['Beschuetzer'],
      Mia: ['Dorfbewohner'],
      Noah: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'amor_link', 'Amelie', 'AmorLink', ['Mia', 'Noah']);
    addAction(log, 1, 'Night', 'protect_house', 'Ben', 'Protect', ['Noah']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Mia']);
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    expect(res.players.find((p) => p.playerId === 'Mia')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Noah')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Mia')?.loversWith).toEqual(['Noah']);
  });

  it('Scenario 8: Jaeger reactive PendingPrompt on death cascades into Lovers in Wave 3', () => {
    const log = setupBasePlayers({
      Amelie: ['Amor'],
      Jonas: ['Jaeger'],
      Mia: ['Dorfbewohner'],
      Noah: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'amor_link', 'Amelie', 'AmorLink', ['Mia', 'Noah']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Jonas']);
    addPhase(log, 1, 'Dawn');

    const resBeforeShot = evaluateLog(log, ir);
    expect(resBeforeShot.players.find((p) => p.playerId === 'Jonas')?.alive).toBe(false);
    expect(resBeforeShot.reactivePrompts.length).toBe(1);
    expect(resBeforeShot.reactivePrompts[0]?.promptId).toBe('hunter_shot');
    expect(resBeforeShot.reactivePrompts[0]?.actorId).toBe('Jonas');

    // Jonas shoots Mia -> Mia dies -> Noah dies of heartbreak in the same Dawn!
    addAction(log, 1, 'Dawn', 'hunter_shot', 'Jonas', 'HunterShot', ['Mia']);
    const resAfterShot = evaluateLog(log, ir);
    expect(resAfterShot.reactivePrompts).toEqual([]);
    expect(resAfterShot.players.find((p) => p.playerId === 'Mia')?.alive).toBe(false);
    expect(resAfterShot.players.find((p) => p.playerId === 'Noah')?.alive).toBe(false);
  });

  it('Scenario 9: WeisserWolf cadence every(2, from: 2) and Beschuetzer !last_target from log', () => {
    const log = setupBasePlayers({
      Willi: ['WeisserWolf'],
      Lukas: ['Werwolf'],
      Ben: ['Beschuetzer'],
      Paulina: ['Dorfbewohner'],
      Esther: ['Dorfbewohner'],
    });

    // Night 1: WeisserWolf must NOT get devour_wolf prompt
    addPhase(log, 1, 'Night');
    let res = evaluateLog(log, ir);
    let prompts = computePhasePrompts(log, ir, res);
    expect(prompts.some((p) => p.promptId === 'devour_wolf')).toBe(false);

    addAction(log, 1, 'Night', 'protect_house', 'Ben', 'Protect', ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Willi', 'WolfAttack', ['Paulina']);
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'PostVote');

    // Night 2: WeisserWolf DOES get devour_wolf prompt, and Ben cannot protect Paulina twice in a row
    addPhase(log, 2, 'Night');
    res = evaluateLog(log, ir);
    prompts = computePhasePrompts(log, ir, res);
    const devour = prompts.find((p) => p.promptId === 'devour_wolf');
    expect(devour).toBeDefined();
    expect(devour?.allowedTargetIds).toContain('Lukas');
    expect(devour?.allowedTargetIds).not.toContain('Willi');

    const protect = prompts.find((p) => p.promptId === 'protect_house');
    expect(protect?.allowedTargetIds).not.toContain('Paulina');
    expect(protect?.allowedTargetIds).toContain('Esther');

    // Night 3: WeisserWolf must NOT get devour_wolf prompt
    addPhase(log, 2, 'Dawn');
    addPhase(log, 2, 'Day');
    addPhase(log, 2, 'Vote');
    addPhase(log, 2, 'PostVote');
    addPhase(log, 3, 'Night');
    res = evaluateLog(log, ir);
    prompts = computePhasePrompts(log, ir, res);
    expect(prompts.some((p) => p.promptId === 'devour_wolf')).toBe(false);
  });

  it('Scenario 10: Prefix cache hit on append, invalidation on edit, plus DMOverride provenance', () => {
    const cache = createEvaluationCache();
    const log = setupBasePlayers({
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Paulina']);
    addPhase(log, 1, 'Dawn');

    const r1 = evaluateWithCache(log, ir, cache);
    expect(r1.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(cache.misses).toBeGreaterThan(0);

    const hitsBefore = cache.hits;
    const r2 = evaluateWithCache(log, ir, cache);
    expect(cache.hits).toBeGreaterThan(hitsBefore);
    expect(r2.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);

    // Append DMOverride reviving Paulina
    log.push({
      id: `f_${log.length + 1}`,
      seq: log.length + 1,
      kind: 'DMOverride',
      at: { day: 1, stage: 'Dawn' },
      action: 'revive',
      targetId: 'Paulina',
      reason: 'Spielleiter korrigiert Versehen',
    });

    const r3 = evaluateWithCache(log, ir, cache);
    expect(r3.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    const chain = sliceProvenanceForPlayer(r3, 'Paulina');
    expect(chain.some((n) => n.kind === 'GroundFact' && n.summary.includes('DM-Override'))).toBe(true);
  });
});
