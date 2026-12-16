import { describe, expect, it } from 'vitest';
import { loadBuiltinProgram } from '../src/dsl/compiler.ts';
import type { EmitSpec, PhaseTime } from '../src/dsl/ir.ts';
import { createEvaluationCache, evaluateWithCache } from '../src/engine/cache.ts';
import {
  evaluateLog,
  evaluateSpeculativeNight,
  getCausalSpotlightForPlayer,
  sliceProvenanceForPlayer,
} from '../src/engine/evaluator.ts';
import { computePhasePrompts } from '../src/engine/scheduler.ts';
import type { GroundFact } from '../src/engine/types.ts';
import { computeAliveFactionSummary } from '../src/ui/roleInfo.ts';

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
  emits: readonly EmitSpec[],
  targetIds: string[],
  effectLabel?: string,
): void {
  const seq = facts.length + 1;
  facts.push({
    id: `f_${seq}`,
    seq,
    kind: 'ActionLogged',
    at: { day, stage },
    promptId,
    actorId,
    emits,
    effectType:
      effectLabel ??
      emits
        .map((e) => (e.kind === 'effect' ? e.effectType : e.kind))
        .join(' + '),
    targetIds,
  });
}

const eff = (effectType: string): EmitSpec => ({ kind: 'effect', effectType });

