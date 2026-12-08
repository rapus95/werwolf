# Werwolf DM — Architektur- & DSL-Spezifikation (v0.6.3)

**Werwolf DM** ist eine lokale, offline-fähige PWA als Spielleiter-Assistent (DM-Assistent) für Werwolf- und Social-Deduction-Runden im Sitzkreis.

## 1. Kernprinzipien

1. **No-OOP Structs & Zero Engine Special Cases:** Alle Datenstrukturen in `src/engine/`, `src/dsl/` und `src/store/` sind unveränderliche `readonly`-Typen ohne `class`-Deklarationen. Die Engine kennt keine konkreten Rollen-, Buff-, Angriffs- oder Abwehrnamen aus den Packs — alles läuft über generische Primitiven (`EmitSpec`, `rel(...)`, `GrantDefense`, `ConsumeAndBlock`/`RevealAndBlock`) und geschichtetes Multiple Dispatch.
2. **Lineare 5-Step-Nacht-Pipeline über unveränderlichem `GroundFact`-Log:**
   - Gespeichert wird ausschließlich ein append-only-Log unveränderlicher `GroundFact`s.
   - `Night(k)` und `Junkie(k)` sammeln nur Aktionen (Live-Vorschau berechnet Hausstände rein lesend ohne Provenance-Einträge).
   - Bei `Dawn(k)` läuft einmalig die lineare Pipeline:
     1. **Positionen:** alle `Move(...)`-Aktionen, danach alle `Pull(...)`-Aktionen (`Hausparty`, `Pull(worker)`) → eindeutiger Hausstand `InHouse`/`HousePull`.
     2. **Expansion:** alle `Kill`-, `Defense`- und `Info`-Emits auf `TargetMode` (`ByHouse`, `ByOwner`, `ByPlayer`, `ByLocation`) + passive (`intrinsic_defense`) und gewährte (`GrantDefense`) Defenses.
     3. **Angriffe vs. Schutz:** reguläre `Kill`-Claims (`WolfAngriff`, `Vampirbiss`, `NachtAngriff`) werden gegen aktive/passive Defenses via `resolve(Kill, Defense)` aufgelöst.
     4. **Gift & Beschützer-Konsolidierung:** `GiftAngriff`-Claims laufen nach der Heilung; `SacrificeDefender(selfKillType)` / `CollateralDefender(selfKillType)` konsolidiert pro Beschützer genau ein Selbst-Schicksal (`WächterOpfer`).
     5. **Dawn & Fixpunkt-Kaskaden:** `Dawn(k)`, `Day(k)`, sequenzielle `Vote(k)`-Runden (`VoteQuota`, `PrinzSchutz` via `RevealAndBlock`), `PostVote(k)` (verzögerte `Vampirbiss`-Tode) mit monotoner Fixpunkt-Schleife über generische Relationstrigger (`on rel(<name>) died => kill(...)`) und reaktive Prompts (`on self died => prompt(...)`).
   - **Striktes Backtracking & Diagramm-Spotlight:** `sliceProvenanceForPlayer` startet exakt bei den Ergebnis-Knoten einer Person; `getCausalSpotlightForPlayer` blendet alle nicht-kausalen Pfeile im Stuhlkreis auf ~7 % Transparenz ab.
   - **`.werwolf`-Aufwachreihenfolge (`wake_order`) & Smart-Merge-Skip:** Packs definieren `active` und `reveal_only` (`Jäger`, `Gerber`, `Inquisitor`, `Prinz` in Nacht 1). Kombi-Slots mit aktiver Nacht-1-Rolle überspringen den separaten Kennenlern-Aufruf automatisch.
   - **3 DM-Phasen & vereinigtes Rollen-Deck (ohne Zeilen-Buttons):**
     - **Phase 1 (`1. Sitzplan`):** Plätze per `+/−` ohne Namenszwang (`#1..#N`), optional jederzeit umbenennbar (`PlayerRenamed`); Sitze starten auf dem Kreis, jeder einzelne Sitz ist ein Stuhl und lässt sich per Drag-and-Drop auf einen anderen Sitz zu einem ausgerichteten Sofa (`2er`, `3er`, …) mit Live-Einfüge-Markierung verbinden, frei verschieben, per direktem `↻`-Drehgriff stufenlos (5°-Raster) drehen und durch Herausziehen wieder schrumpfen.
     - **Phase 2 (`2. Rollen`, ohne Raumansicht):** Alle `.werwolf`-Rollen stehen grau (`0×`) bis aktiv (`1×+`) in einer einzigen vertikalen Liste inkl. Vergleich gegen die aktuelle Sitzplan-Anzahl (`Passend zum Sitzplan`). `Tap`/`Swipe rechts` (`+1`), `Swipe links` (`−1`), `☰`-Handle (`touch-action: none`) am Rand = Sortieren (mit Auto-Scroll am Bildschirmrand), in der Mitte = Kombi mergen (auch `0×` auf `0×`, z. B. `Amor + Gerber`). Nicht-destruktiver Ansicht-Filter schiebt `0×`-Rollen nach unten, ohne die Default-`wake_order` zu verändern.
     - **Phase 3 (`3. Spiel`):** Jederzeit verlustfrei mit Phase 1 & 2 wechselbar; geführter Nacht-1-Ablauf (`Assign → Play` pro aktivem Deck-Slot in der gewählten Reihenfolge) sowie Nacht-/Junkie-/Tag-/Abstimmungs-Steuerung mit Outline-Statussitzen und farbcodierten Pfeilen.
