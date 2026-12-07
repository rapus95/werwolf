import { describe, expect, it } from 'vitest';
import {
  addPlayer,
  addRoleFromCatalog,
  assignSlotToPlayer,
  createInitialStore,
  decrementDeckSlot,
  incrementDeckSlot,
  loadFreiburgDeckPreset,
  mergeCatalogRoleIntoSlot,
  moveWakeOrderRole,
  toggleCallDeadRoles,
} from '../src/store/gameStore.ts';

describe('Setup DeckSlots, Merge, WakeOrder & Ephemeral Settings', () => {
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

    // Merging Amor again is idempotent on roles
    s = mergeCatalogRoleIntoSlot(s, 'Amor', gerberSlotId);
    expect(s.setupDeck[0]?.roles).toEqual(['Gerber', 'Amor']);

    // Assigning the merged slot to a player assigns BOTH roles
    s = addPlayer(s, 'Paulina');
    s = assignSlotToPlayer(s, 'Paulina', gerberSlotId);
    const paulina = s.evaluation.players.find((p) => p.playerId === 'Paulina')!;
    expect(paulina.roles).toEqual(['Gerber', 'Amor']);
  });

  it('tracks wakeOrder for night-active roles, supports reordering and callDeadRoles toggle', () => {
    let s = createInitialStore();
    s = loadFreiburgDeckPreset(s);
    expect(s.setupDeck.some((slot) => slot.roles.includes('Gerber') && slot.roles.includes('Amor'))).toBe(true);
    expect(s.wakeOrder.length).toBeGreaterThan(3);
    // Gerber (no night prompts) is not in night wakeOrder, while Amor & Drogendealer are
    expect(s.wakeOrder).toContain('Drogendealer');
    expect(s.wakeOrder).toContain('Amor');
    expect(s.wakeOrder).not.toContain('Gerber');

    const first = s.wakeOrder[0]!;
    const second = s.wakeOrder[1]!;
    s = moveWakeOrderRole(s, second, -1);
    expect(s.wakeOrder[0]).toBe(second);
    expect(s.wakeOrder[1]).toBe(first);

    expect(s.callDeadRoles).toBe(true);
    s = toggleCallDeadRoles(s);
    expect(s.callDeadRoles).toBe(false);
  });
});