describe('Generalized Linear 5-Step Engine & Complete Freiburg .werwolf Ruleset', () => {
  const ir = loadBuiltinProgram();

  it('1. Drogendealer & delegierte on_drug(Role) Aktion am Nacht-Ende: Werwolf solo kill, Dorfi Spritzenproblem', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Lukas: ['Werwolf'],
      Esther: ['Seher'],
      Dorfi: ['Dorfbewohner'],
      Opfer1: ['Dorfbewohner'],
      Opfer2: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    const prompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(prompts[0]?.promptId).toBe('give_drugs');

    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Lukas']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Opfer1']);
    addAction(log, 1, 'Night', 'seer_check', 'Esther', [eff('SeherLinse')], ['Lukas']);

    const nightPromptsAfterDrugs = computePhasePrompts(log, ir, evaluateLog(log, ir));
    const openPrompts = nightPromptsAfterDrugs.filter((p) => !p.completed);
    expect(openPrompts.map((p) => p.promptId)).toEqual(['on_drug:Werwolf:1']);
    expect(nightPromptsAfterDrugs[nightPromptsAfterDrugs.length - 1]?.promptId).toBe(
      'on_drug:Werwolf:1',
    );

    addAction(log, 1, 'Night', 'on_drug:Werwolf:1', 'Lukas', [eff('Wolfsbiss')], ['Opfer2']);
    addPhase(log, 1, 'Dawn');

    const dawnRes = evaluateLog(log, ir);
    expect(dawnRes.players.find((p) => p.playerId === 'Opfer1')?.alive).toBe(false);
    expect(dawnRes.players.find((p) => p.playerId === 'Opfer2')?.alive).toBe(false);

    // Night 2: Dealer drugs Dorfi -> emits MorningAnnouncement "Spritzenproblem"
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'Nightfall');
    addPhase(log, 2, 'Night');
    addAction(log, 2, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Dorfi']);
    addPhase(log, 2, 'Dawn');

    const dawn2 = evaluateLog(log, ir);
    expect(dawn2.morningAnnouncements.some((m) => m.includes('Spritzenproblem'))).toBe(true);
  });

  it('2. Vampir pack, Wolf immunity, Evil to Seer, Vampir on drugs solo bite & Nightfall death', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      V1: ['Vampir'],
      V2: ['Vampir'],
      Lukas: ['Werwolf'],
      Esther: ['Seher'],
      Opfer1: ['Dorfbewohner'],
      Opfer2: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['V1']);
    addAction(log, 1, 'Night', 'vampire_pack_bite', 'V1', [eff('Vampirbiss')], ['Opfer1']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['V1']);
    addAction(log, 1, 'Night', 'seer_check', 'Esther', [eff('SeherLinse')], ['V1']);

    const nightRes = evaluateLog(log, ir);
    expect(nightRes.players.find((p) => p.playerId === 'V1')?.lastInspection?.signal).toBe('evil');
    const nightPrompts = computePhasePrompts(log, ir, nightRes);
    expect(nightPrompts.find((p) => p.promptId === 'seer_check')?.dmHintText).toContain('Böse Aura');
    expect(nightPrompts.map((p) => p.promptId)).toContain('on_drug:Vampir:1');

    addAction(log, 1, 'Night', 'on_drug:Vampir:1', 'V1', [eff('Vampirbiss')], ['Opfer2']);
    addPhase(log, 1, 'Dawn');

    const dawnRes = evaluateLog(log, ir);
    expect(dawnRes.players.find((p) => p.playerId === 'V1')?.alive).toBe(true);
    expect(dawnRes.players.find((p) => p.playerId === 'Opfer1')?.alive).toBe(true);
    expect(dawnRes.players.find((p) => p.playerId === 'Opfer2')?.alive).toBe(true);

    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'Nightfall');
    const nightfall = evaluateLog(log, ir);
    expect(nightfall.players.find((p) => p.playerId === 'Opfer1')?.alive).toBe(false);
    expect(nightfall.players.find((p) => p.playerId === 'Opfer2')?.alive).toBe(false);
  });

  it('3. Hexe full-house heal saves from Vampirbiss, but NOT from own Gifttrank', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      V1: ['Vampir'],
      Lukas: ['Werwolf'],
      Sabrina: ['Hexe'],
      Sina: ['Dorfmatratze'],
      Paulina: ['Dorfbewohner'],
      Tim: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Sabrina']);
    addAction(log, 1, 'Night', 'visit_house', 'Sina', [{ kind: 'move', subject: 'self' }], ['Paulina']);
    addAction(log, 1, 'Night', 'vampire_pack_bite', 'V1', [eff('Vampirbiss')], ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Paulina']);

    const spec = evaluateSpeculativeNight(log, ir);
    expect(spec.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(spec.players.find((p) => p.playerId === 'Sina')?.alive).toBe(false);

    addAction(log, 1, 'Night', 'witch_heal', 'Sabrina', [eff('Heiltrank')], ['Paulina']);

    const nPrompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(nPrompts.map((p) => p.promptId)).toContain('on_drug:Hexe:1');
    expect(nPrompts.map((p) => p.promptId)).toContain('on_drug:Hexe:2');
    addAction(log, 1, 'Night', 'on_drug:Hexe:1', 'Sabrina', [eff('Heiltrank')], ['Tim']);
    addAction(log, 1, 'Night', 'on_drug:Hexe:2', 'Sabrina', [eff('Gifttrank')], ['Tim']);

    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'Nightfall');

    const postRes = evaluateLog(log, ir);
    expect(postRes.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    expect(postRes.players.find((p) => p.playerId === 'Sina')?.alive).toBe(true);
    expect(postRes.players.find((p) => p.playerId === 'Tim')?.alive).toBe(false);
  });

  it('4. Guard ByLocation sacrifice absorbs night attacks, dies with Gifttrank, and GuardExtraLeben (GrantDefense + ConsumeAndBlock) skips Lynch', () => {
    const log = setupBasePlayers({
      GuardTom: ['Guard'],
      Sina: ['Dorfmatratze'],
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
      V1: ['Vampir'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'visit_house', 'Sina', [{ kind: 'move', subject: 'self' }], ['Paulina']);
    addAction(
      log,
      1,
      'Night',
      'guard_protect',
      'GuardTom',
      [eff('GuardSchutz'), { kind: 'move', subject: 'self', toLocation: true }],
      ['Sina'],
    );
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Paulina']);
    addAction(log, 1, 'Night', 'vampire_pack_bite', 'V1', [eff('Vampirbiss')], ['Paulina']);
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'Nightfall');

    const res4a = evaluateLog(log, ir);
    expect(res4a.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    expect(res4a.players.find((p) => p.playerId === 'Sina')?.alive).toBe(true);
    expect(res4a.players.find((p) => p.playerId === 'GuardTom')?.alive).toBe(false);
    expect(res4a.players.find((p) => p.playerId === 'GuardTom')?.deathCause).toBe('WächterOpfer');

    const log4b = setupBasePlayers({
      GuardTom: ['Guard'],
      Sabrina: ['Hexe'],
      Paulina: ['Dorfbewohner'],
    });
    addPhase(log4b, 1, 'Night');
    addAction(
      log4b,
      1,
      'Night',
      'guard_protect',
      'GuardTom',
      [eff('GuardSchutz'), { kind: 'move', subject: 'self', toLocation: true }],
      ['Paulina'],
    );
    addAction(log4b, 1, 'Night', 'witch_poison', 'Sabrina', [eff('Gifttrank')], ['Paulina']);
    addPhase(log4b, 1, 'Dawn');
    const res4b = evaluateLog(log4b, ir);
    expect(res4b.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(res4b.players.find((p) => p.playerId === 'GuardTom')?.alive).toBe(false);

    // 4c: Guard on drugs gains GuardExtraLeben -> survives guardian sacrifice, consumed! Dies on Lynch!
    const log4c = setupBasePlayers({
      Dealer: ['Drogendealer'],
      GuardTom: ['Guard'],
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log4c, 1, 'Night');
    addAction(log4c, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['GuardTom']);
    addAction(
      log4c,
      1,
      'Night',
      'guard_protect',
      'GuardTom',
      [eff('GuardSchutz'), { kind: 'move', subject: 'self', toLocation: true }],
      ['Paulina'],
    );
    addAction(log4c, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Paulina']);
    addPhase(log4c, 1, 'Dawn');

    const dawn4c = evaluateLog(log4c, ir);
    expect(dawn4c.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    expect(dawn4c.players.find((p) => p.playerId === 'GuardTom')?.alive).toBe(true);
    // Consumed once used!
    expect(dawn4c.players.find((p) => p.playerId === 'GuardTom')?.buffs).toEqual([]);

    addPhase(log4c, 1, 'Day');
    addPhase(log4c, 1, 'Vote');
    log4c.push({
      id: `f_${log4c.length + 1}`,
      seq: log4c.length + 1,
      kind: 'Lynched',
      at: { day: 1, stage: 'Vote' },
      targetId: 'GuardTom',
    });
    const vote4c = evaluateLog(log4c, ir);
    expect(vote4c.players.find((p) => p.playerId === 'GuardTom')?.alive).toBe(false);
  });

  it('5. Zuhälter (generic rel worker) designates, moves immediately, freely moves D -> E on drugs, and re-designates if she dies', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Zoe: ['Zuhälter'],
      Worker: ['Dorfbewohner'],
      Host: ['Dorfbewohner'],
      Guest: ['Dorfbewohner'],
      HostE: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Zoe']);

    let prompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(prompts.map((p) => p.promptId)).toContain('pimp_designate');
    expect(prompts.map((p) => p.promptId)).not.toContain('pimp_move');

    addAction(
      log,
      1,
      'Night',
      'pimp_designate',
      'Zoe',
      [{ kind: 'link', rel: 'worker', mode: 'directed' }],
      ['Worker'],
    );

    prompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(prompts.map((p) => p.promptId)).toContain('pimp_move');
    expect(prompts.map((p) => p.promptId)).not.toContain('pimp_designate');

    addAction(
      log,
      1,
      'Night',
      'pimp_move',
      'Zoe',
      [{ kind: 'move', subject: { rel: 'worker' } }],
      ['Host'],
    );
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Host']);

    const nPrompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    const moveTargetPrompt = nPrompts.find((p) => p.promptId === 'on_drug:Zuhälter:1');
    expect(moveTargetPrompt).toBeDefined();
    expect(moveTargetPrompt?.subjectPlayerId).toBeUndefined();
    expect(moveTargetPrompt?.prompt.select).toEqual({ min: 2, max: 2, pool: 'alive' });

    // Free move: Worker -> Host AND independently Guest -> HostE!
    const separateHouseLog = [...log];
    addAction(
      separateHouseLog,
      1,
      'Night',
      'on_drug:Zuhälter:1',
      'Zoe',
      [{ kind: 'move', subject: 'target' }],
      ['Guest', 'HostE'],
      'Move(target)',
    );
    const liveSep = evaluateLog(separateHouseLog, ir);
    expect(liveSep.players.find((p) => p.playerId === 'Worker')?.inHouseId).toBe('Host');
    expect(liveSep.players.find((p) => p.playerId === 'Guest')?.inHouseId).toBe('HostE');
    const freeEdge = liveSep.edges.find((e) => e.effectType === 'Move(target)');
    expect(freeEdge?.subjectPlayerId).toBe('Guest');
    expect(freeEdge?.toTargetIds).toEqual(['HostE']);

    addPhase(separateHouseLog, 1, 'Dawn');
    const sepDawn = evaluateLog(separateHouseLog, ir);
    expect(sepDawn.players.find((p) => p.playerId === 'Host')?.alive).toBe(false);
    expect(sepDawn.players.find((p) => p.playerId === 'Worker')?.alive).toBe(false);
    expect(sepDawn.players.find((p) => p.playerId === 'Guest')?.alive).toBe(true);
    expect(sepDawn.players.find((p) => p.playerId === 'HostE')?.alive).toBe(true);

    // Can ALSO choose Host (same house as Worker) -> Worker, Guest & Host share the same house
    addAction(
      log,
      1,
      'Night',
      'on_drug:Zuhälter:1',
      'Zoe',
      [{ kind: 'move', subject: 'target' }],
      ['Guest', 'Host'],
    );
    addPhase(log, 1, 'Dawn');

    const dawnRes = evaluateLog(log, ir);
    expect(dawnRes.players.find((p) => p.playerId === 'Host')?.alive).toBe(false);
    expect(dawnRes.players.find((p) => p.playerId === 'Worker')?.alive).toBe(false);
    expect(dawnRes.players.find((p) => p.playerId === 'Guest')?.alive).toBe(false);

    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'Nightfall');
    addPhase(log, 2, 'Night');
    const n2Prompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(n2Prompts.map((p) => p.promptId)).toContain('pimp_designate');
  });

  it('6. Dorfmatratze Hausparty (on drugs) pulls occupied houses & ignores empty houses', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Sina: ['Dorfmatratze'],
      Lea: ['Dorfmatratze'],
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Sina']);
    addAction(log, 1, 'Night', 'visit_house', 'Lea', [{ kind: 'move', subject: 'self' }], ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Sina']);
    addAction(
      log,
      1,
      'Night',
      'on_drug:Dorfmatratze:1',
      'Sina',
      [{ kind: 'pull', anchor: 'self' }],
      ['Lea', 'Paulina'],
    );
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    expect(res.players.find((p) => p.playerId === 'Sina')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Lea')?.alive).toBe(false);
  });

  it('7. Gerber + Amor Kombi-Rolle: Gerber wins Day 1 (or Day 2 on drugs); Amor Trio chains', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      GA: ['Gerber', 'Amor'],
      P1: ['Dorfbewohner'],
      P2: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['GA']);
    addAction(
      log,
      1,
      'Night',
      'amor_link',
      'GA',
      [{ kind: 'link', rel: 'lover', mode: 'symmetric' }],
      ['GA', 'P1'],
    );
    addAction(
      log,
      1,
      'Night',
      'on_drug:Amor:1',
      'GA',
      [{ kind: 'link', rel: 'lover', mode: 'symmetric' }],
      ['P1', 'P2'],
    );
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    log.push({
      id: `f_${log.length + 1}`,
      seq: log.length + 1,
      kind: 'Lynched',
      at: { day: 1, stage: 'Vote' },
      targetId: 'GA',
    });

    const voteRes = evaluateLog(log, ir);
    expect(voteRes.players.find((p) => p.playerId === 'GA')?.alive).toBe(false);
    expect(voteRes.players.find((p) => p.playerId === 'P1')?.alive).toBe(false);
    expect(voteRes.players.find((p) => p.playerId === 'P2')?.alive).toBe(false);
    expect(voteRes.latestReport?.winAlerts.length).toBe(1);

    const logWithDrug = setupBasePlayers({
      Dealer: ['Drogendealer'],
      G: ['Gerber'],
      A: ['Dorfbewohner'],
    });
    addPhase(logWithDrug, 1, 'Night');
    addPhase(logWithDrug, 1, 'Dawn');
    addPhase(logWithDrug, 1, 'Day');
    addPhase(logWithDrug, 1, 'Vote');
    addPhase(logWithDrug, 1, 'Nightfall');
    addPhase(logWithDrug, 2, 'Night');
    addAction(logWithDrug, 2, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['G']);
    addPhase(logWithDrug, 2, 'Dawn');
    addPhase(logWithDrug, 2, 'Day');
    addPhase(logWithDrug, 2, 'Vote');
    logWithDrug.push({
      id: `f_${logWithDrug.length + 1}`,
      seq: logWithDrug.length + 1,
      kind: 'Lynched',
      at: { day: 2, stage: 'Vote' },
      targetId: 'G',
    });
    const resWithDrug = evaluateLog(logWithDrug, ir);
    expect(resWithDrug.latestReport?.winAlerts.length).toBe(1);
  });

  it('8. Inquisitor Day Brenn! via generic multi-emit [InquisitorLinse, InquisitorBrand] & VoteQuota=2', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Inq: ['Inquisitor'],
      Sabrina: ['Hexe'],
      A: ['Dorfbewohner'],
      B: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Inq']);
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');

    const dayRes = evaluateLog(log, ir);
    expect(dayRes.voteQuota).toBe(2);

    const dayPrompts = computePhasePrompts(log, ir, dayRes);
    expect(dayPrompts.map((p) => p.promptId)).toContain('inquisitor_burn');

    addAction(
      log,
      1,
      'Day',
      'inquisitor_burn',
      'Inq',
      [eff('InquisitorLinse'), eff('InquisitorBrand')],
      ['Sabrina'],
    );
    const afterBurn = evaluateLog(log, ir);
    expect(afterBurn.players.find((p) => p.playerId === 'Sabrina')?.alive).toBe(false);
    expect(afterBurn.players.find((p) => p.playerId === 'Sabrina')?.lastInspection?.signal).toBe('evil');
    expect(afterBurn.players.find((p) => p.playerId === 'Sabrina')?.lastInspection?.label).toContain('Hexe');
  });

  it('9. Prefix cache hit on append & DMOverride provenance', () => {
    const cache = createEvaluationCache();
    const log = setupBasePlayers({
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Paulina']);
    addPhase(log, 1, 'Dawn');

    const r1 = evaluateWithCache(log, ir, cache);
    expect(r1.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    const hitsBefore = cache.hits;
    evaluateWithCache(log, ir, cache);
    expect(cache.hits).toBeGreaterThan(hitsBefore);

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

    // Same cache reused across equal-length rule edits (Block -> Pierce) must NOT serve stale cache hit!
    const irBlock = loadBuiltinProgram(
      `ruleset vampire_block extends freiburg\nrule resolve(Vampirbiss, Heiltrank) => Block("Blockt")`,
    );
    const irPierce = loadBuiltinProgram(
      `ruleset vampire_block extends freiburg\nrule resolve(Vampirbiss, Heiltrank) => Pierce("Durchbricht")`,
    );
    const vampLog = setupBasePlayers({
      V1: ['Vampir'],
      H1: ['Hexe'],
      Opfer: ['Dorfbewohner'],
    });
    addPhase(vampLog, 1, 'Night');
    addAction(vampLog, 1, 'Night', 'vampire_pack_bite', 'V1', [eff('Vampirbiss')], ['Opfer']);
    addAction(vampLog, 1, 'Night', 'witch_heal', 'H1', [eff('Heiltrank')], ['Opfer']);
    addPhase(vampLog, 1, 'Dawn');
    addPhase(vampLog, 1, 'Day');
    addPhase(vampLog, 1, 'Vote');
    addPhase(vampLog, 1, 'Nightfall');

    const evalBlock = evaluateWithCache(vampLog, irBlock, cache);
    const evalPierce = evaluateWithCache(vampLog, irPierce, cache);
    expect(evalBlock.players.find((p) => p.playerId === 'Opfer')?.alive).toBe(true);
    expect(evalPierce.players.find((p) => p.playerId === 'Opfer')?.alive).toBe(false);
  });

  it('10. Linear 5-Step Pipeline writes zero duplicate InHouse nodes and causal spotlight isolates causality', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Zoe: ['Zuhälter'],
      Paulina: ['Gerber', 'Amor'],
      Lukas: ['Werwolf'],
      Esther: ['Seher'],
      Tom: ['Guard'],
      Sabrina: ['Hexe'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Lukas']);
    addAction(
      log,
      1,
      'Night',
      'pimp_designate',
      'Zoe',
      [{ kind: 'link', rel: 'worker', mode: 'directed' }],
      ['Paulina'],
    );
    addAction(
      log,
      1,
      'Night',
      'pimp_move',
      'Zoe',
      [{ kind: 'move', subject: { rel: 'worker' } }],
      ['Dealer'],
      'MoveWorker',
    );
    addAction(
      log,
      1,
      'Night',
      'guard_protect',
      'Tom',
      [eff('GuardSchutz'), { kind: 'move', subject: 'self', toLocation: true }],
      ['Sabrina'],
    );
    addAction(log, 1, 'Night', 'seer_check', 'Esther', [eff('SeherLinse')], ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Sabrina']);
    addAction(log, 1, 'Night', 'on_drug:Werwolf:1', 'Lukas', [eff('Wolfsbiss')], ['Dealer'], 'JunkieWolf');
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    expect(res.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Dealer')?.alive).toBe(false);

    const paulinaChain = sliceProvenanceForPlayer(res, 'Paulina');
    const inHouseNodes = paulinaChain.filter((n) => n.kind === 'InHouse');
    expect(inHouseNodes.length).toBe(1);
    expect(paulinaChain.some((n) => n.summary.includes('SeherLinse'))).toBe(false);
    expect(paulinaChain.some((n) => n.summary.includes('GuardSchutz'))).toBe(false);

    const spotlight = getCausalSpotlightForPlayer(res, 'Paulina');
    const pimpEdge = res.edges.find((e) => e.effectType === 'MoveWorker')!;
    const drugKillEdge = res.edges.find((e) => e.effectType === 'JunkieWolf')!;
    const seerEdge = res.edges.find((e) => e.effectType === 'SeherLinse')!;
    const guardEdge = res.edges.find((e) => e.effectType.includes('GuardSchutz'))!;

    expect(spotlight.edgeIds.has(pimpEdge.id)).toBe(true);
    expect(spotlight.edgeIds.has(drugKillEdge.id)).toBe(true);
    expect(spotlight.edgeIds.has(seerEdge.id)).toBe(false);
    expect(spotlight.edgeIds.has(guardEdge.id)).toBe(false);
  });

  it('11. Explicit Linear Night Order: Positions -> Attacks -> Defenses -> Poison -> Dawn', () => {
    const log = setupBasePlayers({
      Sabrina: ['Hexe'],
      Lukas: ['Werwolf'],
      Paulina: ['Dorfbewohner'],
      Tim: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'witch_heal', 'Sabrina', [eff('Heiltrank')], ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Paulina']);
    addAction(log, 1, 'Night', 'witch_poison', 'Sabrina', [eff('Gifttrank')], ['Tim']);
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    expect(res.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    expect(res.players.find((p) => p.playerId === 'Tim')?.alive).toBe(false);
  });

  it('12. Ephemeral night subphases & custom wakeOrder with UTF-8 role names', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Lukas: ['Werwolf'],
      Esther: ['Seher'],
      Tom: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Dealer']);
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'Nightfall');
    addPhase(log, 2, 'Night');

    const resNight2 = evaluateLog(log, ir);
    const promptsDefault = computePhasePrompts(log, ir, resNight2);
    expect(promptsDefault.find((p) => p.roleId === 'Drogendealer')?.isDeadBluff).toBe(true);

    const promptsOrdered = computePhasePrompts(log, ir, resNight2, {
      callDeadRoles: false,
      wakeOrder: ['Seher', 'Werwolf', 'Drogendealer'],
    });
    expect(promptsOrdered.some((p) => p.roleId === 'Drogendealer')).toBe(false);
    expect(promptsOrdered.map((p) => p.roleId)).toEqual(['Seher', 'Werwolf']);
  });

  it('13. Night-1 wake_order from .werwolf + reveal_only smart merge-skip for Gerber+Amor', () => {
    const sepLog = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Amelie: ['Amor'],
      Tom: ['Guard'],
      Sina: ['Dorfmatratze'],
      Zoe: ['Zuhälter'],
      V1: ['Vampir'],
      Lukas: ['Werwolf'],
      Willi: ['WeißerWolf'],
      Sabrina: ['Hexe'],
      Esther: ['Seher'],
      Gerd: ['Gerber'],
      Inq: ['Inquisitor'],
    });
    addPhase(sepLog, 1, 'Night');
    const sepPromptsN1 = computePhasePrompts(sepLog, ir, evaluateLog(sepLog, ir));
    expect(sepPromptsN1.map((p) => p.roleId)).toEqual([
      'Drogendealer',
      'Amor',
      'Guard',
      'Dorfmatratze',
      'Zuhälter',
      'Vampir',
      'Werwolf',
      'Hexe',
      'Hexe',
      'Seher',
      'Gerber',
      'Inquisitor',
    ]);
    expect(sepPromptsN1.find((p) => p.roleId === 'Gerber')?.isRevealOnly).toBe(true);

    const mergedLog = setupBasePlayers({
      Paulina: ['Gerber', 'Amor'],
      Inq: ['Inquisitor'],
      Esther: ['Seher'],
    });
    addPhase(mergedLog, 1, 'Night');
    const mergedPrompts = computePhasePrompts(mergedLog, ir, evaluateLog(mergedLog, ir));
    expect(mergedPrompts.some((p) => p.roleId === 'Gerber')).toBe(false);
    expect(mergedPrompts.some((p) => p.roleId === 'Inquisitor')).toBe(true);
    expect(mergedPrompts.find((p) => p.roleId === 'Amor')?.dmHintText).toContain('Gerber');
  });

  it('14. Prinz survives first Lynch, reveals and consumes PrinzSchutz; dies on second Lynch or non-Lynch lethal', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Inq: ['Inquisitor'],
      Prinz: ['Prinz'],
      Wolf: ['Werwolf'],
      A: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Inq']);
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');

    log.push({
      id: `f_${log.length + 1}`,
      seq: log.length + 1,
      kind: 'Lynched',
      at: { day: 1, stage: 'Vote' },
      targetId: 'Prinz',
    });
    const afterFirst = evaluateLog(log, ir);
    const p1 = afterFirst.players.find((p) => p.playerId === 'Prinz');
    expect(p1?.alive).toBe(true);
    expect(p1?.tags).toContain('Prinz-enthüllt');
    expect(afterFirst.lynchesUsedToday).toBe(1);
    expect(afterFirst.latestReport?.deaths).toEqual([]);
    expect(afterFirst.latestReport?.saved.some((s) => s.playerId === 'Prinz')).toBe(true);
    expect(afterFirst.latestReport?.announcements.some((a) => a.text.includes('Prinz'))).toBe(true);

    log.push({
      id: `f_${log.length + 1}`,
      seq: log.length + 1,
      kind: 'Lynched',
      at: { day: 1, stage: 'Vote' },
      targetId: 'Prinz',
    });
    const afterSecond = evaluateLog(log, ir);
    const p2 = afterSecond.players.find((p) => p.playerId === 'Prinz');
    expect(p2?.alive).toBe(false);
    expect(p2?.deathCause).toBe('Lynch');
    expect(afterSecond.lynchesUsedToday).toBe(2);

    // Non-Lynch kills an unrevealed Prinz
    const wolfLog = setupBasePlayers({ Prinz: ['Prinz'], Wolf: ['Werwolf'] });
    addPhase(wolfLog, 1, 'Night');
    addAction(wolfLog, 1, 'Night', 'pack_hunt', 'Wolf', [eff('Wolfsbiss')], ['Prinz']);
    addPhase(wolfLog, 1, 'Dawn');
    expect(evaluateLog(wolfLog, ir).players.find((p) => p.playerId === 'Prinz')?.alive).toBe(false);
  });

  it('15. Zero-TS Reuse Stress Test: AlterMann (ConsumeAndBlock) & Silberpfeil cross-cutting pierce via pure .werwolf houserule', () => {
    const customWerwolf = `
ruleset stress_test extends freiburg

struct Silberpfeil <: NachtAngriff
struct AlterMannSchutz <: PassiveDefense

bind TargetMode(Silberpfeil) = ByHouse

rule resolve(Kill, AlterMannSchutz)        => Pierce("Schützt nur gegen NachtAngriff")
rule resolve(NachtAngriff, AlterMannSchutz) => ConsumeAndBlock("Alter Mann überlebt ersten Nacht-Angriff")

// Cross-cutting Multiple Dispatch: Silberpfeil durchschlägt VampirImmunität und GuardSchutz (Heiltrank aus core blockt weiterhin!)
rule resolve(Silberpfeil, VampirImmunität) => Pierce("Silberpfeil durchbohrt Vampir-Immunität")
rule resolve(Silberpfeil, GuardSchutz)     => Pierce("Silberpfeil durchbohrt Guard-Schutz direkt")

role AlterMann joins Village {
  icon: "👴"
  color: "#94a3b8"
  intrinsic_defense: AlterMannSchutz
}

role Schütze joins Village {
  icon: "🎯"
  color: "#f97316"

  prompt shoot_silver {
    label: "Silberpfeil abfeuern"
    scope: self
    at: night(35)
    select: 0..1 from alive where !self
    cadence: once
    emit: [Silberpfeil]
  }
}
`;
    const customIr = loadBuiltinProgram(customWerwolf);
    expect(customIr.errors).toEqual([]);
    expect(customIr.ambiguities).toEqual([]);

    const log = setupBasePlayers({
      Opa: ['AlterMann'],
      Wolf: ['Werwolf'],
      JägerX: ['Schütze'],
      Vamp: ['Vampir'],
      GuardTom: ['Guard'],
      Sabrina: ['Hexe'],
      Gerettet: ['Dorfbewohner'],
    });

    // Night 1: Wolf attacks AlterMann -> blocked & consumed; Schütze shoots Vampir -> Vampir dies despite VampirImmunität!
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'pack_hunt', 'Wolf', [eff('Wolfsbiss')], ['Opa']);
    addAction(log, 1, 'Night', 'shoot_silver', 'JägerX', [eff('Silberpfeil')], ['Vamp']);
    addPhase(log, 1, 'Dawn');

    const d1 = evaluateLog(log, customIr);
    expect(d1.players.find((p) => p.playerId === 'Opa')?.alive).toBe(true);
    expect(d1.players.find((p) => p.playerId === 'Vamp')?.alive).toBe(false);

    // Night 2: Wolf attacks AlterMann again -> AlterMannSchutz was consumed, so Opa dies!
    // Meanwhile Silberpfeil on Gerettet with Heiltrank -> Heiltrank (core rule on NachtAngriff) STILL blocks Silberpfeil!
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'Nightfall');
    addPhase(log, 2, 'Night');
    addAction(log, 2, 'Night', 'pack_hunt', 'Wolf', [eff('Wolfsbiss')], ['Opa']);
    addAction(log, 2, 'Night', 'shoot_silver', 'JägerX', [eff('Silberpfeil')], ['Gerettet']);
    addAction(log, 2, 'Night', 'witch_heal', 'Sabrina', [eff('Heiltrank')], ['Gerettet']);
    addPhase(log, 2, 'Dawn');

    const d2 = evaluateLog(log, customIr);
    expect(d2.players.find((p) => p.playerId === 'Opa')?.alive).toBe(false);
    expect(d2.players.find((p) => p.playerId === 'Gerettet')?.alive).toBe(true);
  });

  it('16. Hexe pending(WolfAngriff) targets attacked house V when visitor D (Dorfmatratze) sleeps at immune Vampir V, plus group/visit edge metadata', () => {
    const log = setupBasePlayers({
      D: ['Dorfmatratze'],
      V: ['Vampir'],
      W1: ['Werwolf'],
      W2: ['Werwolf'],
      H: ['Hexe'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'visit_house', 'D', [{ kind: 'move', subject: 'self' }], ['V']);
    addAction(log, 1, 'Night', 'pack_hunt', 'W1', [eff('Wolfsbiss')], ['V']);

    const nightRes = evaluateLog(log, ir);
    const visitEdge = nightRes.edges.find((e) => e.category === 'visit')!;
    expect(visitEdge.subjectPlayerId).toBe('D');
    const packEdge = nightRes.edges.find((e) => e.category === 'attack')!;
    expect(packEdge.isGroupScope).toBe(true);
    expect(packEdge.groupIcon).toBe('🐺');

    const prompts = computePhasePrompts(log, ir, nightRes);
    const healPrompt = prompts.find((p) => p.promptId === 'witch_heal')!;
    expect(healPrompt.allowedTargetIds).toEqual(['V']);
    expect(healPrompt.dmHintText).toContain('Haus V');

    // Healing house V saves visitor D!
    addAction(log, 1, 'Night', 'witch_heal', 'H', [eff('Heiltrank')], ['V']);
    addPhase(log, 1, 'Dawn');
    const dawnRes = evaluateLog(log, ir);
    expect(dawnRes.players.find((p) => p.playerId === 'D')?.alive).toBe(true);
    expect(dawnRes.players.find((p) => p.playerId === 'V')?.alive).toBe(true);
  });

  it('17. Custom .werwolf faction Kult + RevealRole Seher + dynamic Faction HUD with zero TS hardcoding', () => {
    const customWerwolf = `
ruleset kult_test extends freiburg

struct KultFluch <: NachtAngriff
struct AuraKult  <: AuraBöse
bind TargetMode(KultFluch) = ByHouse

struct SeherLinse <: RevealInfo

faction Kult {
  label: "Kult"
  icon: "🕯️"
  color: "#a855f7"
  aura: AuraKult

  prompt {
    label: "Kult wählt ein Opfer"
    at: night(45)
    select: 1..1 from alive where !has(Group.Kult)
    cadence: every(1)
    emit: [KultFluch]
  }
}

role Kultist joins Kult {}

wake_order {
  active: [Kultist, Werwolf, WeißerWolf, Seher]
  reveal_only: [Gerber]
}
`;
    const customIr = loadBuiltinProgram(customWerwolf);
    expect(customIr.errors).toEqual([]);
    expect(customIr.ambiguities).toEqual([]);

    const log = setupBasePlayers({
      K1: ['Kultist'],
      W1: ['Werwolf'],
      WW: ['WeißerWolf'],
      S1: ['Seher'],
      G1: ['Gerber'],
      D1: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'Kult#1', 'K1', [eff('KultFluch')], ['D1']);
    addAction(log, 1, 'Night', 'seer_check', 'S1', [eff('SeherLinse')], ['K1']);

    const nightRes = evaluateLog(log, customIr);

    // Pack attack badge pulls icon & color from faction Kult automatically
    const kultEdge = nightRes.edges.find((e) => e.effectType === 'KultFluch')!;
    expect(kultEdge.isGroupScope).toBe(true);
    expect(kultEdge.groupIcon).toBe('🕯️');
    expect(kultEdge.groupColor).toBe('#a855f7');

    // RevealRole dispatch reveals exact role on SeherLinse + AuraKult <: AuraBöse
    const inspectedK1 = nightRes.players.find((p) => p.playerId === 'K1')!;
    expect(inspectedK1.lastInspection?.signal).toBe('reveal');
    expect(inspectedK1.lastInspection?.label).toBe('🕯️ Kultist');

    // Alive Faction HUD renders Kultist (Kult), Werwolf (Wölfe), Seher+Gerber+Dorf (Dorf=3), WeißerWolf (solo icon)
    const hud = computeAliveFactionSummary(customIr, nightRes.players);
    expect(hud).toEqual([
      { icon: '🐺', label: 'Wölfe', count: 1 },
      { icon: '🕯️', label: 'Kult', count: 1 },
      { icon: '🏘️', label: 'Dorf', count: 3 },
      { icon: '🐺‍❄️', label: 'WeißerWolf', count: 1 },
    ]);
  });

  it('18. Enforces forced > self move priority regardless of wake order & lets Liebeskummer pierce GuardExtraLeben', () => {
    // Forced Move(worker) logged BEFORE voluntary Move(self) -> forced still wins!
    const moveLog = setupBasePlayers({
      Zoe: ['Zuhälter'],
      Sina: ['Dorfmatratze'],
      HostA: ['Dorfbewohner'],
      HostB: ['Dorfbewohner'],
    });
    addPhase(moveLog, 1, 'Night');
    addAction(
      moveLog,
      1,
      'Night',
      'pimp_designate',
      'Zoe',
      [{ kind: 'link', rel: 'worker', mode: 'directed' }],
      ['Sina'],
    );
    addAction(
      moveLog,
      1,
      'Night',
      'pimp_move',
      'Zoe',
      [{ kind: 'move', subject: { rel: 'worker' } }],
      ['HostA'],
    );
    addAction(moveLog, 1, 'Night', 'visit_house', 'Sina', [{ kind: 'move', subject: 'self' }], ['HostB']);
    addPhase(moveLog, 1, 'Dawn');

    const moveRes = evaluateLog(moveLog, ir);
    expect(moveRes.players.find((p) => p.playerId === 'Sina')?.inHouseId).toBe('HostA');

    // Guard on drugs gets GuardExtraLeben, which blocks WächterOpfer ONLY — NOT Liebeskummer!
    const loveLog = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Amor: ['Amor'],
      GuardTom: ['Guard'],
      LoverB: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(loveLog, 1, 'Night');
    addAction(loveLog, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['GuardTom']);
    addAction(
      loveLog,
      1,
      'Night',
      'amor_link',
      'Amor',
      [{ kind: 'link', rel: 'lover', mode: 'symmetric' }],
      ['GuardTom', 'LoverB'],
    );
    addAction(loveLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['LoverB']);
    addPhase(loveLog, 1, 'Dawn');

    const loveRes = evaluateLog(loveLog, ir);
    expect(loveRes.players.find((p) => p.playerId === 'LoverB')?.alive).toBe(false);
    expect(loveRes.players.find((p) => p.playerId === 'GuardTom')?.alive).toBe(false);
    expect(loveRes.players.find((p) => p.playerId === 'GuardTom')?.deathCause).toBe('Liebeskummer');

    // Dorfmatratze visits A, Zuhälter forces her to B, Dorfmatratze on drugs takes Partner C
    // -> forced > self places Matratze in B, and Pull(self) brings Partner C along into B!
    const escortLog = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Zoe: ['Zuhälter'],
      Sina: ['Dorfmatratze'],
      HostA: ['Dorfbewohner'],
      HostB: ['Dorfbewohner'],
      PartnerC: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(escortLog, 1, 'Night');
    addAction(escortLog, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Sina']);
    addAction(
      escortLog,
      1,
      'Night',
      'visit_house',
      'Sina',
      [{ kind: 'move', subject: 'self' }],
      ['HostA'],
    );
    addAction(
      escortLog,
      1,
      'Night',
      'pimp_designate',
      'Zoe',
      [{ kind: 'link', rel: 'worker', mode: 'directed' }],
      ['Sina'],
    );
    addAction(
      escortLog,
      1,
      'Night',
      'pimp_move',
      'Zoe',
      [{ kind: 'move', subject: { rel: 'worker' } }],
      ['HostB'],
    );
    addAction(
      escortLog,
      1,
      'Night',
      'on_drug:Dorfmatratze:1',
      'Sina',
      [{ kind: 'pull', anchor: 'self' }],
      ['PartnerC'],
    );
    addAction(escortLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['HostB']);
    addPhase(escortLog, 1, 'Dawn');

    const escortRes = evaluateLog(escortLog, ir);
    expect(escortRes.players.find((p) => p.playerId === 'Sina')?.inHouseId).toBe('HostB');
    expect(escortRes.players.find((p) => p.playerId === 'PartnerC')?.inHouseId).toBe('HostB');
    expect(escortRes.players.find((p) => p.playerId === 'HostA')?.alive).toBe(true);
    expect(escortRes.players.find((p) => p.playerId === 'HostB')?.alive).toBe(false);
    expect(escortRes.players.find((p) => p.playerId === 'Sina')?.alive).toBe(false);
    expect(escortRes.players.find((p) => p.playerId === 'PartnerC')?.alive).toBe(false);
  });

  it('19. Dorfmatratze Pull(self) pulls Ward + Guard together, while Zuhälter Move(target) freely separates Guard/others & outranks Dorfmatratze', () => {
    const guardMove = { kind: 'move', subject: 'self', toLocation: true } as const;

    // 19a: Dorfmatratze Pull(self) takes Ward's entire house (including GuardTom inside!) to Matratze -> Guard protects Matratze's house!
    const housePullLog = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Matratze: ['Dorfmatratze'],
      Ward: ['Dorfbewohner'],
      GuardTom: ['Guard'],
      Lukas: ['Werwolf'],
    });
    addPhase(housePullLog, 1, 'Night');
    addAction(housePullLog, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Matratze']);
    addAction(housePullLog, 1, 'Night', 'guard_protect', 'GuardTom', [eff('GuardSchutz'), guardMove], ['Ward']);
    addAction(
      housePullLog,
      1,
      'Night',
      'on_drug:Dorfmatratze:1',
      'Matratze',
      [{ kind: 'pull', anchor: 'self' }],
      ['Ward'],
    );
    addAction(housePullLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Matratze']);
    addPhase(housePullLog, 1, 'Dawn');

    const resA = evaluateLog(housePullLog, ir);
    expect(resA.players.find((p) => p.playerId === 'Ward')?.inHouseId).toBe('Matratze');
    expect(resA.players.find((p) => p.playerId === 'GuardTom')?.inHouseId).toBe('Matratze');
    expect(resA.players.find((p) => p.playerId === 'Matratze')?.alive).toBe(true);
    expect(resA.players.find((p) => p.playerId === 'Ward')?.alive).toBe(true);
    expect(resA.players.find((p) => p.playerId === 'GuardTom')?.deathCause).toBe('WächterOpfer');

    // 19b: Zuhälter Move(target) sends GuardTom freely to HostE (separate from Worker in HostB):
    // forced > self overrides Guard's Move(self, location)! Ward is left alone in Ward and dies;
    // GuardTom stays in HostE and protects HostE (while Worker stays safely in HostB)!
    const playerMoveLog = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Zoe: ['Zuhälter'],
      Worker: ['Dorfbewohner'],
      HostB: ['Dorfbewohner'],
      HostE: ['Dorfbewohner'],
      Ward: ['Dorfbewohner'],
      GuardTom: ['Guard'],
      Lukas: ['Werwolf'],
    });
    addPhase(playerMoveLog, 1, 'Night');
    addAction(playerMoveLog, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Lukas']);
    addAction(playerMoveLog, 1, 'Night', 'guard_protect', 'GuardTom', [eff('GuardSchutz'), guardMove], ['Ward']);
    addAction(
      playerMoveLog,
      1,
      'Night',
      'pimp_designate',
      'Zoe',
      [{ kind: 'link', rel: 'worker', mode: 'directed' }],
      ['Worker'],
    );
    addAction(
      playerMoveLog,
      1,
      'Night',
      'pimp_move',
      'Zoe',
      [{ kind: 'move', subject: { rel: 'worker' } }],
      ['HostB'],
    );
    addAction(
      playerMoveLog,
      1,
      'Night',
      'on_drug:Zuhälter:1',
      'Zoe',
      [{ kind: 'move', subject: 'target' }],
      ['GuardTom', 'HostE'],
    );
    addAction(playerMoveLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['Ward']);
    addAction(playerMoveLog, 1, 'Night', 'on_drug:Werwolf:1', 'Lukas', [eff('Wolfsbiss')], ['HostE']);
    addPhase(playerMoveLog, 1, 'Dawn');

    const resB = evaluateLog(playerMoveLog, ir);
    expect(resB.players.find((p) => p.playerId === 'Worker')?.inHouseId).toBe('HostB');
    expect(resB.players.find((p) => p.playerId === 'Ward')?.inHouseId).toBe('Ward');
    expect(resB.players.find((p) => p.playerId === 'GuardTom')?.inHouseId).toBe('HostE');
    expect(resB.players.find((p) => p.playerId === 'Ward')?.alive).toBe(false);
    expect(resB.players.find((p) => p.playerId === 'Ward')?.deathCause).toBe('Wolfsbiss');
    expect(resB.players.find((p) => p.playerId === 'HostB')?.alive).toBe(true);
    expect(resB.players.find((p) => p.playerId === 'Worker')?.alive).toBe(true);
    expect(resB.players.find((p) => p.playerId === 'HostE')?.alive).toBe(true);
    expect(resB.players.find((p) => p.playerId === 'GuardTom')?.deathCause).toBe('WächterOpfer');

    // 19c: Zuhälter Move(target) also outranks Dorfmatratze (forced > self even when she chooses A,
    // and Ward moved out to HostE in step 1a cannot be pulled from empty Ward house in step 1b)
    const vsDmLog = setupBasePlayers({
      Zoe: ['Zuhälter'],
      Matratze: ['Dorfmatratze'],
      Ward: ['Dorfbewohner'],
      HostA: ['Dorfbewohner'],
      HostE: ['Dorfbewohner'],
    });
    addPhase(vsDmLog, 1, 'Night');
    addAction(vsDmLog, 1, 'Night', 'visit_house', 'Matratze', [{ kind: 'move', subject: 'self' }], ['HostA']);
    addAction(
      vsDmLog,
      1,
      'Night',
      'on_drug:Dorfmatratze:1',
      'Matratze',
      [{ kind: 'pull', anchor: 'self' }],
      ['Ward'],
    );
    addAction(
      vsDmLog,
      1,
      'Night',
      'on_drug:Zuhälter:1',
      'Zoe',
      [{ kind: 'move', subject: 'target' }],
      ['Ward', 'HostE'],
    );
    addAction(
      vsDmLog,
      1,
      'Night',
      'on_drug:Zuhälter:1',
      'Zoe',
      [{ kind: 'move', subject: 'target' }],
      ['Matratze', 'HostE'],
    );
    const resC = evaluateLog(vsDmLog, ir);
    expect(resC.players.find((p) => p.playerId === 'Ward')?.inHouseId).toBe('HostE');
    expect(resC.players.find((p) => p.playerId === 'Matratze')?.inHouseId).toBe('HostE');
    expect(resC.players.find((p) => p.playerId === 'HostA')?.guestsInOwnHouse).toEqual([]);
  });

  it('20. Hexe sees attacked house even when Dorfmatratze is away, Guard protects it, or Vampir is immune (and NOT empty otherwise)', () => {
    const moveSelf: EmitSpec = { kind: 'move', subject: 'self' };

    // 20a: Dorfmatratze D visits B, Wolves attack D (empty house) -> Hexe sees Haus D!
    const emptyLog = setupBasePlayers({
      D: ['Dorfmatratze'],
      B: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
      Hexe: ['Hexe'],
    });
    addPhase(emptyLog, 1, 'Night');
    addAction(emptyLog, 1, 'Night', 'visit_house', 'D', [moveSelf], ['B']);
    addAction(emptyLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['D']);

    const emptyPrompts = computePhasePrompts(emptyLog, ir, evaluateLog(emptyLog, ir));
    const witchEmpty = emptyPrompts.find((p) => p.promptId === 'witch_heal')!;
    expect(witchEmpty.allowedTargetIds).toEqual(['D']);
    expect(witchEmpty.speculativeVictims).toEqual(['D']);
    expect(witchEmpty.dmHintText).toBe('Wolfsopfer-Haus: Haus D');

    // 20b: Dorfmatratze D visits V (Vampir), Wolves attack V (immune + D survives in Dawn unless Nightfall) -> Hexe sees Haus V, NOT D!
    const vampLog = setupBasePlayers({
      D: ['Dorfmatratze'],
      V: ['Vampir'],
      Lukas: ['Werwolf'],
      Hexe: ['Hexe'],
    });
    addPhase(vampLog, 1, 'Night');
    addAction(vampLog, 1, 'Night', 'visit_house', 'D', [moveSelf], ['V']);
    addAction(vampLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['V']);

    const vampPrompts = computePhasePrompts(vampLog, ir, evaluateLog(vampLog, ir));
    const witchVamp = vampPrompts.find((p) => p.promptId === 'witch_heal')!;
    expect(witchVamp.allowedTargetIds).toEqual(['V']);
    expect(witchVamp.speculativeVictims).toEqual(['V']);
    expect(witchVamp.dmHintText).toBe('Wolfsopfer-Haus: Haus V');

    // 20c: Guard protects A, Wolves attack A -> Hexe still sees Haus A!
    const guardLog = setupBasePlayers({
      G: ['Guard'],
      A: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
      Hexe: ['Hexe'],
    });
    addPhase(guardLog, 1, 'Night');
    addAction(
      guardLog,
      1,
      'Night',
      'guard_protect',
      'G',
      [eff('GuardSchutz'), { kind: 'move', subject: 'self', toLocation: true }],
      ['A'],
    );
    addAction(guardLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['A']);

    const guardPrompts = computePhasePrompts(guardLog, ir, evaluateLog(guardLog, ir));
    const witchGuard = guardPrompts.find((p) => p.promptId === 'witch_heal')!;
    expect(witchGuard.allowedTargetIds).toEqual(['A']);
    expect(witchGuard.speculativeVictims).toEqual(['A']);
    expect(witchGuard.dmHintText).toBe('Wolfsopfer-Haus: Haus A');

    // 20d: Wolves skip -> Hexe sees empty pending list and 'Aktuell kein Wolfsopfer.'
    const skipLog = setupBasePlayers({
      A: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
      Hexe: ['Hexe'],
    });
    addPhase(skipLog, 1, 'Night');
    skipLog.push({
      id: `f_${skipLog.length + 1}`,
      seq: skipLog.length + 1,
      kind: 'ActionLogged',
      at: { day: 1, stage: 'Night' },
      promptId: 'pack_hunt',
      actorId: 'Lukas',
      emits: [eff('Wolfsbiss')],
      effectType: 'Wolfsbiss',
      targetIds: [],
      skipped: true,
    });

    const skipPrompts = computePhasePrompts(skipLog, ir, evaluateLog(skipLog, ir));
    const witchSkip = skipPrompts.find((p) => p.promptId === 'witch_heal')!;
    expect(witchSkip.allowedTargetIds).toEqual([]);
    expect(witchSkip.speculativeVictims).toEqual([]);
    expect(witchSkip.dmHintText).toBe('Aktuell kein Wolfsopfer.');
  });

  it('21. On-the-fly Night & Dawn attack edges annotate blockedBy for Heiltrank, GuardSchutz & VampirImmunität, leaving piercing attacks unblocked', () => {
    // 21a: Unblocked Wolfsbiss -> blockedBy undefined; after Heiltrank -> live Night AND Dawn blockedBy Heiltrank!
    const healLog = setupBasePlayers({
      Lukas: ['Werwolf'],
      Hexe: ['Hexe'],
      A: ['Dorfbewohner'],
    });
    addPhase(healLog, 1, 'Night');
    addAction(healLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['A']);

    const nightUnblocked = evaluateLog(healLog, ir);
    expect(nightUnblocked.edges.find((e) => e.category === 'attack')?.blockedBy).toBeUndefined();

    addAction(healLog, 1, 'Night', 'witch_heal', 'Hexe', [eff('Heiltrank')], ['A']);
    const nightHealed = evaluateLog(healLog, ir);
    expect(nightHealed.edges.find((e) => e.category === 'attack')?.blockedBy).toMatchObject({
      defenseType: 'Heiltrank',
      sourcePlayerId: 'Hexe',
      icon: '🧪',
    });

    addPhase(healLog, 1, 'Dawn');
    const dawnHealed = evaluateLog(healLog, ir);
    expect(dawnHealed.edges.find((e) => e.category === 'attack')?.blockedBy).toMatchObject({
      defenseType: 'Heiltrank',
      sourcePlayerId: 'Hexe',
      icon: '🧪',
    });

    // 21b: GuardSchutz blocks Wolfsbiss (SacrificeDefender -> blockedBy GuardSchutz), but Gifttrank pierces GuardSchutz (CollateralDefender -> blockedBy undefined)!
    const guardLog = setupBasePlayers({
      G: ['Guard'],
      Lukas: ['Werwolf'],
      Hexe: ['Hexe'],
      A: ['Dorfbewohner'],
    });
    addPhase(guardLog, 1, 'Night');
    addAction(
      guardLog,
      1,
      'Night',
      'guard_protect',
      'G',
      [eff('GuardSchutz'), { kind: 'move', subject: 'self', toLocation: true }],
      ['A'],
    );
    addAction(guardLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['A']);

    const nightGuard = evaluateLog(guardLog, ir);
    expect(nightGuard.edges.find((e) => e.category === 'attack')?.blockedBy).toMatchObject({
      defenseType: 'GuardSchutz',
      sourcePlayerId: 'G',
      icon: '🛡️',
    });

    addAction(guardLog, 1, 'Night', 'witch_poison', 'Hexe', [eff('Gifttrank')], ['A']);
    const nightPoison = evaluateLog(guardLog, ir);
    const poisonEdge = nightPoison.edges.find((e) => e.effectType === 'Gifttrank');
    expect(poisonEdge?.blockedBy).toBeUndefined();

    // 21c: Lone Vampir -> VampirImmunität blocks Wolfsbiss; Vampir + visiting Dorfmatratze -> NOT blocked (Dorfmatratze still dies unless Hexe heals)!
    const vampSoloLog = setupBasePlayers({
      Lukas: ['Werwolf'],
      V: ['Vampir'],
      D: ['Dorfmatratze'],
      Hexe: ['Hexe'],
    });
    addPhase(vampSoloLog, 1, 'Night');
    addAction(vampSoloLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['V']);
    expect(evaluateLog(vampSoloLog, ir).edges.find((e) => e.category === 'attack')?.blockedBy).toMatchObject({
      defenseType: 'VampirImmunität',
      sourcePlayerId: 'V',
      icon: '🧛',
    });

    // Dorfmatratze visits V -> attack now pierces V's house (kills D), so blockedBy clears until Hexe heals V!
    const vampVisitedLog: GroundFact[] = [
      ...vampSoloLog.slice(0, vampSoloLog.length - 1),
      {
        id: 'f_visit',
        seq: vampSoloLog.length,
        kind: 'ActionLogged',
        at: { day: 1, stage: 'Night' },
        promptId: 'visit_house',
        actorId: 'D',
        emits: [{ kind: 'move', subject: 'self' }],
        effectType: 'Move(self)',
        targetIds: ['V'],
      },
      {
        ...vampSoloLog[vampSoloLog.length - 1]!,
        seq: vampSoloLog.length + 1,
      },
    ];
    expect(
      evaluateLog(vampVisitedLog, ir).edges.find((e) => e.category === 'attack')?.blockedBy,
    ).toBeUndefined();

    addAction(vampVisitedLog, 1, 'Night', 'witch_heal', 'Hexe', [eff('Heiltrank')], ['V']);
    expect(
      evaluateLog(vampVisitedLog, ir).edges.find((e) => e.category === 'attack')?.blockedBy,
    ).toMatchObject({
      defenseType: 'Heiltrank',
      sourcePlayerId: 'Hexe',
      icon: '🧪',
    });

    // 21d: Active Heiltrank takes priority over passive VampirImmunität on a lone Vampir (live Night + Dawn),
    // and protectedBy clears once Day 1 is reached!
    const activeBeatsPassiveLog = [...vampSoloLog];
    addAction(activeBeatsPassiveLog, 1, 'Night', 'witch_heal', 'Hexe', [eff('Heiltrank')], ['V']);
    const nightHealVamp = evaluateLog(activeBeatsPassiveLog, ir);
    expect(nightHealVamp.edges.find((e) => e.category === 'attack')?.blockedBy).toMatchObject({
      defenseType: 'Heiltrank',
      sourcePlayerId: 'Hexe',
      icon: '🧪',
    });

    addPhase(activeBeatsPassiveLog, 1, 'Dawn');
    const dawnHealVamp = evaluateLog(activeBeatsPassiveLog, ir);
    expect(dawnHealVamp.edges.find((e) => e.category === 'attack')?.blockedBy).toMatchObject({
      defenseType: 'Heiltrank',
      sourcePlayerId: 'Hexe',
      icon: '🧪',
    });
    expect(dawnHealVamp.players.find((p) => p.playerId === 'V')?.protectedBy).toBe('Heiltrank');

    addPhase(activeBeatsPassiveLog, 1, 'Day');
    const dayHealVamp = evaluateLog(activeBeatsPassiveLog, ir);
    expect(dayHealVamp.players.find((p) => p.playerId === 'V')?.protectedBy).toBeUndefined();

    // 21e: Guard moves into Vampir's house to protect it -> Guard himself is inside V's house, so active GuardSchutz
    // absorbs the Wolfsbiss there (blockedBy: GuardSchutz 🛡️) and sacrifices Guard (WächterOpfer) while V stays alive!
    const vampGuardLog = setupBasePlayers({
      Lukas: ['Werwolf'],
      G: ['Guard'],
      V: ['Vampir'],
    });
    addPhase(vampGuardLog, 1, 'Night');
    addAction(
      vampGuardLog,
      1,
      'Night',
      'guard_protect',
      'G',
      [eff('GuardSchutz'), { kind: 'move', subject: 'self', toLocation: true }],
      ['V'],
    );
    addAction(vampGuardLog, 1, 'Night', 'pack_hunt', 'Lukas', [eff('Wolfsbiss')], ['V']);
    expect(evaluateLog(vampGuardLog, ir).edges.find((e) => e.category === 'attack')?.blockedBy).toMatchObject({
      defenseType: 'GuardSchutz',
      sourcePlayerId: 'G',
      icon: '🛡️',
    });
    addPhase(vampGuardLog, 1, 'Dawn');
    const dawnVampGuard = evaluateLog(vampGuardLog, ir);
    expect(dawnVampGuard.players.find((p) => p.playerId === 'G')?.alive).toBe(false);
    expect(dawnVampGuard.players.find((p) => p.playerId === 'G')?.deathCause).toBe('WächterOpfer');
    expect(dawnVampGuard.players.find((p) => p.playerId === 'V')?.alive).toBe(true);
  });

  it('22. Regular Seher always auto-aims ByPlayer while drugged Seher scans ByHouse (all occupants revealed, empty house = none)', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      D: ['Dorfmatratze'],
      G: ['Guard'],
      A: ['Werwolf'],
      Seher: ['Seher'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', [{ kind: 'drug' }], ['Seher']);
    addAction(
      log,
      1,
      'Night',
      'guard_protect',
      'G',
      [eff('GuardSchutz'), { kind: 'move', subject: 'self', toLocation: true }],
      ['A'],
    );
    addAction(log, 1, 'Night', 'visit_house', 'D', [{ kind: 'move', subject: 'self' }], ['A']);
    addAction(log, 1, 'Night', 'pack_hunt', 'A', [eff('Wolfsbiss')], ['Dealer']);

    // Regular Seher scans D while D is away at A -> ByPlayer still inspects D directly!
    addAction(log, 1, 'Night', 'seer_check', 'Seher', [eff('SeherLinse')], ['D']);
    const afterNormalSeer = evaluateLog(log, ir);
    expect(afterNormalSeer.players.find((p) => p.playerId === 'D')?.lastInspection?.signal).toBe('good');

    // Drugged Seher scans House A (occupants: A, G, D) -> ByHouse reveals ALL 3 occupants!
    const houseScanLog = [...log];
    addAction(houseScanLog, 1, 'Night', 'on_drug:Seher:1', 'Seher', [eff('SeherVollLinse')], ['A']);
    const afterHouseScan = evaluateLog(houseScanLog, ir);
    expect(afterHouseScan.players.find((p) => p.playerId === 'A')?.lastInspection?.signal).toBe('reveal');
    expect(afterHouseScan.players.find((p) => p.playerId === 'A')?.lastInspection?.label).toBe('🐺 Werwolf');
    expect(afterHouseScan.players.find((p) => p.playerId === 'G')?.lastInspection?.signal).toBe('reveal');
    expect(afterHouseScan.players.find((p) => p.playerId === 'G')?.lastInspection?.label).toBe('🛡️ Guard');
    expect(afterHouseScan.players.find((p) => p.playerId === 'D')?.lastInspection?.signal).toBe('reveal');
    expect(afterHouseScan.players.find((p) => p.playerId === 'D')?.lastInspection?.label).toBe('🛏️ Dorfmatratze');

    // Drugged Seher scans empty House G (G is away at A, and G had no prior ByPlayer inspection) -> 0 occupants inspected!
    const emptyScanLog = [...log];
    addAction(emptyScanLog, 1, 'Night', 'on_drug:Seher:1', 'Seher', [eff('SeherVollLinse')], ['G']);
    const afterEmptyScan = evaluateLog(emptyScanLog, ir);
    expect(afterEmptyScan.players.find((p) => p.playerId === 'G')?.lastInspection).toBeUndefined();
  });
});
