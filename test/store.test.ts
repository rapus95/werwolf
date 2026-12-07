import { describe, expect, it } from 'vitest';
import {
  addPlayer,
  addRoleFromCatalog,
  advancePhase,
  assignRole,
  assignSlotToPlayer,
  clearSeats,
  commitCurrentPrompt,
  commitLynchVotes,
  createInitialStore,
  decrementDeckSlot,
  getActivePrompt,
  incrementDeckSlot,
  loadFreiburgDeckPreset,
  mergeDeckSlots,
  reorderDeckSlot,
  reorderSeatPosition,
  selectPrompt,
  startGame,
  toggleCallDeadRoles,
  toggleLynchTarget,
  toggleSinkInactive,
  toggleTargetSelection,
  undoLastFact,
} from '../src/store/gameStore.ts';

describe('Unified Catalog+DeckSlots, 0x-to-0x Merge, Reorder & View Filter', () => {
  it('pre-populates all 15 roles at 0x in canonical order, supports swipe +1/-1 and 0x-on-0x Kombi-merge', () => {
    let s = createInitialStore();
    expect(s.callDeadRoles).toBe(true);
    expect(s.sinkInactiveRoles).toBe(false);
    expect(s.setupDeck.length).toBe(15);
    expect(s.setupDeck.every((slot) => slot.count === 0)).toBe(true);
    expect(s.setupDeck[0]?.roles).toEqual(['Drogendealer']);
    expect(s.setupDeck[13]?.roles).toEqual(['Prinz']);
    expect(s.setupDeck[14]?.roles).toEqual(['Dorfbewohner']);

    // Tap / Swipe right adds Werwolf (single role stays at same canonical slot, count = 1 -> 2 -> 1 -> 0)
    s = addRoleFromCatalog(s, 'Werwolf');
    const wolfSlot = s.setupDeck.find((sl) => sl.roles.length === 1 && sl.roles[0] === 'Werwolf')!;
    expect(wolfSlot.count).toBe(1);
    expect(s.wakeOrder).toContain('Werwolf');

    s = incrementDeckSlot(s, wolfSlot.id);
    expect(s.setupDeck.find((sl) => sl.id === wolfSlot.id)?.count).toBe(2);

    s = decrementDeckSlot(s, wolfSlot.id);
    expect(s.setupDeck.find((sl) => sl.id === wolfSlot.id)?.count).toBe(1);
    s = decrementDeckSlot(s, wolfSlot.id);
    // Base role remains in catalog at 0x and leaves wakeOrder
    expect(s.setupDeck.find((sl) => sl.id === wolfSlot.id)?.count).toBe(0);
    expect(s.wakeOrder).not.toContain('Werwolf');

    // Merge 0x Gerber onto 0x Amor -> creates active Amor + Gerber Kombi-Slot (1x), base slots stay at 0x!
    const amorSlotId = s.setupDeck.find((sl) => sl.roles.length === 1 && sl.roles[0] === 'Amor')!.id;
    const gerberSlotId = s.setupDeck.find((sl) => sl.roles.length === 1 && sl.roles[0] === 'Gerber')!.id;
    s = mergeDeckSlots(s, gerberSlotId, amorSlotId);

    const kombi = s.setupDeck.find(
      (sl) => sl.roles.includes('Amor') && sl.roles.includes('Gerber'),
    )!;
    expect(kombi).toBeDefined();
    expect(kombi.count).toBe(1);
    expect(s.setupDeck.find((sl) => sl.id === amorSlotId)?.count).toBe(0);
    expect(s.setupDeck.find((sl) => sl.id === gerberSlotId)?.count).toBe(0);

    // Assigning Kombi-Slot to Paulina gives BOTH roles
    s = addPlayer(s, 'Paulina');
    s = assignSlotToPlayer(s, 'Paulina', kombi.id);
    const paulina = s.evaluation.players.find((p) => p.playerId === 'Paulina')!;
    expect(paulina.roles).toEqual(['Amor', 'Gerber']);

    // Decrementing Kombi-Slot to 0 removes the Kombi-Slot cleanly
    s = decrementDeckSlot(s, kombi.id);
    expect(s.setupDeck.some((sl) => sl.id === kombi.id)).toBe(false);
    expect(s.setupDeck.length).toBe(15);
  });

  it('reorders unified Deck+Order (before/after), preserves canonical wakeOrder, and toggles sinkInactive without mutating order', () => {
    let s = createInitialStore();
    s = loadFreiburgDeckPreset(s);
    const active = s.setupDeck.filter((sl) => sl.count > 0);
    expect(active.some((sl) => sl.roles.includes('Gerber') && sl.roles.includes('Amor'))).toBe(true);
    expect(active.some((sl) => sl.roles.includes('Zuhälter'))).toBe(true);
    expect(active.some((sl) => sl.roles.includes('WeißerWolf'))).toBe(true);
    expect(active[active.length - 1]?.roles).toEqual(['Inquisitor']);
    // Inactive roles like Prinz remain at 0x
    expect(s.setupDeck.find((sl) => sl.roles.length === 1 && sl.roles[0] === 'Prinz')?.count).toBe(0);

    // Reordering slot2 before slot0 updates wakeOrder
    const slot0 = s.setupDeck[0]!;
    const slot2 = s.setupDeck[2]!;
    s = reorderDeckSlot(s, slot2.id, slot0.id, 'before');
    expect(s.setupDeck[0]?.id).toBe(slot2.id);
    expect(s.wakeOrder[0]).toBe(slot2.roles[0]);

    // Reordering slot2 after slot0 puts slot2 at index 1
    s = reorderDeckSlot(s, slot2.id, slot0.id, 'after');
    expect(s.setupDeck[0]?.id).toBe(slot0.id);
    expect(s.setupDeck[1]?.id).toBe(slot2.id);

    // View filter toggle does NOT mutate underlying setupDeck order
    const orderBeforeToggle = s.setupDeck.map((sl) => sl.id);
    expect(s.sinkInactiveRoles).toBe(false);
    s = toggleSinkInactive(s);
    expect(s.sinkInactiveRoles).toBe(true);
    expect(s.setupDeck.map((sl) => sl.id)).toEqual(orderBeforeToggle);

    expect(s.callDeadRoles).toBe(true);
    s = toggleCallDeadRoles(s);
    expect(s.callDeadRoles).toBe(false);
  });

  it('handles sequential VoteQuota=2 lynch turns so Prinz reveals on turn 1 and dies if lynched again on turn 2', () => {
    let s = createInitialStore();
    s = addPlayer(s, 'Dealer');
    s = assignRole(s, 'Dealer', 'Drogendealer');
    s = addPlayer(s, 'Inq');
    s = assignRole(s, 'Inq', 'Inquisitor');
    s = addPlayer(s, 'P');
    s = assignRole(s, 'P', 'Prinz');
    s = addPlayer(s, 'A');
    s = assignRole(s, 'A', 'Dorfbewohner');

    s = startGame(s);
    s = selectPrompt(s, 'give_drugs:Dealer');
    s = toggleTargetSelection(s, 'Inq', 1);
    s = commitCurrentPrompt(s);

    // Advance Night -> Junkie -> Dawn -> Day -> Vote
    s = advancePhase(s);
    s = advancePhase(s);
    s = advancePhase(s);
    s = advancePhase(s);

    expect(s.evaluation.currentPhase.stage).toBe('Vote');
    expect(s.evaluation.voteQuota).toBe(2);

    // Turn 1: lynch Prinz -> survives & stays in Vote for turn 2
    s = toggleLynchTarget(s, 'P');
    s = commitLynchVotes(s);
    expect(s.evaluation.currentPhase.stage).toBe('Vote');
    expect(s.evaluation.lynchesUsedToday).toBe(1);
    const p1 = s.evaluation.players.find((p) => p.playerId === 'P');
    expect(p1?.alive).toBe(true);
    expect(p1?.tags).toContain('Prinz-enthüllt');

    // Turn 2: lynch Prinz again -> dies & advances to PostVote
    s = toggleLynchTarget(s, 'P');
    s = commitLynchVotes(s);
    const p2 = s.evaluation.players.find((p) => p.playerId === 'P');
    expect(p2?.alive).toBe(false);
    expect(s.evaluation.currentPhase.stage).toBe('PostVote');
  });

  it('restores persisted config and supports pure seat list reordering and clearing', () => {
    const base = loadFreiburgDeckPreset(createInitialStore());
    let restored = createInitialStore([], '', {
      setupDeck: base.setupDeck,
      callDeadRoles: false,
      sinkInactiveRoles: true,
      setupStep: 'seats',
    });

    expect(restored.callDeadRoles).toBe(false);
    expect(restored.sinkInactiveRoles).toBe(true);
    expect(restored.setupStep).toBe('seats');
    expect(restored.setupDeck.filter((sl) => sl.count > 0).length).toBe(11);

    restored = addPlayer(restored, 'Anna');
    restored = addPlayer(restored, 'Ben');
    restored = addPlayer(restored, 'Clara');
    expect(restored.evaluation.players.map((p) => p.playerId)).toEqual(['Anna', 'Ben', 'Clara']);

    restored = reorderSeatPosition(restored, 'Clara', 'Anna', 'before');
    expect(restored.evaluation.players.map((p) => p.playerId)).toEqual(['Clara', 'Anna', 'Ben']);

    restored = reorderSeatPosition(restored, 'Clara', 'Ben', 'after');
    expect(restored.evaluation.players.map((p) => p.playerId)).toEqual(['Anna', 'Ben', 'Clara']);

    restored = clearSeats(restored);
    expect(restored.evaluation.players).toEqual([]);
    expect(restored.setupStep).toBe('seats');
    expect(restored.setupDeck.filter((sl) => sl.count > 0).length).toBe(11);
  });

  it('guides DM sequentially through Night-1 Assign -> Play for every active slot in wake order', () => {
    let s = createInitialStore();
    s = addRoleFromCatalog(s, 'Drogendealer');
    const gerberId = s.setupDeck.find((sl) => sl.roles.length === 1 && sl.roles[0] === 'Gerber')!.id;
    const amorId = s.setupDeck.find((sl) => sl.roles.length === 1 && sl.roles[0] === 'Amor')!.id;
    s = mergeDeckSlots(s, gerberId, amorId);
    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Prinz');

    for (const name of ['A', 'B', 'C', 'D', 'E']) {
      s = addPlayer(s, name);
    }

    s = startGame(s);

    // Initially 4 open assign prompts in exact deck order and NO duplicate reveal prompts
    expect(s.scheduledPrompts.length).toBe(4);
    expect(s.scheduledPrompts.every((p) => p.isRoleAssign && !p.completed)).toBe(true);
    expect(s.scheduledPrompts.some((p) => p.isRevealOnly)).toBe(false);

    // 1. Assign Drogendealer -> A, then immediately unlocks Play (give_drugs:A)
    let active = getActivePrompt(s)!;
    expect(active.promptId).toBe('assign:slot_Drogendealer');
    s = toggleTargetSelection(s, 'A', 1);
    s = commitCurrentPrompt(s);
    expect(s.evaluation.players.find((p) => p.playerId === 'A')?.roles).toEqual(['Drogendealer']);

    // Verify atomic Undo of Assign removes both RoleAssigned and ActionLogged
    s = undoLastFact(s);
    expect(s.evaluation.players.find((p) => p.playerId === 'A')?.roles).toEqual([]);
    expect(getActivePrompt(s)?.promptId).toBe('assign:slot_Drogendealer');

    // Re-assign A as Drogendealer and finish give_drugs
    s = toggleTargetSelection(s, 'A', 1);
    s = commitCurrentPrompt(s);
    active = getActivePrompt(s)!;
    expect(active.promptId).toBe('give_drugs');
    expect(active.actorId).toBe('A');
    s = toggleTargetSelection(s, 'C', 1);
    s = commitCurrentPrompt(s);

    // 2. Next Assign: Amor + Gerber Kombi (A is already assigned -> excluded while B..E remain unassigned)
    active = getActivePrompt(s)!;
    expect(active.isRoleAssign).toBe(true);
    expect(active.assignRoles).toEqual(['Amor', 'Gerber']);
    expect(active.allowedTargetIds).not.toContain('A');

    s = toggleTargetSelection(s, 'B', 1);
    s = commitCurrentPrompt(s);
    expect(s.evaluation.players.find((p) => p.playerId === 'B')?.roles).toEqual(['Amor', 'Gerber']);

    // Immediately plays amor_link:B with NO duplicate reveal_Gerber
    active = getActivePrompt(s)!;
    expect(active.promptId).toBe('amor_link');
    expect(active.actorId).toBe('B');
    expect(s.scheduledPrompts.some((p) => p.promptId === 'reveal_Gerber')).toBe(false);

    s = toggleTargetSelection(s, 'A', 2);
    s = toggleTargetSelection(s, 'E', 2);
    s = commitCurrentPrompt(s);

    // 3. Assign 2 Werwolf seats -> C, D -> unlocks pack_hunt
    active = getActivePrompt(s)!;
    expect(active.promptId).toBe('assign:slot_Werwolf');
    expect(active.prompt.select.min).toBe(2);
    s = toggleTargetSelection(s, 'C', 2);
    s = toggleTargetSelection(s, 'D', 2);
    s = commitCurrentPrompt(s);

    active = getActivePrompt(s)!;
    expect(active.promptId).toBe('pack_hunt');
    expect(active.actorIds).toEqual(['C', 'D']);
    s = toggleTargetSelection(s, 'E', 1);
    s = commitCurrentPrompt(s);

    // 4. Assign Prinz -> E (reveal_only role -> completed directly without redundant second reveal!)
    active = getActivePrompt(s)!;
    expect(active.promptId).toBe('assign:slot_Prinz');
    s = toggleTargetSelection(s, 'E', 1);
    s = commitCurrentPrompt(s);
    expect(s.evaluation.players.find((p) => p.playerId === 'E')?.roles).toEqual(['Prinz']);
    expect(s.scheduledPrompts.some((p) => p.promptId === 'reveal_Prinz')).toBe(false);
    expect(s.scheduledPrompts.every((p) => p.completed)).toBe(true);
  });
});