3. **Schlankes 1D/2D Multiple Dispatch in striktem UTF-8 (`.werwolf`):**
   - **2D:** `resolve(Kill, Defense)` und `inspect(Info, AuraTag)` (`core < pack < houserule`).
   - **1D:** `on_drug(Role)` mit automatischer `Role`-Registrierung (`struct <Rolle> <: Role`), inline `Action` / `Actions`, `GrantDefense`, `GrantBuff`, `GrantPhaseMod`, `Announce` — ohne `StandardDrug`-Boilerplate oder künstliche Drogen-Kopie-Typen.
   - **Statische Konfliktprüfung:** Jede Vererbungshierarchie und Regelmatrix wird statisch auf `AmbiguousMethodError` geprüft.

---

## 2. Zeitachse

```
Night(k) -> Junkie(k) -> Dawn(k) -> Day(k) -> Vote(k) -> PostVote(k) -> Night(k+1)
```

Sowohl `Night(k)` als auch `Junkie(k)` ordnen ihre Events in dieselbe lineare 5-Step-Evaluation bei `Dawn(k)` ein (für Positionen → Angriffe → Schutz → Gift → Dawn; verzögerte Bisse lösen im selben Zyklus in `PostVote(k)` aus).

---

## 3. `.werwolf`-DSL Konstrukte (UTF-8)

```werwolf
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
    guard: always | no_living(<rel>) | has_living(<rel>)
    select: <min>[..<max>] from <alive|dead|any> [where <expr>]
    cadence: every(<n> [, from: <turn>]) | once [(from: <turn>)]
    emit: [<EffectType> | Move(self | <rel>) | Pull(self | <rel>) | Link(<rel>, symmetric | directed) | Drug()]
    hint: <none | speculative_wolf_victims | aura_inspect(<Lens>)>
  }
  on <EffectType> => defer(PostVote)
  on rel(<name>) died => kill(<KillType>)
  on self died => prompt(<promptId>)
}

[@layer(<core | pack | houserule>)]
rule resolve(<KillType>, <DefenseType>) => Block("...") | ConsumeAndBlock("...") | RevealAndBlock("...") | Pierce("...") | SacrificeDefender(<KillType>, "...") | CollateralDefender(<KillType>, "...")
rule inspect(<InfoType>, <AuraType>) => AuraSignal(<sig>, "<label>", "<reason>")
rule on_drug(<RoleType>) => Action { ... } | Actions [ ... ] | GrantDefense(<DefType>, "...") | GrantBuff(<Buff>, "...") | GrantPhaseMod(<Mod>, <Val>, "...") | Announce("<text>", "...")

wake_order {
  active: [Drogendealer, Amor, ...]
  reveal_only: [Jäger, Gerber, Inquisitor, Prinz]
}
```
