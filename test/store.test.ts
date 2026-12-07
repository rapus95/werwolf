import { describe, expect, it } from 'vitest';
import {
  addPlayer,
  addRoleFromCatalog,
  advancePhase,
  assignRole,
  assignSlotToPlayer,
  commitCurrentPrompt,
  commitLynchVotes,
  createInitialStore,
  decrementDeckSlot,
  incrementDeckSlot,
  loadFreiburgDeckPreset,
  mergeDeckSlots,
  reorderDeckSlot,
  selectPrompt,
  startGame,
  toggleCallDeadRoles,
  toggleLynchTarget,
  toggleSinkInactive,
  toggleTargetSelection,
} from '../src/store/gameStore.ts';

describe('Unified Catalog+DeckSlots, 0x-to-0x Merge, Reorder & View Filter', () => {
  it('pre-populates all 15 roles at 0x in canonical order, supports swipe +1/-1 and 0x-on-0x Kombi-merge', () => {
    let s = createInitialStore();
    expect(s.callDeadRoles).toBe(true);
    expect(s.sinkInactiveRoles).toBe(true);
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
    expect(s.sinkInactiveRoles).toBe(true);
    s = toggleSinkInactive(s);
    expect(s.sinkInactiveRoles).toBe(false);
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
});
