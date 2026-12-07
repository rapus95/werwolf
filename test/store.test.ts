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
  mergeCatalogRoleIntoSlot,
  reorderDeckSlot,
  selectPrompt,
  startGame,
  toggleCallDeadRoles,
  toggleLynchTarget,
  toggleTargetSelection,
} from '../src/store/gameStore.ts';

describe('Setup DeckSlots, Merge, Unified WakeOrder & Ephemeral Settings', () => {
  it('supports Katalog-Tap (+slot), Deck-Tap (+1), Deck-Slide-Away (-1), and Katalog-Drag Merge', () => {
    let s = createInitialStore();
    expect(s.callDeadRoles).toBe(true);
    expect(s.setupDeck).toEqual([]);

    // Katalog-Tap adds Werwolf
    s = addRoleFromCatalog(s, 'Werwolf');
    expect(s.setupDeck.length).toBe(1);
    const wolfSlotId = s.setupDeck[0]!.id;
    expect(s.setupDeck[0]?.roles).toEqual(['Werwolf']);
    expect(s.setupDeck[0]?.count).toBe(1);

    // Deck-Tap increments to 2
    s = incrementDeckSlot(s, wolfSlotId);
    expect(s.setupDeck[0]?.count).toBe(2);

    // Deck-Slide-Away decrements back to 1, then removes slot at 0
    s = decrementDeckSlot(s, wolfSlotId);
    expect(s.setupDeck[0]?.count).toBe(1);
    s = decrementDeckSlot(s, wolfSlotId);
    expect(s.setupDeck.length).toBe(0);

    // Katalog-Tap adds Gerber, then Katalog-Drag merges Amor into Gerber slot!
    s = addRoleFromCatalog(s, 'Gerber');
    const gerberSlotId = s.setupDeck[0]!.id;
    s = mergeCatalogRoleIntoSlot(s, 'Amor', gerberSlotId);
    expect(s.setupDeck[0]?.roles).toEqual(['Gerber', 'Amor']);

    // Assigning the merged slot to a player assigns BOTH roles
    s = addPlayer(s, 'Paulina');
    s = assignSlotToPlayer(s, 'Paulina', gerberSlotId);
    const paulina = s.evaluation.players.find((p) => p.playerId === 'Paulina')!;
    expect(paulina.roles).toEqual(['Gerber', 'Amor']);
  });

  it('inserts roles in .kreis wake_order (reveal_only at end) and unifies Deck + WakeOrder via reorderDeckSlot', () => {
    let s = createInitialStore();
    // Adding reveal_only role Inquisitor, then active role Drogendealer -> Drogendealer goes BEFORE Inquisitor!
    s = addRoleFromCatalog(s, 'Inquisitor');
    s = addRoleFromCatalog(s, 'Drogendealer');
    expect(s.setupDeck.map((slot) => slot.roles[0])).toEqual(['Drogendealer', 'Inquisitor']);

    s = loadFreiburgDeckPreset(s);
    expect(s.setupDeck.some((slot) => slot.roles.includes('Gerber') && slot.roles.includes('Amor'))).toBe(true);
    // Inquisitor (reveal_only) lands at the very end of the deck
    expect(s.setupDeck[s.setupDeck.length - 1]?.roles).toEqual(['Inquisitor']);

    // Reordering two DeckSlots directly updates unified wakeOrder!
    const slot0 = s.setupDeck[0]!;
    const slot2 = s.setupDeck[2]!;
    s = reorderDeckSlot(s, slot2.id, slot0.id);
    expect(s.setupDeck[0]?.id).toBe(slot2.id);
    expect(s.wakeOrder[0]).toBe(slot2.roles[0]);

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
