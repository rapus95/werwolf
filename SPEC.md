# Stuhlkreis — Architektur- & DSL-Spezifikation (v0.2)

**Stuhlkreis** ist eine lokale, offline-fähige PWA als Spielleiter-Assistent (DM-Assistent) für Werwolf- und Social-Deduction-Runden im Sitzkreis.

## 1. Kernprinzipien

1. **No-OOP Structs & reine Funktionen:** Alle Datenstrukturen in `src/engine/`, `src/dsl/` und `src/store/` sind unveränderliche `readonly`-Typen und Discriminated Unions (keine `class`-Deklarationen).
2. **Stratifiziertes Bottom-Up-Fixpunkt-Modell (Datalog-Stil):**
   - Gespeichert wird ausschließlich ein append-only-Log unveränderlicher `GroundFact`s.
   - Die Engine evaluiert das Log vorwärts durch 5 klar getrennte Straten:
     - **Stratum 0 (Basis & Persistenz):** Spieler, Rollen, aktive Zuhälter-Designationen (`Designated`), Verliebten-Graph (`LoverEdge`), Drogen-Fakten (`Drugged(p, k)`), aktive Buffs (`BuffActive`, z. B. `GuardExtraLife`, `GerberDrugWin`).
     - **Stratum 1 (Spatial — Normale Nacht):** Startbelegung `InHouse(k, 'night', p, p)` plus Bewegungs-Aktionen (`Visit`, `ForcedVisit`).
     - **Stratum 2 (Drug-Dispatch & Spatial — Junkie-Phase):** `on_drugs(Role, DrugKind)` via Multiple Dispatch schaltet Junkie-Prompts, Buffs (`GuardExtraLife`, `GerberDrugWin`), Phasen-Mods (`VoteQuota = 2`) oder Morgen-Ansagen (`Spritzenproblem`) frei; `PullHouse`/`PullToDesignated` erzeugt den finalen Hausstand `InHouse(k, 'junkie', p, h)`.
     - **Stratum 3 (Claims, Defenses & `originDay`-Resolution):** Expansion über `TargetMode` (`ByHouse`, `ByOwner`, `ByPlayer`, `ByLocation`), `intrinsic_defense` (`VampireImmunity`) und deterministische Nacht-Evaluationsreihenfolge: **Position (`InHouse`/`Pull`) → Angriffe (`WolfAttack`/`VampireBite`) → Heilungen & Guard (`WitchHeal`/`GuardHouse`) → Hexen-Gift (`WitchPoison`)**. Alle Claims und Defenses desselben Nacht-Zyklus (`originDay == k`) werden gegeneinander aufgelöst, sodass `WitchHeal` und `GuardHouse` auch verzögerte `PostVote`-Bisse abfangen.
     - **Stratum 4 (Phasen-Ausführung & Fixpunkt-Kaskaden):** `Dawn(k)`, `Day(k)` (z. B. Inquisitor-„Brenn!“), `Vote(k)` (mit `VoteQuota`, Gerber-Siegprüfung) und `PostVote(k)` (Vampirbisse) mit monotoner Fixpunkt-Schleife über `LoverEdge`.
   - **Striktes Backtracking & Diagramm-Spotlight:** `sliceProvenanceForPlayer` startet exakt bei den entscheidenden Ergebnis-Knoten einer Person und verfolgt strikt deren `parents` (ohne fremde Fakten). `getCausalSpotlightForPlayer` blendet im Stuhlkreis alle nicht-kausalen Pfeile auf ~7 % Transparenz ab, während der Inspektor nicht-blockierend daneben sichtbar bleibt.
   - **Ephemere Nacht-Subphasen & Setup-Konfiguration:** Das Setup trennt Katalog (`Tap` → ins Deck, `Drag` auf Deck-Karte → Kombi-Rolle mergen) von Deck-Slots (`Tap` → `+1`, `Slide-Away` → `−1`) und konfigurierbarer Aufwachreihenfolge inkl. `callDeadRoles` (Default `true`: tote Rollen werden nachts zum Schein weiter aufgerufen).
3. **Geschichtetes Multiple Dispatch in `.kreis` (`core < pack < houserule`):**
   - Vier symmetrische 2-stellige Multi-Methoden: `resolve`, `reroute`, `inspect`, `on_drugs`.
   - Jede `role` wird automatisch als `struct <RoleName> <: Role` ins Typsystem eingetragen — damit dispatchen `on_drugs`-Regeln ohne Sonderfall über dieselbe Julia-Spezifitätstabelle und dieselbe statische `AmbiguousMethodError`-Prüfung.

---

## 2. Zeitachse & `originDay`

```
Night(k) -> Junkie(k) -> Dawn(k) -> Day(k) -> Vote(k) -> PostVote(k) -> Night(k+1)
```

Alle Claims und Defenses aus `Night(k)` und `Junkie(k)` tragen `originDay = k`. Dadurch prüft Stratum 3 Heilung/Schutz einheitlich gegen sofortige (`dueStage: Dawn`) wie verzögerte (`dueStage: PostVote`) Angriffe desselben Zyklus.

---

## 3. `.kreis`-DSL Konstrukte

```kreis
pack <id> layer <core | pack | houserule>

abstract <TypeName> [<: <ParentType>]
struct <TypeName> [<: <ParentType>]

bind TargetMode(<EffectType>) = <ByHouse | ByOwner | ByPlayer | ByLocation>

bundle <BundleName> {
  traits: [Trait.Value, ...]
  prompt <id> { ... }
}

role <RoleName> [with Bundle1, ...] {
  icon: "🧛"
  color: "#dc2626"
  traits: [Trait.Value, ...]
  intrinsic_defense: <DefenseType>
  win_on: Lynch(day: 1, buff: GerberDrugWin)
  replace <OldTrait> -> <NewTrait>
  prompt <id> {
    label: "..."
    scope: self | group(<Trait>)
    at: night(<ord>) | junkie(<ord>) | day(<ord>) | reactive(<ord>)
    guard: always | no_living_designated | has_living_designated
    spatial: move_self | move_designated | pull_to_self | pull_to_designated
    select: <min>..<max> from <alive|dead|any> [where <expr>]
    cadence: every(<n> [, from: <turn>]) | once [(from: <turn>)] | on_drugs
    emit: <EffectType>
    hint: <none | speculative_wolf_victims | aura_inspect(<Lens>)>
  }
  on <TriggerSpec> => defer when <Pattern> [&& <Guard>] emit <Kill|Prompt>(...)
}

[@layer(<core | pack | houserule>)]
rule resolve(<KillType>, <DefenseType>) => Blocked("...") | Pierced("...") | SacrificeDefender("...") | CollateralDefender("...")
rule inspect(<LensType>, <AuraType>) => AuraSignal(<sig>, "<label>", "<reason>")
rule on_drugs(<RoleType>, <DrugType>) => GrantPrompt(<id>, "...") | GrantPrompts(<id1>, <id2>, "...") | GrantBuff(<Buff>, "...") | GrantPhaseMod(<Mod>, <Val>, "...") | Announce("<text>", "...")
```
