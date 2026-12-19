import { describe, expect, it } from 'vitest';
import {
  addPlayer,
  addRoleFromCatalog,
  addSeat,
  adjustDeckCheckCount,
  advancePhase,
  applyDeckCheckCounts,
  assignRole,
  assignSlotToPlayer,
  cancelAssignConflict,
  cancelDeckCheckMode,
  canRemoveSeatInGame,
  clearCompletedPrompt,
  clearSeats,
  commitCurrentPrompt,
  commitLynchVotes,
  commitSpatialDrop,
  completeRoleReassign,
  computeGameDurationMs,
  computeGroupSeatWorldPositions,
  confirmAssignConflictKeepBoth,
  createInitialStore,
  decrementDeckSlot,
  deleteFactById,
  enterDeckCheckMode,
  enterTimeTravel,
  exitTimeTravel,
  fillRemainingSeatsWithPassiveRole,
  forkFromTimeTravel,
  getActivePrompt,
  getPassiveFillSlot,
  getPlayerDisplayName,
  hasNightfallRoleInGame,
  incrementDeckSlot,
  isFactDeletableInLog,
  joinSeatGroup,
  loadFreiburgDeckPreset,
  clearDeck,
  matchSeatsToDeckCount,
  mergeDeckSlots,
  moveSeatGroup,
  moveSeatToFreeSpace,
  openAssignConflict,
  rebaseTimeTravelActor,
  rebaseTimeTravelFact,
  removeLastSeat,
  removePlayer,
  renamePlayer,
  reorderDeckSlot,
  reorderSeatPosition,
  resetSeatsToCircle,
  rotateRoom,
  rotateSeatGroup,
  selectOrAutoCommitTarget,
  selectPrompt,
  setDmView,
  setRoomRotation,
  setSeatGroupRotation,
  setSeerMode,
  skipCurrentPrompt,
  startAssignConflictReassign,
  startGame,
  startGameFromDeck,
  startNewRoundKeepTable,
  swapSeatsHot,
  toggleCallDeadRoles,
  toggleLynchTarget,
  toggleSinkInactive,
  toggleTargetSelection,
  toggleWakeOverlay,
  undoLastFact,
  undoLayoutChange,
  ungroupSeatGroup,
} from '../src/store/gameStore.ts';
import {
  buildTimelineNodes,
  getTimeTravelContext,
} from '../src/store/timeline.ts';
import {
  buildDebugReport,
  formatDebugReportFilename,
  parseImportedLogOrReport,
} from '../src/store/debugReport.ts';
import { detectGameOutcome, detectSoleWinningFaction } from '../src/ui/roleInfo.ts';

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
    s = addPlayer(s, 'W');
    s = assignRole(s, 'W', 'Werwolf');

    s = startGame(s);
    s = selectPrompt(s, 'give_drugs:Dealer');
    s = toggleTargetSelection(s, 'Inq', 1);
    s = commitCurrentPrompt(s);

    // Advance Night -> Dawn directly (no separate Junkie phase), Day -> Vote
    s = advancePhase(s);
    expect(s.evaluation.currentPhase.stage).toBe('Dawn');
    // Undo of Night -> Dawn goes straight back to Night 1
    const backToNight = undoLastFact(s);
    expect(backToNight.evaluation.currentPhase).toEqual({ day: 1, stage: 'Night' });

    s = advancePhase(s);
    expect(s.evaluation.currentPhase.stage).toBe('Day');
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

    // Turn 2: lynch Prinz again -> dies & (without Vampire/Nightfall role) skips empty Nightfall straight to Night 2
    s = toggleLynchTarget(s, 'P');
    s = commitLynchVotes(s);
    const p2 = s.evaluation.players.find((p) => p.playerId === 'P');
    expect(p2?.alive).toBe(false);
    expect(s.evaluation.currentPhase).toEqual({ day: 2, stage: 'Night' });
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

    // Verify 2-stage atomic Undo of Assign: Stage 1 removes RoleAssigned+ActionLogged & restores pre-apply selection, Stage 2 clears selection
    s = undoLastFact(s);
    expect(s.evaluation.players.find((p) => p.playerId === 'A')?.roles).toEqual([]);
    expect(getActivePrompt(s)?.promptId).toBe('assign:slot_Drogendealer');
    expect(s.selectedTargetIds).toEqual(['A']);

    s = undoLastFact(s);
    expect(s.selectedTargetIds).toEqual([]);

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

    // 3. Assign 2 Werwolf seats -> C, D -> unlocks pack_hunt (partial 1..2 allowed!)
    active = getActivePrompt(s)!;
    expect(active.promptId).toBe('assign:slot_Werwolf');
    expect(active.prompt.select.min).toBe(1);
    expect(active.prompt.select.max).toBe(2);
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

    // 5. Delegated on_drug(Werwolf) appears automatically at end of Night 1 because C was drugged!
    active = getActivePrompt(s)!;
    expect(active.promptId).toBe('on_drug:Werwolf:1');
    expect(active.actorId).toBe('C');
    s = skipCurrentPrompt(s);
    // Completing/skipping final Night prompt auto-advances straight to Dawn 1!
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(s.evaluation.players.find((p) => p.playerId === 'E')?.alive).toBe(false);
  });

  it('supports unnamed +/- seats, dynamic Chair->Sofa grouping, detach-to-shrink, and non-destructive phase switching (1. Sitzplan -> 2. Rollen -> 3. Spiel)', () => {
    let s = createInitialStore();
    // Fresh store opens on 1. Sitzplan ('seats') first!
    expect(s.activeView).toBe('seats');

    // +/- unnamed seats -> 4 standalone 1-seat chairs on circle
    s = addSeat(s);
    s = addSeat(s);
    s = addSeat(s);
    s = addSeat(s);
    expect(s.evaluation.players.map((p) => p.playerId)).toEqual([
      'seat_1',
      'seat_2',
      'seat_3',
      'seat_4',
    ]);
    expect(s.evaluation.players.every((p) => p.name === '')).toBe(true);
    expect(getPlayerDisplayName(s.evaluation.players, 'seat_1')).toBe('#1');
    expect(s.roomLayout.groups.length).toBe(4);
    expect(s.roomLayout.groups.every((g) => g.seatIds.length === 1)).toBe(true);

    s = removeLastSeat(s);
    expect(s.evaluation.players.length).toBe(3);

    // Drag seat_2 onto seat_1 -> aligned 2er-Sofa!
    const grp1Id = s.roomLayout.groups.find((g) => g.seatIds.includes('seat_1'))!.id;
    s = joinSeatGroup(s, 'seat_2', grp1Id, 1);
    const sofa2 = s.roomLayout.groups.find((g) => g.id === grp1Id)!;
    expect(sofa2.seatIds).toEqual(['seat_1', 'seat_2']);
    expect(s.roomLayout.customPositioned).toBe(true);

    const pos2 = computeGroupSeatWorldPositions(s.roomLayout.groups, 3);
    expect(pos2['seat_1']!.y).toBe(pos2['seat_2']!.y);
    expect(pos2['seat_1']!.x).toBeLessThan(pos2['seat_2']!.x);

    // Drag seat_3 onto index 0 of the sofa -> grows to aligned 3er-Sofa!
    s = joinSeatGroup(s, 'seat_3', grp1Id, 0);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.seatIds).toEqual([
      'seat_3',
      'seat_1',
      'seat_2',
    ]);

    // Reorder inside the same sofa -> move seat_3 to index 2
    s = joinSeatGroup(s, 'seat_3', grp1Id, 2);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.seatIds).toEqual([
      'seat_1',
      'seat_2',
      'seat_3',
    ]);

    // Set arbitrary angle via rotate handle (+ negative angle normalization) & 90° vertical alignment
    s = setSeatGroupRotation(s, grp1Id, -35);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.rotation).toBe(325);
    s = setSeatGroupRotation(s, grp1Id, 90);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.rotation).toBe(90);
    const posRot = computeGroupSeatWorldPositions(s.roomLayout.groups, 3);
    expect(posRot['seat_1']!.x).toBe(posRot['seat_2']!.x);
    expect(posRot['seat_1']!.y).toBeLessThan(posRot['seat_2']!.y);

    // Relative rotate helper still works cleanly
    s = rotateSeatGroup(s, grp1Id, 45);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.rotation).toBe(135);
    s = setSeatGroupRotation(s, grp1Id, 90);

    // Move entire sofa cleanly
    s = moveSeatGroup(s, grp1Id, 300, 220);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.x).toBe(300);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.y).toBe(220);

    // Detach seat_2 out of sofa -> sofa shrinks 3 -> 2, seat_2 becomes standalone chair at (120, 400)
    s = moveSeatToFreeSpace(s, 'seat_2', 120, 400);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.seatIds).toEqual(['seat_1', 'seat_3']);
    const chair2 = s.roomLayout.groups.find((g) => g.seatIds.includes('seat_2'))!;
    expect(chair2.seatIds).toEqual(['seat_2']);
    expect(chair2.x).toBe(120);
    expect(chair2.y).toBe(400);

    // Detach seat_3 -> old sofa shrinks 2 -> 1 (becomes standalone chair!)
    s = moveSeatToFreeSpace(s, 'seat_3', 420, 400);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.seatIds).toEqual(['seat_1']);
    expect(s.roomLayout.groups.length).toBe(3);

    // Rebuild 2er-Sofa for seat_1 + seat_2, then ungroupSeatGroup splits cleanly back to 3 chairs
    s = joinSeatGroup(s, 'seat_2', grp1Id, 1);
    expect(s.roomLayout.groups.find((g) => g.id === grp1Id)?.seatIds).toEqual(['seat_1', 'seat_2']);
    s = ungroupSeatGroup(s, grp1Id);
    expect(s.roomLayout.groups.every((g) => g.seatIds.length === 1)).toBe(true);

    // Rebuild 2er-Sofa before going to 2. Rollen
    const nextGrp1 = s.roomLayout.groups.find((g) => g.seatIds.includes('seat_1'))!.id;
    s = joinSeatGroup(s, 'seat_2', nextGrp1, 1);

    // Switch to 2. Rollen and build 3-card deck
    s = setDmView(s, 'deck');
    expect(s.activeView).toBe('deck');
    s = addRoleFromCatalog(s, 'Drogendealer');
    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Werwolf');
    expect(s.setupDeck.reduce((acc, sl) => acc + sl.count, 0)).toBe(3);

    // Start Night 1 WITHOUT any player names
    s = startGame(s);
    expect(s.activeView).toBe('play');
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Night' });
    expect(getActivePrompt(s)?.promptId).toBe('assign:slot_Drogendealer');

    // Assign seat_1 -> advances to give_drugs on seat_1
    s = toggleTargetSelection(s, 'seat_1', 1);
    s = commitCurrentPrompt(s);
    expect(getActivePrompt(s)?.promptId).toBe('give_drugs');
    expect(getActivePrompt(s)?.actorId).toBe('seat_1');

    // Non-destructive switch 3. Spiel -> 1. Sitzplan -> 2. Rollen -> 3. Spiel
    s = setDmView(s, 'seats');
    expect(s.activeView).toBe('seats');
    s = renamePlayer(s, 'seat_1', 'Alex');
    expect(getPlayerDisplayName(s.evaluation.players, 'seat_1')).toBe('Alex');

    s = setDmView(s, 'deck');
    expect(s.activeView).toBe('deck');
    s = setDmView(s, 'play');
    expect(s.activeView).toBe('play');
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Night' });
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_1')?.roles).toEqual(['Drogendealer']);
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_1')?.name).toBe('Alex');
    expect(getActivePrompt(s)?.promptId).toBe('give_drugs');
    expect(s.roomLayout.groups.some((g) => g.seatIds.length === 2)).toBe(true);

    // PersistedConfig restores roomLayout + activeView cleanly
    const rehydrated = createInitialStore(s.log, '', {
      setupDeck: s.setupDeck,
      activeView: s.activeView,
      roomLayout: s.roomLayout,
    });
    expect(rehydrated.activeView).toBe('play');
    expect(rehydrated.roomLayout.groups.some((g) => g.seatIds.length === 2)).toBe(true);

    // matchSeatsToDeckCount + resetSeatsToCircle
    let fresh = createInitialStore();
    fresh = addRoleFromCatalog(fresh, 'Werwolf');
    fresh = addRoleFromCatalog(fresh, 'Hexe');
    fresh = addRoleFromCatalog(fresh, 'Seher');
    fresh = matchSeatsToDeckCount(fresh);
    expect(fresh.evaluation.players.length).toBe(3);
    fresh = joinSeatGroup(fresh, 'seat_2', fresh.roomLayout.groups[0]!.id, 1);
    expect(fresh.roomLayout.customPositioned).toBe(true);
    fresh = resetSeatsToCircle(fresh);
    expect(fresh.roomLayout.customPositioned).toBe(false);
    expect(fresh.roomLayout.groups.every((g) => g.seatIds.length === 1)).toBe(true);
  });

  it('restricts arbitrary log deletion to gameplay facts and atomically removes paired RoleAssigned on Assign deletion', () => {
    let s = createInitialStore();
    s = addRoleFromCatalog(s, 'Drogendealer');
    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Hexe');
    s = addSeat(s);
    s = addSeat(s);
    s = addSeat(s);
    s = renamePlayer(s, 'seat_1', 'Alex');
    s = startGame(s);

    // Assign seat_1 as Drogendealer and log give_drugs
    s = toggleTargetSelection(s, 'seat_1', 1);
    s = commitCurrentPrompt(s);
    s = toggleTargetSelection(s, 'seat_2', 1);
    s = commitCurrentPrompt(s);

    const playerAdded = s.log.find((f) => f.kind === 'PlayerAdded')!;
    const playerRenamed = s.log.find((f) => f.kind === 'PlayerRenamed')!;
    const phaseReached = s.log.find((f) => f.kind === 'PhaseReached')!;
    const assignAction = s.log.find(
      (f) => f.kind === 'ActionLogged' && f.actorId === '__assign__',
    )!;
    const drugAction = s.log.find(
      (f) => f.kind === 'ActionLogged' && f.promptId === 'give_drugs',
    )!;

    expect(isFactDeletableInLog(playerAdded)).toBe(false);
    expect(isFactDeletableInLog(playerRenamed)).toBe(false);
    expect(isFactDeletableInLog(phaseReached)).toBe(false);
    expect(isFactDeletableInLog(assignAction)).toBe(true);
    expect(isFactDeletableInLog(drugAction)).toBe(true);

    // Deleting structural facts is refused cleanly
    const afterRefusedAdd = deleteFactById(s, playerAdded.id);
    expect(afterRefusedAdd.log.length).toBe(s.log.length);
    expect(afterRefusedAdd.evaluation.players.length).toBe(3);

    const afterRefusedPhase = deleteFactById(s, phaseReached.id);
    expect(afterRefusedPhase.log.length).toBe(s.log.length);
    expect(afterRefusedPhase.evaluation.currentPhase).toEqual({ day: 1, stage: 'Night' });

    // Deleting give_drugs action works cleanly
    const afterDelDrug = deleteFactById(s, drugAction.id);
    expect(afterDelDrug.log.some((f) => f.id === drugAction.id)).toBe(false);
    expect(getActivePrompt(afterDelDrug)?.promptId).toBe('give_drugs');

    // Deleting Night-1 Assign action atomically removes paired RoleAssigned and reopens Assign prompt!
    const afterDelAssign = deleteFactById(afterDelDrug, assignAction.id);
    expect(afterDelAssign.log.some((f) => f.id === assignAction.id)).toBe(false);
    expect(afterDelAssign.evaluation.players.find((p) => p.playerId === 'seat_1')?.roles).toEqual([]);
    expect(getActivePrompt(afterDelAssign)?.promptId).toBe('assign:slot_Drogendealer');
  });

  it('supports keep-table new round, separate layout undo, inline edit/replace, partial assign, and unused latecomer deletion', () => {
    let s = createInitialStore();
    s = addSeat(s);
    s = addSeat(s);
    s = addSeat(s);
    s = addSeat(s);
    s = renamePlayer(s, 'seat_1', 'Lena');
    s = renamePlayer(s, 'seat_2', 'Max');

    // Separate layout undo works without touching player log
    const grp1 = s.roomLayout.groups.find((g) => g.seatIds.includes('seat_1'))!.id;
    s = joinSeatGroup(s, 'seat_2', grp1, 1);
    s = setSeatGroupRotation(s, grp1, 45);
    expect(s.roomLayout.groups.find((g) => g.id === grp1)?.rotation).toBe(45);
    expect(s.layoutUndoStack.length).toBe(2);

    s = undoLayoutChange(s);
    expect(s.roomLayout.groups.find((g) => g.id === grp1)?.rotation).toBe(0);
    s = undoLayoutChange(s);
    expect(s.roomLayout.groups.every((g) => g.seatIds.length === 1)).toBe(true);
    // Rebuild 2er sofa so we verify keep-table preserves it!
    s = joinSeatGroup(s, 'seat_2', grp1, 1);
    s = setSeatGroupRotation(s, grp1, 30);

    // Build 2x Werwolf + 1x Seher deck -> assign ONLY 1 of 2 Werwolf cards (partial assign)
    s = setDmView(s, 'deck');
    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Seher');
    s = startGame(s);

    expect(getActivePrompt(s)?.promptId).toBe('assign:slot_Werwolf');
    s = toggleTargetSelection(s, 'seat_1', 2);
    s = commitCurrentPrompt(s);
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_1')?.roles).toEqual(['Werwolf']);

    // Inline replace Night-1 Assign (Werwolf -> seat_2 instead of seat_1) without duplicating facts!
    s = selectPrompt(s, 'assign:slot_Werwolf:__assign__');
    expect(s.selectedTargetIds).toEqual(['seat_1']);
    s = toggleTargetSelection(s, 'seat_1', 2);
    s = toggleTargetSelection(s, 'seat_2', 2);
    s = commitCurrentPrompt(s);
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_1')?.roles).toEqual([]);
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_2')?.roles).toEqual(['Werwolf']);
    expect(
      s.log.filter((f) => f.kind === 'ActionLogged' && f.promptId === 'assign:slot_Werwolf').length,
    ).toBe(1);

    // Inline replace regular Night action (pack_hunt) & clearCompletedPrompt
    s = selectPrompt(s, 'pack_hunt:seat_2');
    s = toggleTargetSelection(s, 'seat_3', 1);
    s = commitCurrentPrompt(s);
    s = selectPrompt(s, 'pack_hunt:seat_2');
    expect(s.selectedTargetIds).toEqual(['seat_3']);
    s = toggleTargetSelection(s, 'seat_4', 1);
    s = commitCurrentPrompt(s);
    expect(
      s.log.filter((f) => f.kind === 'ActionLogged' && f.promptId === 'pack_hunt').length,
    ).toBe(1);
    const huntFact = s.log.find(
      (f): f is Extract<typeof f, { kind: 'ActionLogged' }> =>
        f.kind === 'ActionLogged' && f.promptId === 'pack_hunt',
    )!;
    expect(huntFact.targetIds).toEqual(['seat_4']);

    s = clearCompletedPrompt(s, 'pack_hunt:seat_2');
    expect(s.log.some((f) => f.kind === 'ActionLogged' && f.promptId === 'pack_hunt')).toBe(false);

    // Latecomer seat can be removed while unused, used seats cannot
    s = addSeat(s);
    expect(canRemoveSeatInGame(s, 'seat_5')).toBe(true);
    expect(canRemoveSeatInGame(s, 'seat_2')).toBe(false);
    s = removePlayer(s, 'seat_5');
    expect(s.evaluation.players.length).toBe(4);

    // Start new round keeping table (names, seats, sofas, and deck preserved; game state cleared!)
    const nextRound = startNewRoundKeepTable(s);
    expect(nextRound.activeView).toBe('deck');
    expect(nextRound.evaluation.currentPhase.day).toBe(0);
    expect(nextRound.evaluation.players.map((p) => p.playerId)).toEqual([
      'seat_1',
      'seat_2',
      'seat_3',
      'seat_4',
    ]);
    expect(nextRound.evaluation.players[0]?.name).toBe('Lena');
    expect(nextRound.evaluation.players.every((p) => p.roles.length === 0)).toBe(true);
    expect(nextRound.setupDeck.find((sl) => sl.roles[0] === 'Werwolf')?.count).toBe(2);
    expect(nextRound.roomLayout.groups.find((g) => g.id === grp1)?.rotation).toBe(30);
    expect(nextRound.roomLayout.groups.find((g) => g.id === grp1)?.seatIds).toEqual([
      'seat_1',
      'seat_2',
    ]);
  });

  it('supports 1-tap auto-commit, 2-tap aura inspect, timeline graph projection, time-travel rebase with causal conflict detection, and fork', () => {
    let s = createInitialStore();
    for (const name of ['Dealer', 'Wolf', 'Seher', 'Bauer']) {
      s = addPlayer(s, name);
    }
    s = assignRole(s, 'Dealer', 'Drogendealer');
    s = assignRole(s, 'Wolf', 'Werwolf');
    s = assignRole(s, 'Seher', 'Seher');
    s = assignRole(s, 'Bauer', 'Dorfbewohner');
    s = startGame(s);

    // 1. Non-aura 1..1 prompt (Drogendealer -> Bauer) auto-commits on 1 single tap!
    expect(getActivePrompt(s)?.promptId).toBe('give_drugs');
    s = selectOrAutoCommitTarget(s, 'Bauer');
    expect(getActivePrompt(s)?.promptId).toBe('pack_hunt');

    // 2-stage undo after auto-commit: Stage 1 restores Bauer selected, Stage 2 clears it, 1 tap re-commits
    s = undoLastFact(s);
    expect(getActivePrompt(s)?.promptId).toBe('give_drugs');
    expect(s.selectedTargetIds).toEqual(['Bauer']);
    s = undoLastFact(s);
    expect(s.selectedTargetIds).toEqual([]);
    s = selectOrAutoCommitTarget(s, 'Bauer');
    expect(getActivePrompt(s)?.promptId).toBe('pack_hunt');

    // 2. Pack hunt auto-commits -> moves to Seher
    s = selectOrAutoCommitTarget(s, 'Bauer');
    expect(getActivePrompt(s)?.promptId).toBe('seer_check');

    // 3. Aura prompt (Seher) does NOT auto-commit on 1st tap; 2nd tap on same seat commits & auto-advances to Dawn 1!
    s = selectOrAutoCommitTarget(s, 'Wolf');
    expect(getActivePrompt(s)?.promptId).toBe('seer_check');
    expect(s.selectedTargetIds).toEqual(['Wolf']);
    s = selectOrAutoCommitTarget(s, 'Wolf');
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });

    // Advance Dawn 1 -> Day 1 -> Vote 1 -> Niemand auto-skips empty Nightfall 1 straight to Night 2!
    s = advancePhase(s); // Day 1
    s = advancePhase(s); // Vote 1
    s = commitLynchVotes(s, []); // Auto-skips empty Nightfall 1 -> Night 2
    expect(s.evaluation.currentPhase).toEqual({ day: 2, stage: 'Night' });

    // Seher is alive in Night 2 and inspects Dealer
    s = selectPrompt(s, 'seer_check:Seher');
    s = selectOrAutoCommitTarget(s, 'Dealer');
    s = selectOrAutoCommitTarget(s, 'Dealer');
    const night2SeerFact = s.log.find(
      (f) => f.kind === 'ActionLogged' && f.at.day === 2 && f.promptId === 'seer_check',
    )!;
    const night1WolfFact = s.log.find(
      (f) => f.kind === 'ActionLogged' && f.at.day === 1 && f.promptId === 'pack_hunt',
    )!;

    // 4. Time-Travel Preview to Night 1 Werwolf attack -> Rebase target from Bauer to Seher!
    s = enterTimeTravel(s, night1WolfFact.id);
    const tt = getTimeTravelContext(s)!;
    expect(tt.editable).toBe(true);
    expect(tt.evalAfter.currentPhase).toEqual({ day: 1, stage: 'Night' });
    s = selectOrAutoCommitTarget(s, 'Seher');
    expect(s.selectedTargetIds).toEqual(['Seher']);

    s = rebaseTimeTravelFact(s);
    expect(s.timeTravelFactId).toBeNull();
    // Seher died at Dawn 1 after Rebase, Bauer survived!
    expect(s.evaluation.players.find((p) => p.playerId === 'Seher')?.alive).toBe(false);
    expect(s.evaluation.players.find((p) => p.playerId === 'Bauer')?.alive).toBe(true);

    // Causal conflict detector flags Night 2 Seher action in timeline nodes!
    const nodes = buildTimelineNodes(s);
    const night2Node = nodes.find((n) => n.factId === night2SeerFact.id)!;
    expect(night2Node.hasConflict).toBe(true);

    // 5. Fork from Night 1 Seher -> truncates Dawn 1..Night 2 cleanly!
    const night1SeerFact = s.log.find(
      (f) => f.kind === 'ActionLogged' && f.at.day === 1 && f.promptId === 'seer_check',
    )!;
    s = enterTimeTravel(s, night1SeerFact.id);
    s = forkFromTimeTravel(s);
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Night' });
    expect(s.log.some((f) => f.id === night2SeerFact.id)).toBe(false);
    expect(exitTimeTravel(s).timeTravelFactId).toBeNull();
  });

  it('delegates active on_drug prompt directly at end of Night and normalizes legacy Junkie/PostVote logs', () => {
    let s = createInitialStore();
    s = addPlayer(s, 'Dealer');
    s = assignRole(s, 'Dealer', 'Drogendealer');
    s = addPlayer(s, 'Wolf');
    s = assignRole(s, 'Wolf', 'Werwolf');
    s = addPlayer(s, 'Bauer');
    s = assignRole(s, 'Bauer', 'Dorfbewohner');
    s = addPlayer(s, 'Opfer');
    s = assignRole(s, 'Opfer', 'Dorfbewohner');

    s = startGame(s);
    s = selectOrAutoCommitTarget(s, 'Wolf'); // Dealer drugs Wolf
    s = selectOrAutoCommitTarget(s, 'Bauer'); // Wolf pack hunt attacks Bauer

    // Delegated on_drug(Werwolf) appears automatically at end of Night 1 without advancing phase!
    const drugPrompt = getActivePrompt(s);
    expect(drugPrompt?.promptId).toBe('on_drug:Werwolf:1');
    // Final tap auto-advances straight to Dawn 1!
    s = selectOrAutoCommitTarget(s, 'Opfer');
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(s.evaluation.players.find((p) => p.playerId === 'Bauer')?.alive).toBe(false);
    expect(s.evaluation.players.find((p) => p.playerId === 'Opfer')?.alive).toBe(false);

    // Legacy Junkie & PostVote log normalization on createInitialStore
    const legacyRaw = [
      { id: 'f_1', seq: 1, kind: 'PlayerAdded', playerId: 'Dealer', name: 'Dealer', seatIndex: 0 },
      { id: 'f_2', seq: 2, kind: 'RoleAssigned', playerId: 'Dealer', roleId: 'Drogendealer' },
      { id: 'f_3', seq: 3, kind: 'PlayerAdded', playerId: 'Wolf', name: 'Wolf', seatIndex: 1 },
      { id: 'f_4', seq: 4, kind: 'RoleAssigned', playerId: 'Wolf', roleId: 'Werwolf' },
      { id: 'f_5', seq: 5, kind: 'PlayerAdded', playerId: 'Dorfi', name: 'Dorfi', seatIndex: 2 },
      { id: 'f_6', seq: 6, kind: 'RoleAssigned', playerId: 'Dorfi', roleId: 'Dorfbewohner' },
      { id: 'f_7', seq: 7, kind: 'PhaseReached', at: { day: 1, stage: 'Night' } },
      { id: 'f_8', seq: 8, kind: 'PhaseReached', at: { day: 1, stage: 'Junkie' } },
      {
        id: 'f_9',
        seq: 9,
        kind: 'ActionLogged',
        at: { day: 1, stage: 'Junkie' },
        promptId: 'on_drug:Werwolf:1',
        actorId: 'Wolf',
        effectType: 'Wolfsbiss',
        emits: [{ kind: 'effect', effectType: 'Wolfsbiss' }],
        targetIds: ['Dorfi'],
      },
      { id: 'f_10', seq: 10, kind: 'PhaseReached', at: { day: 1, stage: 'Dawn' } },
      { id: 'f_11', seq: 11, kind: 'PhaseReached', at: { day: 1, stage: 'Day' } },
      { id: 'f_12', seq: 12, kind: 'PhaseReached', at: { day: 1, stage: 'Vote' } },
      { id: 'f_13', seq: 13, kind: 'PhaseReached', at: { day: 1, stage: 'PostVote' } },
    ] as unknown as Parameters<typeof createInitialStore>[0];

    const migrated = createInitialStore(legacyRaw);
    expect(migrated.log.some((f) => f.kind === 'PhaseReached' && (f.at.stage as string) === 'Junkie')).toBe(
      false,
    );
    expect(migrated.log.find((f) => f.id === 'f_9')?.kind).toBe('ActionLogged');
    const migratedAction = migrated.log.find((f) => f.id === 'f_9');
    if (migratedAction && 'at' in migratedAction) {
      expect(migratedAction.at.stage).toBe('Night');
    }
    expect(migrated.evaluation.currentPhase).toEqual({ day: 1, stage: 'Nightfall' });
    expect(migrated.evaluation.players.find((p) => p.playerId === 'Dorfi')?.alive).toBe(false);
  });

  it('auto-commits multi-target selections, fills passive Dorfbewohner automatically, emits timeline badges & keeps Nightfall when Vampirbiss is pending', () => {
    let s = createInitialStore();
    for (let i = 0; i < 6; i += 1) s = addSeat(s);
    s = addRoleFromCatalog(s, 'Drogendealer');
    s = addRoleFromCatalog(s, 'Amor');
    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Werwolf');
    expect(getPassiveFillSlot(s)?.roles).toEqual(['Dorfbewohner']);

    s = fillRemainingSeatsWithPassiveRole(s);
    expect(s.setupDeck.find((sl) => sl.roles[0] === 'Dorfbewohner')?.count).toBe(2);

    s = startGame(s);

    // 1. Single-tap Drogendealer assign -> seat_1; single-tap drug -> seat_6 (later auto-assigned Dorfbewohner!)
    s = selectOrAutoCommitTarget(s, 'seat_1');
    expect(getActivePrompt(s)?.promptId).toBe('give_drugs');
    s = selectOrAutoCommitTarget(s, 'seat_6');

    // 2. Single-tap Amor assign -> seat_2; multi-target 2..2 amor_link auto-commits on 2nd tap!
    expect(getActivePrompt(s)?.promptId).toBe('assign:slot_Amor');
    s = selectOrAutoCommitTarget(s, 'seat_2');
    expect(getActivePrompt(s)?.promptId).toBe('amor_link');
    s = selectOrAutoCommitTarget(s, 'seat_2');
    expect(getActivePrompt(s)?.promptId).toBe('amor_link');
    expect(s.selectedTargetIds).toEqual(['seat_2']);
    s = selectOrAutoCommitTarget(s, 'seat_5'); // 2nd tap -> auto-commits Amor!

    // 3. Multi-target 2x Werwolf assign auto-commits on 2nd tap, and remaining seat_5 & seat_6 auto-become Dorfbewohner!
    expect(getActivePrompt(s)?.promptId).toBe('assign:slot_Werwolf');
    s = selectOrAutoCommitTarget(s, 'seat_3');
    expect(s.selectedTargetIds).toEqual(['seat_3']);
    s = selectOrAutoCommitTarget(s, 'seat_4'); // 2nd tap -> auto-commits Wolves AND auto-assigns seat_5 & seat_6!

    expect(s.evaluation.players.find((p) => p.playerId === 'seat_5')?.roles).toEqual(['Dorfbewohner']);
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_6')?.roles).toEqual(['Dorfbewohner']);

    // Check timeline rail distinguishes Assign (+) and Action nodes
    const nodes = buildTimelineNodes(s);
    const assignNodes = nodes.filter((n) => n.kind === 'assign');
    const actionNode = nodes.find((n) => n.kind === 'action')!;
    expect(assignNodes[0]?.badge).toBe('+');
    expect(assignNodes[assignNodes.length - 1]?.icon).toBe('🌾');
    expect(actionNode.badge).toBeUndefined();

    // 4. Wolf pack_hunt -> seat_5 -> auto-advances to Dawn 1; Drugged seat_6 (Dorfbewohner) emits Spritzenproblem!
    expect(getActivePrompt(s)?.promptId).toBe('pack_hunt');
    s = selectOrAutoCommitTarget(s, 'seat_5');
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_5')?.alive).toBe(false);
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_2')?.alive).toBe(false); // Lover cascade!
    expect(s.evaluation.morningAnnouncements.some((m) => m.includes('Spritzenproblem'))).toBe(true);

    // Separate check 1: With Vampir in play, Vote with Niemand lynched STILL stops in Nightfall
    let vs = createInitialStore();
    for (const n of ['Vamp', 'Wolf', 'Dorfi']) vs = addPlayer(vs, n);
    vs = assignRole(vs, 'Vamp', 'Vampir');
    vs = assignRole(vs, 'Wolf', 'Werwolf');
    vs = assignRole(vs, 'Dorfi', 'Dorfbewohner');
    expect(hasNightfallRoleInGame(vs)).toBe(true);
    vs = startGame(vs);
    vs = selectOrAutoCommitTarget(vs, 'Dorfi'); // Vampirbiss
    vs = selectOrAutoCommitTarget(vs, 'Dorfi'); // Wolfsbiss -> Dawn 1 (Dorfi dies at Dawn)
    vs = advancePhase(vs); // Day 1
    vs = advancePhase(vs); // Vote 1
    vs = commitLynchVotes(vs, []); // Still stops in Nightfall 1 even with 0 deaths!
    expect(vs.evaluation.currentPhase).toEqual({ day: 1, stage: 'Nightfall' });

    // Separate check 2: Without Nightfall role in play, even a real Lynch skips empty Nightfall straight to Night 2 (while >=2 parties survive)
    let noVamp = createInitialStore();
    for (const n of ['W', 'A', 'B', 'C']) noVamp = addPlayer(noVamp, n);
    noVamp = assignRole(noVamp, 'W', 'Werwolf');
    noVamp = assignRole(noVamp, 'A', 'Dorfbewohner');
    noVamp = assignRole(noVamp, 'B', 'Dorfbewohner');
    noVamp = assignRole(noVamp, 'C', 'Dorfbewohner');
    expect(hasNightfallRoleInGame(noVamp)).toBe(false);
    noVamp = startGame(noVamp);
    noVamp = selectOrAutoCommitTarget(noVamp, 'A'); // Wolfsbiss -> Dawn 1
    noVamp = advancePhase(noVamp); // Day 1
    noVamp = advancePhase(noVamp); // Vote 1
    noVamp = commitLynchVotes(noVamp, ['B']); // No Vampire, W & C still alive -> skips empty Nightfall -> Night 2!
    expect(noVamp.evaluation.currentPhase).toEqual({ day: 2, stage: 'Night' });
    expect(noVamp.evaluation.players.find((p) => p.playerId === 'B')?.alive).toBe(false);
  });

  it('detects sole-faction win only when a single winning faction remains (no majority heuristic)', () => {
    let s = createInitialStore();
    for (const n of ['W1', 'W2', 'V1', 'WW']) s = addPlayer(s, n);
    s = assignRole(s, 'W1', 'Werwolf');
    s = assignRole(s, 'W2', 'Werwolf');
    s = assignRole(s, 'V1', 'Dorfbewohner');
    s = assignRole(s, 'WW', 'WeißerWolf');

    // 2 Wolves + 1 WeißerWolf vs 1 Villager -> still multiple parties alive -> null
    expect(detectSoleWinningFaction(s.ir, s.evaluation.players)).toBeNull();

    // Only Wolves (2x) alive (remove V1 and WW)
    const onlyWolves = s.evaluation.players.map((p) =>
      p.playerId === 'V1' || p.playerId === 'WW' ? { ...p, alive: false } : p,
    );
    expect(detectSoleWinningFaction(s.ir, onlyWolves)?.label).toBe('Wölfe gewinnen!');

    // Only WeißerWolf alive
    const onlySolo = s.evaluation.players.map((p) =>
      p.playerId !== 'WW' ? { ...p, alive: false } : p,
    );
    expect(detectSoleWinningFaction(s.ir, onlySolo)?.label).toBe('WeißerWolf gewinnt!');

    // Only 2 cross-faction lovers alive -> Liebespaar gewinnt!
    const crossLovers = s.evaluation.players.map((p) =>
      p.playerId === 'W1'
        ? { ...p, loversWith: ['V1'] }
        : p.playerId === 'V1'
          ? { ...p, loversWith: ['W1'] }
          : { ...p, alive: false },
    );
    expect(detectSoleWinningFaction(s.ir, crossLovers)?.label).toBe('Liebespaar gewinnt!');
  });

  it('supports 3-mode Seher toggle where drugged_reveal resolves differently within the same night', () => {
    let s = createInitialStore();
    expect(s.seerMode).toBe('drugged_reveal');

    for (const n of ['Dealer', 'Seher', 'Wolf', 'Dorfi']) s = addPlayer(s, n);
    s = assignRole(s, 'Dealer', 'Drogendealer');
    s = assignRole(s, 'Seher', 'Seher');
    s = assignRole(s, 'Wolf', 'Werwolf');
    s = assignRole(s, 'Dorfi', 'Dorfbewohner');
    s = startGame(s);

    // Give drugs to Seher, Wolf bites Dorfi
    s = selectOrAutoCommitTarget(s, 'Seher');
    s = selectOrAutoCommitTarget(s, 'Dorfi');

    // Normal seer_check in drugged_reveal -> Aura only (good / evil)!
    expect(getActivePrompt(s)?.promptId).toBe('seer_check');
    s = selectOrAutoCommitTarget(s, 'Wolf');
    s = selectOrAutoCommitTarget(s, 'Wolf');
    expect(s.evaluation.players.find((p) => p.playerId === 'Wolf')?.lastInspection?.signal).toBe('evil');

    // Drugged on_drug(Seher) in the VERY SAME Night -> Full Reveal (SeherVollLinse)!
    const drugSeer = getActivePrompt(s)!;
    expect(drugSeer.promptId).toBe('on_drug:Seher:1');
    s = selectOrAutoCommitTarget(s, 'Dealer');
    s = selectOrAutoCommitTarget(s, 'Dealer');
    const dealerInsp = s.evaluation.players.find((p) => p.playerId === 'Dealer')?.lastInspection;
    expect(dealerInsp?.signal).toBe('reveal');
    expect(dealerInsp?.label).toBe('💊 Drogendealer');

    // Switch mode dynamically to 'reveal' -> normal seer_check also reveals exact role (ByPlayer), while drugged stays ByHouse!
    s = setSeerMode(s, 'reveal');
    expect(s.ir.ambiguities).toEqual([]);
    expect(s.ir.targetModes['SeherLinse']).toBe('ByPlayer');
    expect(s.ir.targetModes['SeherVollLinse']).toBe('ByHouse');
    const revealCheck = s.evaluation.players.find((p) => p.playerId === 'Wolf')?.lastInspection;
    expect(revealCheck?.signal).toBe('reveal');
    expect(revealCheck?.label).toBe('🐺 Werwolf');

    // Switch mode dynamically to 'aura' -> even drugged scan is pure Aura!
    s = setSeerMode(s, 'aura');
    expect(s.ir.ambiguities).toEqual([]);
    expect(s.ir.targetModes['SeherLinse']).toBe('ByPlayer');
    expect(s.ir.targetModes['SeherVollLinse']).toBe('ByHouse');
  });

  it('handles delayed Vampirbiss Nightfall short victory, all-dead Draw, reactive empty pruning & clean Game-Over stop with Undo', () => {
    // 1. Delayed Vampirbiss killing the last survivor at Nightfall -> short victory for Dorf + stays at Nightfall 1 + Undo works
    let vs2 = createInitialStore();
    for (const n of ['Vamp', 'Dorfi']) vs2 = addPlayer(vs2, n);
    vs2 = assignRole(vs2, 'Vamp', 'Vampir');
    vs2 = assignRole(vs2, 'Dorfi', 'Dorfbewohner');
    vs2 = startGame(vs2);
    vs2 = selectOrAutoCommitTarget(vs2, 'Dorfi'); // Vampirbiss -> Dawn 1
    vs2 = advancePhase(vs2); // Day 1
    vs2 = advancePhase(vs2); // Vote 1
    vs2 = commitLynchVotes(vs2, ['Vamp']); // Evaluates Nightfall 1 -> Dorfi dies at Nightfall 1 -> 0 alive!

    expect(vs2.evaluation.currentPhase).toEqual({ day: 1, stage: 'Nightfall' });
    expect(vs2.evaluation.players.every((p) => !p.alive)).toBe(true);
    const nfOutcome = detectGameOutcome(vs2.ir, vs2.evaluation);
    expect(nfOutcome?.kind).toBe('win');
    expect(nfOutcome?.label).toBe('Dorf gewinnt!');
    expect(nfOutcome?.isShortVictory).toBe(true);
    expect(vs2.scheduledPrompts).toEqual([]);

    // advancePhase is blocked at Game Over, while undoLastFact cleanly rewinds!
    const blockedNext = advancePhase(vs2);
    expect(blockedNext.evaluation.currentPhase).toEqual({ day: 1, stage: 'Nightfall' });
    const afterUndo = undoLastFact(vs2);
    expect(afterUndo.evaluation.currentPhase.stage).not.toBe('Nightfall');

    // 2. Vampir dies at Dawn 1 while sole living Dorfi is already bittenPending -> immediate Dawn short victory
    let dawnOnlyDorfi = createInitialStore();
    for (const n of ['Vamp', 'Hexe', 'Dorfi']) dawnOnlyDorfi = addPlayer(dawnOnlyDorfi, n);
    dawnOnlyDorfi = assignRole(dawnOnlyDorfi, 'Vamp', 'Vampir');
    dawnOnlyDorfi = assignRole(dawnOnlyDorfi, 'Hexe', 'Hexe');
    dawnOnlyDorfi = assignRole(dawnOnlyDorfi, 'Hexe', 'Amor');
    dawnOnlyDorfi = assignRole(dawnOnlyDorfi, 'Dorfi', 'Dorfbewohner');
    dawnOnlyDorfi = startGame(dawnOnlyDorfi);
    dawnOnlyDorfi = selectOrAutoCommitTarget(dawnOnlyDorfi, 'Vamp');
    dawnOnlyDorfi = selectOrAutoCommitTarget(dawnOnlyDorfi, 'Hexe'); // Amor links Vamp <-> Hexe
    dawnOnlyDorfi = selectOrAutoCommitTarget(dawnOnlyDorfi, 'Dorfi'); // Vampirbiss -> Dorfi
    dawnOnlyDorfi = skipCurrentPrompt(dawnOnlyDorfi); // Hexe heal skip
    dawnOnlyDorfi = selectOrAutoCommitTarget(dawnOnlyDorfi, 'Vamp'); // Hexe poisons Vamp -> Dawn 1 kills Vamp AND Hexe (lover)!
    expect(dawnOnlyDorfi.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(dawnOnlyDorfi.evaluation.players.filter((p) => p.alive).map((p) => p.playerId)).toEqual(['Dorfi']);
    const dawnOutcome = detectGameOutcome(dawnOnlyDorfi.ir, dawnOnlyDorfi.evaluation);
    expect(dawnOutcome?.kind).toBe('win');
    expect(dawnOutcome?.label).toBe('Dorf gewinnt!');
    expect(dawnOutcome?.isShortVictory).toBe(true);

    // 3. Simultaneous all-dead at Dawn 1 (Wolf + Hexe kill each other) -> Draw + no dead bluff prompts + stop
    let mutualDraw = createInitialStore();
    for (const n of ['Wolf', 'Hexe']) mutualDraw = addPlayer(mutualDraw, n);
    mutualDraw = assignRole(mutualDraw, 'Wolf', 'Werwolf');
    mutualDraw = assignRole(mutualDraw, 'Hexe', 'Hexe');
    mutualDraw = startGame(mutualDraw);
    mutualDraw = selectOrAutoCommitTarget(mutualDraw, 'Hexe'); // Wolf attacks Hexe
    mutualDraw = skipCurrentPrompt(mutualDraw); // Hexe heal skip
    mutualDraw = selectOrAutoCommitTarget(mutualDraw, 'Wolf'); // Hexe poisons Wolf -> Dawn 1 (0 alive)
    expect(mutualDraw.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(mutualDraw.evaluation.players.every((p) => !p.alive)).toBe(true);
    const drawOutcome = detectGameOutcome(mutualDraw.ir, mutualDraw.evaluation);
    expect(drawOutcome).toEqual({
      kind: 'draw',
      icon: '💀',
      label: 'Unentschieden — Alle sind gestorben!',
    });
    expect(advancePhase(mutualDraw).evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(mutualDraw.scheduledPrompts).toEqual([]);

    // 4. Jäger dying with 0 remaining targets emits 0 reactive prompts & yields Draw cleanly
    let hunterDraw = createInitialStore();
    for (const n of ['Hunter', 'Wolf']) hunterDraw = addPlayer(hunterDraw, n);
    hunterDraw = assignRole(hunterDraw, 'Hunter', 'Jäger');
    hunterDraw = assignRole(hunterDraw, 'Wolf', 'Werwolf');
    hunterDraw = startGame(hunterDraw);
    hunterDraw = selectOrAutoCommitTarget(hunterDraw, 'Hunter'); // Wolf kills Hunter
    expect(getActivePrompt(hunterDraw)?.promptId).toBe('reveal_Jäger');
    hunterDraw = commitCurrentPrompt(hunterDraw); // Reveal Jäger -> auto-advances to Dawn 1
    expect(hunterDraw.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(hunterDraw.evaluation.reactivePrompts.length).toBe(1);
    hunterDraw = selectOrAutoCommitTarget(hunterDraw, 'Wolf'); // Jäger shoots Wolf -> 0 alive!
    expect(hunterDraw.evaluation.reactivePrompts.length).toBe(0);
    expect(hunterDraw.evaluation.players.every((p) => !p.alive)).toBe(true);
    expect(detectGameOutcome(hunterDraw.ir, hunterDraw.evaluation)?.kind).toBe('draw');
    expect(advancePhase(hunterDraw).evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });

    // 4b. Simultaneous death leaves 0 targets for Jäger -> reactivePrompt pruned immediately
    let zeroTargetHunter = createInitialStore();
    for (const n of ['Hunter', 'Wolf', 'Hexe']) zeroTargetHunter = addPlayer(zeroTargetHunter, n);
    zeroTargetHunter = assignRole(zeroTargetHunter, 'Hunter', 'Jäger');
    zeroTargetHunter = assignRole(zeroTargetHunter, 'Wolf', 'Werwolf');
    zeroTargetHunter = assignRole(zeroTargetHunter, 'Hexe', 'Hexe');
    zeroTargetHunter = assignRole(zeroTargetHunter, 'Hexe', 'Amor');
    zeroTargetHunter = startGame(zeroTargetHunter);
    zeroTargetHunter = selectOrAutoCommitTarget(zeroTargetHunter, 'Hunter');
    zeroTargetHunter = selectOrAutoCommitTarget(zeroTargetHunter, 'Hexe'); // Amor links Hunter <-> Hexe
    zeroTargetHunter = selectOrAutoCommitTarget(zeroTargetHunter, 'Hunter'); // Wolf bites Hunter
    zeroTargetHunter = skipCurrentPrompt(zeroTargetHunter); // Hexe heal skip
    zeroTargetHunter = selectOrAutoCommitTarget(zeroTargetHunter, 'Wolf'); // Hexe poisons Wolf
    zeroTargetHunter = commitCurrentPrompt(zeroTargetHunter); // reveal_Jäger -> Dawn 1: all 3 die!
    expect(zeroTargetHunter.evaluation.players.every((p) => !p.alive)).toBe(true);
    expect(zeroTargetHunter.evaluation.reactivePrompts.length).toBe(0);
    expect(detectGameOutcome(zeroTargetHunter.ir, zeroTargetHunter.evaluation)?.kind).toBe('draw');

    // 5. Sole-faction lynch win & Gerber lynch win stay on Vote 1 (do NOT advance into Night 2!)
    let voteWin = createInitialStore();
    for (const n of ['Wolf', 'Dorfi']) voteWin = addPlayer(voteWin, n);
    voteWin = assignRole(voteWin, 'Wolf', 'Werwolf');
    voteWin = assignRole(voteWin, 'Dorfi', 'Dorfbewohner');
    voteWin = startGame(voteWin);
    voteWin = skipCurrentPrompt(voteWin); // Wolf skips -> Dawn 1
    voteWin = advancePhase(voteWin); // Day 1
    voteWin = advancePhase(voteWin); // Vote 1
    voteWin = commitLynchVotes(voteWin, ['Wolf']);
    expect(voteWin.evaluation.currentPhase).toEqual({ day: 1, stage: 'Vote' });
    expect(detectGameOutcome(voteWin.ir, voteWin.evaluation)?.label).toBe('Dorf gewinnt!');
    expect(advancePhase(voteWin).evaluation.currentPhase).toEqual({ day: 1, stage: 'Vote' });

    let gerberWin = createInitialStore();
    for (const n of ['Gerber', 'Wolf', 'Dorfi']) gerberWin = addPlayer(gerberWin, n);
    gerberWin = assignRole(gerberWin, 'Gerber', 'Gerber');
    gerberWin = assignRole(gerberWin, 'Wolf', 'Werwolf');
    gerberWin = assignRole(gerberWin, 'Dorfi', 'Dorfbewohner');
    gerberWin = startGame(gerberWin);
    gerberWin = skipCurrentPrompt(gerberWin); // Wolf skips
    gerberWin = commitCurrentPrompt(gerberWin); // reveal_Gerber -> Dawn 1
    expect(gerberWin.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    gerberWin = advancePhase(gerberWin); // Day 1
    gerberWin = advancePhase(gerberWin); // Vote 1
    gerberWin = commitLynchVotes(gerberWin, ['Gerber']);
    expect(gerberWin.evaluation.currentPhase).toEqual({ day: 1, stage: 'Vote' });
    expect(detectGameOutcome(gerberWin.ir, gerberWin.evaluation)?.kind).toBe('win');
    expect(detectGameOutcome(gerberWin.ir, gerberWin.evaluation)?.label).toContain('Gerber');
    expect(advancePhase(gerberWin).evaluation.currentPhase).toEqual({ day: 1, stage: 'Vote' });
  });

  it('ignores cardless extra seats in win/draw outcome after Night 1 and supports Bugreport export & round-trip import', () => {
    // 1a. 6 seats, only 4 cards (Vampir, Werwolf, Hexe, Gerber; 0x Dorfbewohner) -> 2 seats remain roles: []
    // Hexe bitten at Nightfall -> leaves Gerber + 2 cardless seats -> Nightfall short victory!
    let s = createInitialStore();
    for (let i = 0; i < 6; i += 1) s = addSeat(s);
    for (const rId of ['Vampir', 'Werwolf', 'Hexe', 'Gerber']) {
      s = addRoleFromCatalog(s, rId);
    }
    s = startGame(s);
    s = selectOrAutoCommitTarget(s, 'seat_1'); // Vampir assign
    s = selectOrAutoCommitTarget(s, 'seat_4'); // Vampir bites Hexe
    s = selectOrAutoCommitTarget(s, 'seat_3'); // Werwolf assign
    s = selectOrAutoCommitTarget(s, 'seat_2'); // Werwolf attacks Gerber
    s = selectOrAutoCommitTarget(s, 'seat_4'); // Hexe assign
    s = selectOrAutoCommitTarget(s, 'seat_2'); // Hexe heals Gerber
    s = selectOrAutoCommitTarget(s, 'seat_3'); // Hexe poisons Werwolf
    s = selectOrAutoCommitTarget(s, 'seat_2'); // Gerber assign -> auto-advances to Dawn 1
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_5')?.roles).toEqual([]);
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_6')?.roles).toEqual([]);
    expect(detectGameOutcome(s.ir, s.evaluation)).toBeNull();
    s = advancePhase(s); // Day 1
    s = advancePhase(s); // Vote 1
    s = commitLynchVotes(s, ['seat_1']); // Lynch Vampir -> Nightfall 1 kills Hexe -> Gerber + 2 cardless seats!
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Nightfall' });
    expect(detectGameOutcome(s.ir, s.evaluation)?.kind).toBe('win');
    expect(detectGameOutcome(s.ir, s.evaluation)?.label).toBe('Dorf gewinnt!');
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_4')?.alive).toBe(false);

    // 1b. Exact scenario: 6 seats, only Gerber + Hexe + 2 cardless seats survive after Vampir & Werwolf die -> Dorf gewinnt!
    let gerberWitch = createInitialStore();
    for (let i = 0; i < 6; i += 1) gerberWitch = addSeat(gerberWitch);
    for (const rId of ['Vampir', 'Werwolf', 'Hexe', 'Gerber']) {
      gerberWitch = addRoleFromCatalog(gerberWitch, rId);
    }
    gerberWitch = startGame(gerberWitch);
    gerberWitch = selectOrAutoCommitTarget(gerberWitch, 'seat_1'); // Vampir assign
    gerberWitch = selectOrAutoCommitTarget(gerberWitch, 'seat_3'); // Vampir bites Werwolf (already dead by Dawn -> Nightfall empty)
    gerberWitch = selectOrAutoCommitTarget(gerberWitch, 'seat_3'); // Werwolf assign
    gerberWitch = selectOrAutoCommitTarget(gerberWitch, 'seat_2'); // Werwolf attacks Gerber
    gerberWitch = selectOrAutoCommitTarget(gerberWitch, 'seat_4'); // Hexe assign
    gerberWitch = selectOrAutoCommitTarget(gerberWitch, 'seat_2'); // Hexe heals Gerber
    gerberWitch = selectOrAutoCommitTarget(gerberWitch, 'seat_3'); // Hexe poisons Werwolf
    gerberWitch = selectOrAutoCommitTarget(gerberWitch, 'seat_2'); // Gerber assign -> Dawn 1
    expect(gerberWitch.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    gerberWitch = advancePhase(gerberWitch); // Day 1
    gerberWitch = advancePhase(gerberWitch); // Vote 1
    gerberWitch = commitLynchVotes(gerberWitch, ['seat_1']); // Lynch Vampir -> Nightfall 1 (empty)

    // Only Gerber (seat_2), Hexe (seat_4), and cardless seat_5 & seat_6 are alive!
    const outcome = detectGameOutcome(gerberWitch.ir, gerberWitch.evaluation);
    expect(outcome).toEqual({
      kind: 'win',
      icon: '🏘️',
      label: 'Dorf gewinnt!',
    });
    expect(gerberWitch.evaluation.currentPhase).toEqual({ day: 1, stage: 'Vote' });
    expect(gerberWitch.scheduledPrompts).toEqual([]);
    expect(advancePhase(gerberWitch).evaluation.currentPhase).toEqual({ day: 1, stage: 'Vote' });

    // 2. All assigned players die while 2 cardless seats remain -> Draw!
    let drawExtraSeats = createInitialStore();
    for (let i = 0; i < 4; i += 1) drawExtraSeats = addSeat(drawExtraSeats);
    drawExtraSeats = addRoleFromCatalog(drawExtraSeats, 'Werwolf');
    drawExtraSeats = addRoleFromCatalog(drawExtraSeats, 'Hexe');
    drawExtraSeats = startGame(drawExtraSeats);
    drawExtraSeats = selectOrAutoCommitTarget(drawExtraSeats, 'seat_1'); // Wolf assign
    drawExtraSeats = selectOrAutoCommitTarget(drawExtraSeats, 'seat_2'); // Wolf attacks Hexe
    drawExtraSeats = selectOrAutoCommitTarget(drawExtraSeats, 'seat_2'); // Hexe assign
    drawExtraSeats = skipCurrentPrompt(drawExtraSeats); // Hexe heal skip
    drawExtraSeats = selectOrAutoCommitTarget(drawExtraSeats, 'seat_1'); // Hexe poisons Wolf -> Dawn 1
    expect(drawExtraSeats.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    // seat_3 & seat_4 are still alive (cardless), while all role-bearing players died!
    expect(detectGameOutcome(drawExtraSeats.ir, drawExtraSeats.evaluation)).toEqual({
      kind: 'draw',
      icon: '💀',
      label: 'Unentschieden — Alle sind gestorben!',
    });
    expect(drawExtraSeats.scheduledPrompts).toEqual([]);

    // 3. Bugreport builder + round-trip import
    const report = buildDebugReport(
      gerberWitch,
      '  Gerber und Hexe leben noch mit 2 leeren Plätzen  ',
      {
        appVersion: '0.9.4',
        exportedAt: '2026-12-16T05:50:00.000Z',
        environment: {
          userAgent: 'TestUA',
          viewport: { width: 390, height: 844 },
        },
      },
    );
    expect(report.schema).toBe('werwolf-dm-bugreport/v1');
    expect(report.appVersion).toBe('0.9.4');
    expect(report.feedback).toBe('Gerber und Hexe leben noch mit 2 leeren Plätzen');
    expect(report.log).toEqual(gerberWitch.log);
    expect(report.snapshot.gameOutcome).toEqual({
      kind: 'win',
      icon: '🏘️',
      label: 'Dorf gewinnt!',
    });
    expect(report.snapshot.players.length).toBe(6);
    expect(formatDebugReportFilename(new Date('2026-12-16T06:45:00'))).toBe(
      'werwolf-dm-bugreport-2026-12-16-0645.json',
    );

    const parsedReport = parseImportedLogOrReport(JSON.parse(JSON.stringify(report)));
    expect(parsedReport).not.toBeNull();
    expect(parsedReport?.facts.length).toBe(gerberWitch.log.length);
    expect(parsedReport?.config?.setupDeck?.some((sl) => sl.roles[0] === 'Gerber' && sl.count === 1)).toBe(
      true,
    );

    const parsedRaw = parseImportedLogOrReport(JSON.parse(JSON.stringify(gerberWitch.log)));
    expect(parsedRaw?.facts.length).toBe(gerberWitch.log.length);
    expect(parseImportedLogOrReport({ schema: 'wrong' })).toBeNull();
  });

  it('disables roleless geometry seats everywhere except role assignment once assignments complete', () => {
    // 1. Progressive Night-1 assignment with 6 seats & 4 cards (Vampir, Werwolf, Jäger, Gerber)
    let s = createInitialStore();
    for (let i = 0; i < 6; i += 1) s = addSeat(s);
    for (const rId of ['Vampir', 'Werwolf', 'Jäger', 'Gerber']) {
      s = addRoleFromCatalog(s, rId);
    }
    s = startGame(s);

    // Role assign prompts include roleless seats!
    const vampAssign = getActivePrompt(s)!;
    expect(vampAssign.isRoleAssign).toBe(true);
    expect(vampAssign.allowedTargetIds).toContain('seat_5');
    s = selectOrAutoCommitTarget(s, 'seat_1'); // Vampir assign

    // While Werwolf/Jäger/Gerber assigns remain open, Night 1 Vampir bite can target unassigned seats
    const vampBiteN1 = getActivePrompt(s)!;
    expect(vampBiteN1.promptId).toBe('vampire_pack_bite');
    expect(vampBiteN1.allowedTargetIds).toContain('seat_5');
    s = selectOrAutoCommitTarget(s, 'seat_4'); // Vampir bites seat_4 (later Gerber)

    // Assign Werwolf -> seat_2, Wolf kills Jäger (seat_3) after Jäger is assigned later? Assign Werwolf first:
    s = selectOrAutoCommitTarget(s, 'seat_2'); // Werwolf assign
    s = selectOrAutoCommitTarget(s, 'seat_3'); // Wolf bites seat_3 (soon Jäger)
    s = selectOrAutoCommitTarget(s, 'seat_3'); // Jäger assign
    s = selectOrAutoCommitTarget(s, 'seat_4'); // Gerber assign -> all slots filled -> auto-advances to Dawn 1!

    // At Dawn 1, reactive Jäger shot prompt MUST exclude roleless seat_5 & seat_6!
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    const hunterPrompt = getActivePrompt(s)!;
    expect(hunterPrompt.promptId).toBe('jäger_schuss');
    expect(hunterPrompt.allowedTargetIds).not.toContain('seat_5');
    expect(hunterPrompt.allowedTargetIds).not.toContain('seat_6');
    expect(hunterPrompt.allowedTargetIds).toEqual(['seat_1', 'seat_2', 'seat_4']);

    s = skipCurrentPrompt(s); // Skip hunter shot -> still Day/Vote
    s = advancePhase(s); // Day 1
    s = advancePhase(s); // Vote 1
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Vote' });

    // Roleless seats CANNOT be lynched or toggled in Vote!
    const afterToggleEmpty = toggleLynchTarget(s, 'seat_5');
    expect(afterToggleEmpty.selectedLynchIds).toEqual([]);
    const afterCommitEmpty = commitLynchVotes(s, ['seat_5']);
    expect(afterCommitEmpty.evaluation.currentPhase).toEqual({ day: 1, stage: 'Vote' });
    expect(afterCommitEmpty.evaluation.lynchesUsedToday).toBe(0);

    // Pre-assigned setup with 2 extra roleless seats disables seat_5/seat_6 right from Night 1 step 1
    let pre = createInitialStore();
    for (let i = 0; i < 5; i += 1) pre = addSeat(pre);
    pre = assignRole(pre, 'seat_1', 'Werwolf');
    pre = assignRole(pre, 'seat_2', 'Hexe');
    pre = assignRole(pre, 'seat_3', 'Dorfbewohner');
    pre = startGame(pre);
    const packPrompt = getActivePrompt(pre)!;
    expect(packPrompt.promptId).toBe('pack_hunt');
    expect(packPrompt.allowedTargetIds).toEqual(['seat_2', 'seat_3']);
    expect(packPrompt.allowedTargetIds).not.toContain('seat_4');
    expect(packPrompt.allowedTargetIds).not.toContain('seat_5');
  });

  it('supports drugged Zuhälter Move(target) via 2-tap auto-commit, 1-gesture drag-drop D -> E, and timeline arrow label', () => {
    const setupBase = () => {
      let s = createInitialStore();
      for (const n of ['Dealer', 'Zoe', 'Worker', 'HostB', 'GuestD', 'HostE', 'Wolf']) {
        s = addPlayer(s, n);
      }
      s = assignRole(s, 'Dealer', 'Drogendealer');
      s = assignRole(s, 'Zoe', 'Zuhälter');
      s = assignRole(s, 'Worker', 'Dorfbewohner');
      s = assignRole(s, 'HostB', 'Dorfbewohner');
      s = assignRole(s, 'GuestD', 'Dorfbewohner');
      s = assignRole(s, 'HostE', 'Dorfbewohner');
      s = assignRole(s, 'Wolf', 'Werwolf');
      s = startGame(s);
      s = selectOrAutoCommitTarget(s, 'Zoe'); // give_drugs -> Zoe
      s = selectOrAutoCommitTarget(s, 'Worker'); // pimp_designate -> Worker
      s = selectOrAutoCommitTarget(s, 'HostB'); // pimp_move -> Worker to HostB
      s = selectOrAutoCommitTarget(s, 'HostB'); // pack_hunt -> HostB
      return s;
    };

    // 1. 2-tap flow: tap GuestD (1/2) -> tap HostE (2/2 auto-commits!)
    let twoTap = setupBase();
    const drugPrompt = getActivePrompt(twoTap)!;
    expect(drugPrompt.promptId).toBe('on_drug:Zuhälter:1');
    expect(drugPrompt.prompt.select).toEqual({ min: 2, max: 2, pool: 'alive' });

    twoTap = selectOrAutoCommitTarget(twoTap, 'GuestD');
    expect(twoTap.selectedTargetIds).toEqual(['GuestD']);
    expect(twoTap.evaluation.currentPhase).toEqual({ day: 1, stage: 'Night' });

    twoTap = selectOrAutoCommitTarget(twoTap, 'HostE');
    expect(twoTap.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(twoTap.evaluation.players.find((p) => p.playerId === 'Worker')?.inHouseId).toBe('HostB');
    expect(twoTap.evaluation.players.find((p) => p.playerId === 'GuestD')?.inHouseId).toBe('HostE');

    const tlNode = buildTimelineNodes(twoTap).find(
      (n) => n.kind === 'action' && n.promptKey === 'on_drug:Zuhälter:1:Zoe',
    );
    expect(tlNode?.shortLabel).toBe('#5→#6');
    expect(tlNode?.title).toContain('GuestD → HostE');

    // 2. 1-gesture spatial drag-and-drop: commitSpatialDrop(['GuestD', 'HostE'], true)
    let dragDrop = setupBase();
    dragDrop = commitSpatialDrop(dragDrop, ['GuestD', 'HostE'], true);
    expect(dragDrop.evaluation.currentPhase).toEqual({ day: 1, stage: 'Dawn' });
    expect(dragDrop.evaluation.players.find((p) => p.playerId === 'Worker')?.inHouseId).toBe('HostB');
    expect(dragDrop.evaluation.players.find((p) => p.playerId === 'GuestD')?.inHouseId).toBe('HostE');
    expect(dragDrop.evaluation.edges.find((e) => e.effectType === 'Move(target)')).toMatchObject({
      subjectPlayerId: 'GuestD',
      toTargetIds: ['HostE'],
      category: 'visit',
    });
  });

  it('stamps fact timestamps, computes duration, logs edits/rebases/swaps/undos into auditLog, and preserves them in DebugReport', () => {
    let s = createInitialStore();
    for (let i = 0; i < 4; i += 1) s = addSeat(s);
    expect(s.log.every((f) => typeof f.ts === 'number')).toBe(true);

    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Hexe');
    s = startGame(s);
    expect(typeof computeGameDurationMs(s.log)).toBe('number');

    s = selectOrAutoCommitTarget(s, 'seat_1'); // assign Werwolf -> seat_1
    s = selectOrAutoCommitTarget(s, 'seat_2'); // pack_hunt -> seat_2
    s = undoLastFact(s); // audit: undo
    expect(s.auditLog.some((a) => a.kind === 'undo')).toBe(true);

    s = selectOrAutoCommitTarget(s, 'seat_3'); // re-commit pack_hunt -> seat_3? wait undo keeps seat_2 selected (pre-apply!)
    const huntFact = s.log.find((f) => f.kind === 'ActionLogged' && f.promptId === 'pack_hunt')!;
    s = enterTimeTravel(s, huntFact.id);
    s = toggleTargetSelection(s, 'seat_4', 1);
    s = rebaseTimeTravelFact(s); // audit: rebase
    expect(s.auditLog.some((a) => a.kind === 'rebase')).toBe(true);

    const report = buildDebugReport(s, 'Audit check', { appVersion: '0.9.9' });
    expect(report.auditLog?.length).toBe(s.auditLog.length);
    expect(typeof report.durationMs).toBe('number');
    const parsed = parseImportedLogOrReport(JSON.parse(JSON.stringify(report)));
    expect(parsed?.auditLog?.length).toBe(s.auditLog.length);

    const dur = computeGameDurationMs([
      { id: 'a', seq: 1, ts: 1000, kind: 'PlayerAdded', playerId: 'p1', name: '', seatIndex: 0 },
      { id: 'b', seq: 2, ts: 5000, kind: 'PhaseReached', at: { day: 1, stage: 'Night' } },
      { id: 'c', seq: 3, ts: 125000, kind: 'PhaseReached', at: { day: 1, stage: 'Dawn' } },
    ]);
    expect(dur).toBe(120000);
    expect(computeGameDurationMs([])).toBeNull();
  });

  it('supports whole-room rotation (with layout undo) and preserves upright coordinates', () => {
    let s = createInitialStore();
    for (let i = 0; i < 4; i += 1) s = addSeat(s);
    const before = computeGroupSeatWorldPositions(s.roomLayout.groups, 4, 0);
    expect(before['seat_1']).toMatchObject({ x: 270, y: 70 });

    s = setRoomRotation(s, 90);
    expect(s.roomLayout.roomRotation).toBe(90);
    const rot90 = computeGroupSeatWorldPositions(s.roomLayout.groups, 4, s.roomLayout.roomRotation);
    expect(rot90['seat_1']).toMatchObject({ x: 470, y: 270 });

    s = rotateRoom(s, 45);
    expect(s.roomLayout.roomRotation).toBe(135);
    s = undoLayoutChange(s);
    expect(s.roomLayout.roomRotation).toBe(90);
    s = resetSeatsToCircle(s);
    expect(s.roomLayout.roomRotation).toBe(0);
  });

  it('migrates role activity automatically on assign rebase and supports seat hot-swapping with zero conflicts', () => {
    // 1. Reproduce Aaron's real-game case: assign Dorfmatratze to #12, visit #1, then rebase assign to #11!
    let s = createInitialStore();
    for (let i = 0; i < 4; i += 1) s = addSeat(s);
    s = addRoleFromCatalog(s, 'Dorfmatratze');
    s = addRoleFromCatalog(s, 'Werwolf');
    s = startGame(s);
    s = selectOrAutoCommitTarget(s, 'seat_2'); // assign Dorfmatratze -> seat_2
    s = selectOrAutoCommitTarget(s, 'seat_1'); // visit_house -> seat_1 (actorId = seat_2)

    const assignFact = s.log.find(
      (f) => f.kind === 'ActionLogged' && f.promptId === 'assign:slot_Dorfmatratze',
    )!;
    s = enterTimeTravel(s, assignFact.id);
    const ttAssign = getTimeTravelContext(s)!;
    expect(ttAssign.editHint).toContain('Rollen-Zuweisung ändern');
    s = toggleTargetSelection(s, 'seat_2', 1);
    s = toggleTargetSelection(s, 'seat_3', 1);
    s = rebaseTimeTravelFact(s);

    // Dorfmatratze role & visit_house actor both migrated cleanly from seat_2 -> seat_3!
    const visitAfter = s.log.find((f) => f.kind === 'ActionLogged' && f.promptId === 'visit_house')!;
    expect(visitAfter.kind === 'ActionLogged' && visitAfter.actorId).toBe('seat_3');
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_3')?.roles).toContain('Dorfmatratze');
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_2')?.roles).not.toContain('Dorfmatratze');
    expect(s.lastNotice).toContain('1 Folge-Aktion(en) mitverschoben');

    // Also verify rebaseTimeTravelActor repairs actor mismatch directly
    const badLog = s.log.map((f) =>
      f.id === visitAfter.id && f.kind === 'ActionLogged' ? { ...f, actorId: 'seat_2' } : f,
    );
    let broken = enterTimeTravel({ ...s, log: badLog }, visitAfter.id);
    const ttBad = getTimeTravelContext(broken)!;
    expect(ttBad.hasConflict).toBe(true);
    expect(ttBad.suggestedActorId).toBe('seat_3');
    const repaired = rebaseTimeTravelActor(broken, 'seat_3');
    expect(
      repaired.log.find((f) => f.id === visitAfter.id && f.kind === 'ActionLogged' && f.actorId === 'seat_3'),
    ).toBeDefined();

    // 2. Seat hot-swapping preserves roles, sofa layout & history with 0 conflicts
    let swap = createInitialStore();
    for (let i = 0; i < 4; i += 1) swap = addSeat(swap);
    swap = joinSeatGroup(swap, 'seat_2', 'grp_seat_1', 1); // Sofa [seat_1, seat_2]
    swap = assignRole(swap, 'seat_1', 'Werwolf');
    swap = swapSeatsHot(swap, 'seat_1', 'seat_3');
    expect(swap.roomLayout.groups.find((g) => g.seatIds.length === 2)?.seatIds).toEqual([
      'seat_3',
      'seat_2',
    ]);
    expect(swap.evaluation.players[0]?.playerId).toBe('seat_3');
    expect(swap.evaluation.players[2]?.playerId).toBe('seat_1');
    expect(swap.evaluation.players.find((p) => p.playerId === 'seat_1')?.roles).toContain('Werwolf');
    expect(swap.auditLog.some((a) => a.kind === 'seat_swap')).toBe(true);
  });

  it('supports Deck Builder Check Mode (x/y, cancel, apply, startGameFromDeck) and wakeOverlayEnabled persistence', () => {
    let s = createInitialStore();
    for (let i = 0; i < 3; i += 1) s = addSeat(s);
    s = addRoleFromCatalog(s, 'Werwolf');
    s = addRoleFromCatalog(s, 'Hexe');
    s = addRoleFromCatalog(s, 'Seher');

    // Toggle wake overlay & check DebugReport round-trip
    expect(s.wakeOverlayEnabled).toBe(false);
    s = toggleWakeOverlay(s);
    expect(s.wakeOverlayEnabled).toBe(true);
    const rep = buildDebugReport(s, 'wake test');
    expect(rep.config.wakeOverlayEnabled).toBe(true);
    expect(parseImportedLogOrReport(JSON.parse(JSON.stringify(rep)))?.config?.wakeOverlayEnabled).toBe(
      true,
    );

    // Enter check mode -> cancel leaves original counts untouched
    s = enterDeckCheckMode(s);
    expect(s.deckCheck.active).toBe(true);
    s = adjustDeckCheckCount(s, 'slot_Werwolf', 1);
    s = cancelDeckCheckMode(s);
    expect(s.deckCheck.active).toBe(false);
    expect(s.setupDeck.find((sl) => sl.id === 'slot_Werwolf')?.count).toBe(1);

    // Enter check mode -> count different deck -> startGameFromDeck applies & starts Night 1
    s = enterDeckCheckMode(s);
    s = adjustDeckCheckCount(s, 'slot_Werwolf', 1);
    s = adjustDeckCheckCount(s, 'slot_Werwolf', 1);
    s = adjustDeckCheckCount(s, 'slot_Werwolf', -1); // 1
    s = adjustDeckCheckCount(s, 'slot_Hexe', 1); // 1
    s = adjustDeckCheckCount(s, 'slot_Guard', 1); // 1 (replaced Seher!)
    s = startGameFromDeck(s);
    expect(s.deckCheck.active).toBe(false);
    expect(s.setupDeck.find((sl) => sl.id === 'slot_Guard')?.count).toBe(1);
    expect(s.setupDeck.find((sl) => sl.id === 'slot_Seher')?.count).toBe(0);
    expect(s.evaluation.currentPhase).toEqual({ day: 1, stage: 'Night' });

    // Standalone applyDeckCheckCounts before start
    let a = createInitialStore();
    a = addRoleFromCatalog(a, 'Werwolf');
    a = enterDeckCheckMode(a);
    a = adjustDeckCheckCount(a, 'slot_Vampir', 1);
    a = applyDeckCheckCounts(a);
    expect(a.deckCheck.active).toBe(false);
    expect(a.setupDeck.find((sl) => sl.id === 'slot_Vampir')?.count).toBe(1);
    expect(a.setupDeck.find((sl) => sl.id === 'slot_Werwolf')?.count).toBe(0);
  });

  it('supports Assign-Conflict Shortcut (reassign previous role + migrate activity, preserve multi-card selection, keep-both, and pre-assigned roles)', () => {
    // 1. Single-role assign conflict during Night 1:
    // Assign Dorfmatratze -> seat_2, log visit_house (seat_2 -> seat_1), then during assign:slot_Werwolf tap seat_2!
    let s = createInitialStore();
    for (let i = 0; i < 5; i += 1) s = addSeat(s);
    s = addRoleFromCatalog(s, 'Dorfmatratze');
    s = addRoleFromCatalog(s, 'Werwolf');
    s = startGame(s);
    s = selectOrAutoCommitTarget(s, 'seat_2'); // assign Dorfmatratze -> seat_2
    s = selectOrAutoCommitTarget(s, 'seat_1'); // visit_house -> seat_1 (actorId = seat_2)

    expect(getActivePrompt(s)?.promptId).toBe('assign:slot_Werwolf');
    s = openAssignConflict(s, 'seat_2');
    expect(s.pendingRoleReassign).toMatchObject({
      step: 'confirm',
      seatId: 'seat_2',
      prevRoles: ['Dorfmatratze'],
      currentAssignRoles: ['Werwolf'],
    });
    expect(s.pendingRoleReassign?.allowedNewHolderIds).toEqual(['seat_1', 'seat_3', 'seat_4', 'seat_5']);

    // Cancel clears pendingRoleReassign cleanly
    const cancelled = cancelAssignConflict(s);
    expect(cancelled.pendingRoleReassign).toBeNull();

    // Reassign Dorfmatratze from seat_2 -> seat_3
    s = startAssignConflictReassign(s);
    expect(s.pendingRoleReassign?.step).toBe('pick_new_holder');
    s = completeRoleReassign(s, 'seat_3');
    expect(s.pendingRoleReassign).toBeNull();
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_3')?.roles).toEqual(['Dorfmatratze']);
    expect(s.evaluation.players.find((p) => p.playerId === 'seat_2')?.roles).toEqual(['Werwolf']);
    const visit = s.log.find((f) => f.kind === 'ActionLogged' && f.promptId === 'visit_house')!;
    expect(visit.kind === 'ActionLogged' && visit.actorId).toBe('seat_3');
    expect(s.auditLog.some((a) => a.kind === 'rebase' && a.summary.includes('Rolle umgesetzt'))).toBe(true);
    expect(getActivePrompt(s)?.promptId).toBe('pack_hunt');

    // 2. Multi-card assign (Werwolf 2×) preserves already-selected seat_4 while reassigning seat_2 -> seat_3
    let m = createInitialStore();
    for (let i = 0; i < 5; i += 1) m = addSeat(m);
    m = addRoleFromCatalog(m, 'Dorfmatratze');
    m = addRoleFromCatalog(m, 'Werwolf');
    m = addRoleFromCatalog(m, 'Werwolf'); // 2× Werwolf
    m = startGame(m);
    m = selectOrAutoCommitTarget(m, 'seat_2'); // assign Dorfmatratze -> seat_2
    m = selectOrAutoCommitTarget(m, 'seat_1'); // visit_house -> seat_1
    m = selectOrAutoCommitTarget(m, 'seat_4'); // 1st Werwolf selected (1/2)
    expect(m.selectedTargetIds).toEqual(['seat_4']);
    m = openAssignConflict(m, 'seat_2');
    expect(m.pendingRoleReassign?.preservedTargets).toEqual(['seat_4']);
    expect(m.pendingRoleReassign?.allowedNewHolderIds).not.toContain('seat_4');
    m = startAssignConflictReassign(m);
    m = completeRoleReassign(m, 'seat_3');
    // Both seat_4 AND seat_2 should now be Werwolf (auto-committed 2/2!), Dorfmatratze on seat_3!
    expect(m.evaluation.players.find((p) => p.playerId === 'seat_3')?.roles).toEqual(['Dorfmatratze']);
    expect(m.evaluation.players.find((p) => p.playerId === 'seat_4')?.roles).toEqual(['Werwolf']);
    expect(m.evaluation.players.find((p) => p.playerId === 'seat_2')?.roles).toEqual(['Werwolf']);

    // 3. Keep-both option intentionally gives both roles to seat_2
    let k = createInitialStore();
    for (let i = 0; i < 4; i += 1) k = addSeat(k);
    k = addRoleFromCatalog(k, 'Dorfmatratze');
    k = addRoleFromCatalog(k, 'Werwolf');
    k = startGame(k);
    k = selectOrAutoCommitTarget(k, 'seat_2');
    k = selectOrAutoCommitTarget(k, 'seat_1');
    k = openAssignConflict(k, 'seat_2');
    k = confirmAssignConflictKeepBoth(k);
    expect(k.pendingRoleReassign).toBeNull();
    expect(k.evaluation.players.find((p) => p.playerId === 'seat_2')?.roles).toEqual([
      'Dorfmatratze',
      'Werwolf',
    ]);

    // 4. Pre-assigned role (no assign:* ActionLogged fact) can also be reassigned cleanly
    let pre = createInitialStore();
    for (let i = 0; i < 4; i += 1) pre = addSeat(pre);
    pre = assignRole(pre, 'seat_2', 'Dorfmatratze');
    pre = addRoleFromCatalog(pre, 'Werwolf');
    pre = startGame(pre);
    pre = selectPrompt(pre, 'visit_house:seat_2');
    pre = selectOrAutoCommitTarget(pre, 'seat_1'); // visit_house -> seat_1
    expect(getActivePrompt(pre)?.promptId).toBe('assign:slot_Werwolf');
    pre = openAssignConflict(pre, 'seat_2');
    expect(pre.pendingRoleReassign?.prevAssignFactId).toBeNull();
    pre = startAssignConflictReassign(pre);
    pre = completeRoleReassign(pre, 'seat_3');
    expect(pre.evaluation.players.find((p) => p.playerId === 'seat_3')?.roles).toEqual(['Dorfmatratze']);
    expect(pre.evaluation.players.find((p) => p.playerId === 'seat_2')?.roles).toEqual(['Werwolf']);
    const preVisit = pre.log.find((f) => f.kind === 'ActionLogged' && f.promptId === 'visit_house')!;
    expect(preVisit.kind === 'ActionLogged' && preVisit.actorId).toBe('seat_3');
  });

  it('logs seat moves, sofas, rotations (coalesced), reorders, removals & deck changes into auditLog, and reconstructs full player state in Time-Travel after game end', () => {
    let s = createInitialStore();
    for (let i = 0; i < 4; i += 1) s = addSeat(s);

    // Seat & layout audit entries
    s = moveSeatToFreeSpace(s, 'seat_1', 120, 140);
    s = joinSeatGroup(s, 'seat_2', 'grp_seat_1', 1);
    const sofaId = s.roomLayout.groups.find((g) => g.seatIds.length === 2)!.id;
    s = moveSeatGroup(s, sofaId, 200, 220);
    s = setSeatGroupRotation(s, sofaId, 45);
    s = ungroupSeatGroup(s, sofaId);
    s = setRoomRotation(s, 30);
    s = setRoomRotation(s, 90); // should coalesce into 1 room_rotate entry: 0° -> 90°!
    expect(s.auditLog.filter((a) => a.kind === 'room_rotate').length).toBe(1);
    expect(s.auditLog.find((a) => a.kind === 'room_rotate')?.summary).toBe('Raum gedreht: 0° → 90°');

    s = resetSeatsToCircle(s);
    s = undoLayoutChange(s);
    s = reorderSeatPosition(s, 'seat_3', 'seat_1', 'before');
    s = removePlayer(s, 'seat_4');

    // Deck change audit entries
    s = loadFreiburgDeckPreset(s);
    s = clearDeck(s);
    s = addRoleFromCatalog(s, 'Werwolf');
    s = enterDeckCheckMode(s);
    s = adjustDeckCheckCount(s, 'slot_Vampir', 1);
    s = applyDeckCheckCounts(s);

    const kinds = new Set(s.auditLog.map((a) => a.kind));
    expect(kinds.has('seat_layout')).toBe(true);
    expect(kinds.has('seat_reorder')).toBe(true);
    expect(kinds.has('room_rotate')).toBe(true);
    expect(kinds.has('deck_change')).toBe(true);

    const rep = buildDebugReport(s, 'complete audit');
    expect(rep.auditLog?.length).toBe(s.auditLog.length);

    // Time-Travel historical player-state reconstruction AFTER game end:
    let g = createInitialStore();
    for (const n of ['W', 'D', 'M']) g = addPlayer(g, n);
    g = assignRole(g, 'W', 'Werwolf');
    g = assignRole(g, 'D', 'Dorfbewohner');
    g = assignRole(g, 'M', 'Dorfmatratze');
    g = startGame(g);
    g = selectOrAutoCommitTarget(g, 'D'); // M visits D
    g = selectOrAutoCommitTarget(g, 'D'); // W bites D -> Dawn 1 (D & M die, W wins!)
    expect(g.evaluation.players.find((p) => p.playerId === 'D')?.alive).toBe(false);
    expect(g.evaluation.players.find((p) => p.playerId === 'M')?.alive).toBe(false);

    const visitFact = g.log.find((f) => f.kind === 'ActionLogged' && f.promptId === 'visit_house')!;
    const tt = getTimeTravelContext(enterTimeTravel(g, visitFact.id))!;
    expect(tt.evalAfter.players.find((p) => p.playerId === 'D')?.alive).toBe(true);
    expect(tt.evalAfter.players.find((p) => p.playerId === 'M')?.alive).toBe(true);
    expect(tt.evalAfter.players.find((p) => p.playerId === 'M')?.inHouseId).toBe('D');
  });
});
