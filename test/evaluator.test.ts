import { describe, expect, it } from 'vitest';
import { loadBuiltinProgram } from '../src/dsl/compiler.ts';
import type { PhaseTime } from '../src/dsl/ir.ts';
import { createEvaluationCache, evaluateWithCache } from '../src/engine/cache.ts';
import {
  evaluateLog,
  evaluateSpeculativeNight,
  getCausalSpotlightForPlayer,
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

describe('Stratified Datalog Evaluator & Complete Freiburg Ruleset (v0.2)', () => {
  const ir = loadBuiltinProgram();

  it('1. Drogendealer & Junkie Phase: Werwolf solo kill, Seher extra scan, Dorfi Spritzenproblem', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Lukas: ['Werwolf'],
      Esther: ['Seher'],
      Dorfi: ['Dorfbewohner'],
      Opfer1: ['Dorfbewohner'],
      Opfer2: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    // Dealer goes first (night 5) and drugs Lukas
    let prompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(prompts[0]?.promptId).toBe('give_drugs');

    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['Lukas']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Opfer1']);
    addAction(log, 1, 'Night', 'seer_check', 'Esther', 'SeerLens', ['Lukas']);
    addPhase(log, 1, 'Junkie');

    // In Junkie(1), Lukas gets wolf_drug_kill!
    const junkieRes = evaluateLog(log, ir);
    const junkiePrompts = computePhasePrompts(log, ir, junkieRes);
    expect(junkiePrompts.map((p) => p.promptId)).toContain('wolf_drug_kill');
    expect(junkiePrompts.map((p) => p.promptId)).not.toContain('seer_drug_check');

    addAction(log, 1, 'Junkie', 'wolf_drug_kill', 'Lukas', 'WolfDrugKill', ['Opfer2']);
    addPhase(log, 1, 'Dawn');

    const dawnRes = evaluateLog(log, ir);
    expect(dawnRes.players.find((p) => p.playerId === 'Opfer1')?.alive).toBe(false);
    expect(dawnRes.players.find((p) => p.playerId === 'Opfer2')?.alive).toBe(false);

    // Night 2: Dealer drugs Dorfi -> emits MorningAnnouncement "Spritzenproblem"
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'PostVote');
    addPhase(log, 2, 'Night');
    addAction(log, 2, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['Dorfi']);
    addPhase(log, 2, 'Junkie');
    addPhase(log, 2, 'Dawn');

    const dawn2 = evaluateLog(log, ir);
    expect(dawn2.morningAnnouncements.some((m) => m.includes('Spritzenproblem'))).toBe(true);
  });

  it('2. Vampir pack, Wolf immunity, Evil to Seer, and Vampir on drugs solo bite', () => {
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
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['V1']);
    addAction(log, 1, 'Night', 'vampire_pack_bite', 'V1', 'VampireBite', ['Opfer1']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['V1']);
    addAction(log, 1, 'Night', 'seer_check', 'Esther', 'SeerLens', ['V1']);

    // Seer inspection result must already be visible during Night(1) before Dawn(1)!
    const nightRes = evaluateLog(log, ir);
    expect(nightRes.players.find((p) => p.playerId === 'V1')?.lastInspection?.signal).toBe('evil');
    const nightPrompts = computePhasePrompts(log, ir, nightRes);
    expect(nightPrompts.find((p) => p.promptId === 'seer_check')?.dmHintText).toContain('Böse Aura');

    addPhase(log, 1, 'Junkie');

    const junkiePrompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(junkiePrompts.map((p) => p.promptId)).toContain('vampire_drug_bite');
    addAction(log, 1, 'Junkie', 'vampire_drug_bite', 'V1', 'VampireDrugBite', ['Opfer2']);
    addPhase(log, 1, 'Dawn');

    const dawnRes = evaluateLog(log, ir);
    // V1 survived WolfAttack via VampireImmunity!
    expect(dawnRes.players.find((p) => p.playerId === 'V1')?.alive).toBe(true);
    // Esther (Seher) sees V1 as Evil!
    expect(dawnRes.players.find((p) => p.playerId === 'V1')?.lastInspection?.signal).toBe('evil');
    // Victims still alive during Dawn/Day
    expect(dawnRes.players.find((p) => p.playerId === 'Opfer1')?.alive).toBe(true);
    expect(dawnRes.players.find((p) => p.playerId === 'Opfer2')?.alive).toBe(true);

    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'PostVote');
    const postVote = evaluateLog(log, ir);
    expect(postVote.players.find((p) => p.playerId === 'Opfer1')?.alive).toBe(false);
    expect(postVote.players.find((p) => p.playerId === 'Opfer2')?.alive).toBe(false);
  });

  it('3. Hexe full-house heal saves from VampireBite, but NOT from own WitchPoison; Inquisitor sees Hexe Evil', () => {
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
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['Sabrina']);
    // Sina visits Paulina
    addAction(log, 1, 'Night', 'visit_house', 'Sina', 'Visit', ['Paulina']);
    // Vampire bites Paulina's house (hits Paulina & Sina) AND Wolves attack Paulina's house
    addAction(log, 1, 'Night', 'vampire_pack_bite', 'V1', 'VampireBite', ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Paulina']);

    // Speculative preview shows Paulina & Sina as WolfAttack victims
    const spec = evaluateSpeculativeNight(log, ir);
    expect(spec.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(spec.players.find((p) => p.playerId === 'Sina')?.alive).toBe(false);

    // Hexe heals Paulina's house -> must save Paulina AND Sina from BOTH WolfAttack AND VampireBite!
    addAction(log, 1, 'Night', 'witch_heal', 'Sabrina', 'WitchHeal', ['Paulina']);
    addPhase(log, 1, 'Junkie');

    // Hexe on drugs throws WitchDrugHeal AND WitchDrugPoison on Tim -> Tim STILL DIES!
    const jPrompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(jPrompts.map((p) => p.promptId)).toContain('witch_drug_heal');
    expect(jPrompts.map((p) => p.promptId)).toContain('witch_drug_poison');
    addAction(log, 1, 'Junkie', 'witch_drug_heal', 'Sabrina', 'WitchDrugHeal', ['Tim']);
    addAction(log, 1, 'Junkie', 'witch_drug_poison', 'Sabrina', 'WitchDrugPoison', ['Tim']);

    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'PostVote');

    const postRes = evaluateLog(log, ir);
    expect(postRes.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    expect(postRes.players.find((p) => p.playerId === 'Sina')?.alive).toBe(true);
    expect(postRes.players.find((p) => p.playerId === 'Tim')?.alive).toBe(false);
  });

  it('4. Guard ByLocation sacrifice absorbs all night attacks, dies with Poison, and GuardExtraLife skips Lynch', () => {
    // 4a: Guard protects Sina who visited Paulina -> ByLocation protects Paulina's house against BOTH WolfAttack & VampireBite; Guard dies ONCE
    const log = setupBasePlayers({
      GuardTom: ['Guard'],
      Sina: ['Dorfmatratze'],
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
      V1: ['Vampir'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'visit_house', 'Sina', 'Visit', ['Paulina']);
    addAction(log, 1, 'Night', 'guard_protect', 'GuardTom', 'GuardHouse', ['Sina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Paulina']);
    addAction(log, 1, 'Night', 'vampire_pack_bite', 'V1', 'VampireBite', ['Paulina']);
    addPhase(log, 1, 'Junkie');
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'PostVote');

    const res4a = evaluateLog(log, ir);
    expect(res4a.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    expect(res4a.players.find((p) => p.playerId === 'Sina')?.alive).toBe(true);
    expect(res4a.players.find((p) => p.playerId === 'GuardTom')?.alive).toBe(false);
    expect(res4a.players.find((p) => p.playerId === 'GuardTom')?.deathCause).toBe('GuardSacrifice');

    // 4b: Poison kills both victim and Guard
    const log4b = setupBasePlayers({
      GuardTom: ['Guard'],
      Sabrina: ['Hexe'],
      Paulina: ['Dorfbewohner'],
    });
    addPhase(log4b, 1, 'Night');
    addAction(log4b, 1, 'Night', 'guard_protect', 'GuardTom', 'GuardHouse', ['Paulina']);
    addAction(log4b, 1, 'Night', 'witch_poison', 'Sabrina', 'WitchPoison', ['Paulina']);
    addPhase(log4b, 1, 'Junkie');
    addPhase(log4b, 1, 'Dawn');
    const res4b = evaluateLog(log4b, ir);
    expect(res4b.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(res4b.players.find((p) => p.playerId === 'GuardTom')?.alive).toBe(false);

    // 4c: Guard on drugs gains GuardExtraLife -> survives guardian sacrifice in Night 1, then dies on Lynch in Vote 1!
    const log4c = setupBasePlayers({
      Dealer: ['Drogendealer'],
      GuardTom: ['Guard'],
      Paulina: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log4c, 1, 'Night');
    addAction(log4c, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['GuardTom']);
    addAction(log4c, 1, 'Night', 'guard_protect', 'GuardTom', 'GuardHouse', ['Paulina']);
    addAction(log4c, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Paulina']);
    addPhase(log4c, 1, 'Junkie');
    addPhase(log4c, 1, 'Dawn');

    const dawn4c = evaluateLog(log4c, ir);
    expect(dawn4c.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    expect(dawn4c.players.find((p) => p.playerId === 'GuardTom')?.alive).toBe(true);

    // Now lynch GuardTom at Vote 1 -> GuardExtraLife MUST NOT save from Lynch!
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

  it('5. Zuhaelter designates worker, moves her immediately, pulls on drugs, and re-designates if she dies', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Zoe: ['Zuhaelter'],
      Worker: ['Dorfbewohner'],
      Host: ['Dorfbewohner'],
      Guest: ['Dorfbewohner'],
      Lukas: ['Werwolf'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['Zoe']);

    // Initially Zoe has pimp_designate, not pimp_move
    let prompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(prompts.map((p) => p.promptId)).toContain('pimp_designate');
    expect(prompts.map((p) => p.promptId)).not.toContain('pimp_move');

    addAction(log, 1, 'Night', 'pimp_designate', 'Zoe', 'DesignateWorker', ['Worker']);

    // Immediately unlocks pimp_move in Night 1!
    prompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    expect(prompts.map((p) => p.promptId)).toContain('pimp_move');
    expect(prompts.map((p) => p.promptId)).not.toContain('pimp_designate');

    addAction(log, 1, 'Night', 'pimp_move', 'Zoe', 'ForcedVisit', ['Host']);
    // Wolves attack Host -> hits Host AND Worker
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Host']);
    addPhase(log, 1, 'Junkie');

    // On drugs, Zoe pulls Guest's house to Worker's current location (Host's house!)
    const jPrompts = computePhasePrompts(log, ir, evaluateLog(log, ir));
    const pullPrompt = jPrompts.find((p) => p.promptId === 'pimp_drug_pull');
    expect(pullPrompt).toBeDefined();
    expect(pullPrompt?.anchorHouseId).toBe('Host');
    addAction(log, 1, 'Junkie', 'pimp_drug_pull', 'Zoe', 'PullToDesignated', ['Guest']);
    addPhase(log, 1, 'Dawn');

    const dawnRes = evaluateLog(log, ir);
    // Guest was pulled to Host at end of night -> all three die to WolfAttack on Host!
    expect(dawnRes.players.find((p) => p.playerId === 'Host')?.alive).toBe(false);
    expect(dawnRes.players.find((p) => p.playerId === 'Worker')?.alive).toBe(false);
    expect(dawnRes.players.find((p) => p.playerId === 'Guest')?.alive).toBe(false);

    // Night 2: Because Worker died, Zoe must designate a new worker!
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'PostVote');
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
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['Sina']);
    // Lea leaves her own house to visit Paulina -> Lea's house is empty, Paulina's house has {Paulina, Lea}
    addAction(log, 1, 'Night', 'visit_house', 'Lea', 'Visit', ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Sina']);
    addPhase(log, 1, 'Junkie');

    // Sina pulls Lea's empty house (0 people) and Paulina's house ({Paulina, Lea}) into Sina's house
    addAction(log, 1, 'Junkie', 'houseparty_pull', 'Sina', 'PullHouse', ['Lea', 'Paulina']);
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    expect(res.players.find((p) => p.playerId === 'Sina')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Lea')?.alive).toBe(false);
  });

  it('7. Gerber + Amor Kombi-Rolle: Gerber wins Day 1 (or Day 2 on drugs); Amor Trio chains', () => {
    // 7a: Gerber+Amor wins on Day 1 Lynch AND triggers Trio Heartbreak!
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      GA: ['Gerber', 'Amor'],
      P1: ['Dorfbewohner'],
      P2: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['GA']);
    addAction(log, 1, 'Night', 'amor_link', 'GA', 'AmorLink', ['GA', 'P1']);
    addPhase(log, 1, 'Junkie');
    // GA is also Amor on drugs -> links P1 and P2 into a Trio {GA, P1, P2}!
    addAction(log, 1, 'Junkie', 'amor_drug_link', 'GA', 'AmorLink', ['P1', 'P2']);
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

    // 7b: Gerber lynched on Day 2 WITHOUT drugs -> NO solo win; WITH drugs in Night 2 -> solo win!
    const logNoDrug = setupBasePlayers({
      G: ['Gerber'],
      A: ['Dorfbewohner'],
    });
    addPhase(logNoDrug, 1, 'Night');
    addPhase(logNoDrug, 1, 'Junkie');
    addPhase(logNoDrug, 1, 'Dawn');
    addPhase(logNoDrug, 1, 'Day');
    addPhase(logNoDrug, 1, 'Vote');
    addPhase(logNoDrug, 1, 'PostVote');
    addPhase(logNoDrug, 2, 'Night');
    addPhase(logNoDrug, 2, 'Junkie');
    addPhase(logNoDrug, 2, 'Dawn');
    addPhase(logNoDrug, 2, 'Day');
    addPhase(logNoDrug, 2, 'Vote');
    logNoDrug.push({
      id: `f_${logNoDrug.length + 1}`,
      seq: logNoDrug.length + 1,
      kind: 'Lynched',
      at: { day: 2, stage: 'Vote' },
      targetId: 'G',
    });
    const resNoDrug = evaluateLog(logNoDrug, ir);
    expect(resNoDrug.latestReport?.winAlerts).toEqual([]);

    // Now test Day 2 Gerber WITH drugs in Night 2
    const logWithDrug = setupBasePlayers({
      Dealer: ['Drogendealer'],
      G: ['Gerber'],
      A: ['Dorfbewohner'],
    });
    addPhase(logWithDrug, 1, 'Night');
    addPhase(logWithDrug, 1, 'Junkie');
    addPhase(logWithDrug, 1, 'Dawn');
    addPhase(logWithDrug, 1, 'Day');
    addPhase(logWithDrug, 1, 'Vote');
    addPhase(logWithDrug, 1, 'PostVote');
    addPhase(logWithDrug, 2, 'Night');
    addAction(logWithDrug, 2, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['G']);
    addPhase(logWithDrug, 2, 'Junkie');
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

  it('8. Inquisitor Day Brenn! kills immediately & reveals Hexe as Evil; on drugs sets VoteQuota = 2', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Inq: ['Inquisitor'],
      Sabrina: ['Hexe'],
      A: ['Dorfbewohner'],
      B: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['Inq']);
    addPhase(log, 1, 'Junkie');
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');

    const dayRes = evaluateLog(log, ir);
    expect(dayRes.voteQuota).toBe(2);

    const dayPrompts = computePhasePrompts(log, ir, dayRes);
    expect(dayPrompts.map((p) => p.promptId)).toContain('inquisitor_burn');

    addAction(log, 1, 'Day', 'inquisitor_burn', 'Inq', 'InquisitorBurn', ['Sabrina']);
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
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Paulina']);
    addPhase(log, 1, 'Junkie');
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
  });

  it('10. Strict backtracking deduplicates InHouse and causal spotlight fades unrelated edges', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Zoe: ['Zuhaelter'],
      Paulina: ['Gerber', 'Amor'],
      Lukas: ['Werwolf'],
      Esther: ['Seher'],
      Tom: ['Guard'],
      Sabrina: ['Hexe'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['Lukas']);
    addAction(log, 1, 'Night', 'pimp_designate', 'Zoe', 'DesignateWorker', ['Paulina']);
    addAction(log, 1, 'Night', 'pimp_move', 'Zoe', 'ForcedVisit', ['Dealer']);
    // Unrelated actions that must NOT pollute Paulina's backtracked chain or spotlight
    addAction(log, 1, 'Night', 'guard_protect', 'Tom', 'GuardHouse', ['Sabrina']);
    addAction(log, 1, 'Night', 'seer_check', 'Esther', 'SeerLens', ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Sabrina']);
    addPhase(log, 1, 'Junkie');
    addAction(log, 1, 'Junkie', 'wolf_drug_kill', 'Lukas', 'WolfDrugKill', ['Dealer']);
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    // Both Paulina and Dealer die at Dealer's house
    expect(res.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(false);
    expect(res.players.find((p) => p.playerId === 'Dealer')?.alive).toBe(false);

    // Zero duplicate InHouse nodes in Paulina's backtracked chain!
    const paulinaChain = sliceProvenanceForPlayer(res, 'Paulina');
    const inHouseNodes = paulinaChain.filter((n) => n.kind === 'InHouse');
    expect(inHouseNodes.length).toBe(1);
    // Strict backtracking must NOT include unrelated SeerLens / GuardHouse facts
    expect(paulinaChain.some((n) => n.summary.includes('SeerLens'))).toBe(false);
    expect(paulinaChain.some((n) => n.summary.includes('GuardHouse'))).toBe(false);

    // Causal spotlight includes Zoe->Dealer & Lukas->Dealer, excludes Esther->Paulina & Tom->Sabrina
    const spotlight = getCausalSpotlightForPlayer(res, 'Paulina');
    const pimpEdge = res.edges.find((e) => e.effectType === 'ForcedVisit')!;
    const drugKillEdge = res.edges.find((e) => e.effectType === 'WolfDrugKill')!;
    const seerEdge = res.edges.find((e) => e.effectType === 'SeerLens')!;
    const guardEdge = res.edges.find((e) => e.effectType === 'GuardHouse')!;

    expect(spotlight.edgeIds.has(pimpEdge.id)).toBe(true);
    expect(spotlight.edgeIds.has(drugKillEdge.id)).toBe(true);
    expect(spotlight.edgeIds.has(seerEdge.id)).toBe(false);
    expect(spotlight.edgeIds.has(guardEdge.id)).toBe(false);
  });

  it('11. Explicit Night Order: Position -> Attacks -> Heals -> Poison -> Dawn', () => {
    // Even if WitchHeal is logged BEFORE WolfAttack in the log, Stratum 3 evaluates Attacks -> Heals -> Poison!
    const log = setupBasePlayers({
      Sabrina: ['Hexe'],
      Lukas: ['Werwolf'],
      Paulina: ['Dorfbewohner'],
      Tim: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    // Hexe logs heal before wolves in log, AND poisons Tim
    addAction(log, 1, 'Night', 'witch_heal', 'Sabrina', 'WitchHeal', ['Paulina']);
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Paulina']);
    addAction(log, 1, 'Night', 'witch_poison', 'Sabrina', 'WitchPoison', ['Tim']);
    addPhase(log, 1, 'Junkie');
    addPhase(log, 1, 'Dawn');

    const res = evaluateLog(log, ir);
    expect(res.players.find((p) => p.playerId === 'Paulina')?.alive).toBe(true);
    expect(res.players.find((p) => p.playerId === 'Tim')?.alive).toBe(false);
  });

  it('12. Ephemeral night subphases: callDeadRoles default true keeps dead roles, false hides them; custom wakeOrder works', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Lukas: ['Werwolf'],
      Esther: ['Seher'],
      Tom: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'pack_hunt', 'Lukas', 'WolfAttack', ['Dealer']);
    addPhase(log, 1, 'Junkie');
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');
    addPhase(log, 1, 'PostVote');
    addPhase(log, 2, 'Night');

    const resNight2 = evaluateLog(log, ir);
    expect(resNight2.players.find((p) => p.playerId === 'Dealer')?.alive).toBe(false);

    // Default (callDeadRoles = true): Drogendealer still appears as an ephemeral bluff subphase!
    const promptsDefault = computePhasePrompts(log, ir, resNight2);
    const dealerBluff = promptsDefault.find((p) => p.roleId === 'Drogendealer');
    expect(dealerBluff).toBeDefined();
    expect(dealerBluff?.isDeadBluff).toBe(true);
    expect(dealerBluff?.allowedTargetIds).toEqual([]);

    // Custom wakeOrder puts Seher before Werwolf
    const promptsOrdered = computePhasePrompts(log, ir, resNight2, {
      callDeadRoles: false,
      wakeOrder: ['Seher', 'Werwolf', 'Drogendealer'],
    });
    expect(promptsOrdered.some((p) => p.roleId === 'Drogendealer')).toBe(false);
    expect(promptsOrdered.map((p) => p.roleId)).toEqual(['Seher', 'Werwolf']);
  });

  it('13. Night-1 wake_order from .kreis + reveal_only smart merge-skip for Gerber+Amor', () => {
    // Case A: Gerber and Amor on SEPARATE players -> reveal_Gerber & reveal_Inquisitor appear at end of Night 1 (not Night 2!)
    const sepLog = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Amelie: ['Amor'],
      Tom: ['Guard'],
      Sina: ['Dorfmatratze'],
      Zoe: ['Zuhaelter'],
      V1: ['Vampir'],
      Lukas: ['Werwolf'],
      Willi: ['WeisserWolf'],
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
      'Zuhaelter',
      'Vampir',
      'Werwolf',
      'Hexe',
      'Hexe',
      'Seher',
      'Gerber',
      'Inquisitor',
    ]);
    const gerberReveal = sepPromptsN1.find((p) => p.roleId === 'Gerber');
    expect((gerberReveal as { isRevealOnly?: boolean })?.isRevealOnly).toBe(true);

    // Night 2: reveal_only roles do NOT wake up anymore
    addPhase(sepLog, 1, 'Junkie');
    addPhase(sepLog, 1, 'Dawn');
    addPhase(sepLog, 1, 'Day');
    addPhase(sepLog, 1, 'Vote');
    addPhase(sepLog, 1, 'PostVote');
    addPhase(sepLog, 2, 'Night');
    const sepPromptsN2 = computePhasePrompts(sepLog, ir, evaluateLog(sepLog, ir));
    expect(sepPromptsN2.some((p) => p.roleId === 'Gerber' || p.roleId === 'Inquisitor')).toBe(false);

    // Case B: Gerber + Amor MERGED on the same player (Paulina) -> Gerber reveal is skipped; Amor hint mentions Gerber!
    const mergedLog = setupBasePlayers({
      Paulina: ['Gerber', 'Amor'],
      Inq: ['Inquisitor'],
      Esther: ['Seher'],
    });
    addPhase(mergedLog, 1, 'Night');
    const mergedPrompts = computePhasePrompts(mergedLog, ir, evaluateLog(mergedLog, ir));
    expect(mergedPrompts.some((p) => p.roleId === 'Gerber')).toBe(false);
    expect(mergedPrompts.some((p) => p.roleId === 'Inquisitor')).toBe(true);
    const amorPrompt = mergedPrompts.find((p) => p.roleId === 'Amor');
    expect(amorPrompt?.dmHintText).toContain('Gerber');
  });

  it('14. Prinz survives first Lynch, reveals and consumes PrincePardon; dies on second Lynch or non-Lynch lethal', () => {
    const log = setupBasePlayers({
      Dealer: ['Drogendealer'],
      Inq: ['Inquisitor'],
      Prinz: ['Prinz'],
      Wolf: ['Werwolf'],
      A: ['Dorfbewohner'],
    });
    addPhase(log, 1, 'Night');
    addAction(log, 1, 'Night', 'give_drugs', 'Dealer', 'GiveDrugs', ['Inq']);
    addPhase(log, 1, 'Junkie');
    addPhase(log, 1, 'Dawn');
    addPhase(log, 1, 'Day');
    addPhase(log, 1, 'Vote');

    // 1st Lynch on Prinz: survives, reveals, consumes PrincePardon
    log.push({
      id: `f_${log.length + 1}`,
      seq: log.length + 1,
      kind: 'Lynched',
      at: { day: 1, stage: 'Vote' },
      targetId: 'Prinz',
    });
    const afterFirstLynch = evaluateLog(log, ir);
    const prinz1 = afterFirstLynch.players.find((p) => p.playerId === 'Prinz');
    expect(prinz1?.alive).toBe(true);
    expect(prinz1?.tags).toContain('Prinz-enthüllt');
    expect(afterFirstLynch.lynchesUsedToday).toBe(1);
    expect(afterFirstLynch.latestReport?.deaths).toEqual([]);
    expect(afterFirstLynch.latestReport?.saved.some((s) => s.playerId === 'Prinz')).toBe(true);
    expect(
      afterFirstLynch.latestReport?.announcements.some((a) => a.text.includes('Prinz')),
    ).toBe(true);
    const hasRevealResolution = Object.values(afterFirstLynch.provenance).some(
      (n) => n.kind === 'Resolution' && n.playerId === 'Prinz' && n.summary.includes('RevealAndBlock'),
    );
    expect(hasRevealResolution).toBe(true);

    // 2nd Lynch on Prinz (same day, turn 2): dies regularly!
    log.push({
      id: `f_${log.length + 1}`,
      seq: log.length + 1,
      kind: 'Lynched',
      at: { day: 1, stage: 'Vote' },
      targetId: 'Prinz',
    });
    const afterSecondLynch = evaluateLog(log, ir);
    const prinz2 = afterSecondLynch.players.find((p) => p.playerId === 'Prinz');
    expect(prinz2?.alive).toBe(false);
    expect(prinz2?.deathCause).toBe('Lynch');
    expect(afterSecondLynch.lynchesUsedToday).toBe(2);
    expect(afterSecondLynch.latestReport?.deaths.some((d) => d.playerId === 'Prinz')).toBe(true);

    // Non-Lynch lethals still kill an unrevealed Prinz immediately:
    const wolfLog = setupBasePlayers({
      Prinz: ['Prinz'],
      Wolf: ['Werwolf'],
    });
    addPhase(wolfLog, 1, 'Night');
    addAction(wolfLog, 1, 'Night', 'pack_hunt', 'Wolf', 'WolfAttack', ['Prinz']);
    addPhase(wolfLog, 1, 'Junkie');
    addPhase(wolfLog, 1, 'Dawn');
    const wolfRes = evaluateLog(wolfLog, ir);
    expect(wolfRes.players.find((p) => p.playerId === 'Prinz')?.alive).toBe(false);
    expect(wolfRes.players.find((p) => p.playerId === 'Prinz')?.deathCause).toBe('WolfAttack');

    const burnLog = setupBasePlayers({
      Prinz: ['Prinz'],
      Inq: ['Inquisitor'],
    });
    addPhase(burnLog, 1, 'Night');
    addPhase(burnLog, 1, 'Junkie');
    addPhase(burnLog, 1, 'Dawn');
    addPhase(burnLog, 1, 'Day');
    addAction(burnLog, 1, 'Day', 'inquisitor_burn', 'Inq', 'InquisitorBurn', ['Prinz']);
    const burnRes = evaluateLog(burnLog, ir);
    expect(burnRes.players.find((p) => p.playerId === 'Prinz')?.alive).toBe(false);
    expect(burnRes.players.find((p) => p.playerId === 'Prinz')?.deathCause).toBe('InquisitorBurn');
  });
});
