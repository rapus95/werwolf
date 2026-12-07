# Stuhlkreis — Architektur- & DSL-Spezifikation (v0.4)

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
     - **Stratum 4 (Phasen-Ausführung & Fixpunkt-Kaskaden):** `Dawn(k)`, `Day(k)` (z. B. Inquisitor-„Brenn!“), `Vote(k)` (sequenzielle Lynch-Runden über `VoteQuota`, einmaliger `PrincePardon`-Schutz via `RevealAndBlock`, Gerber-Siegprüfung) und `PostVote(k)` (Vampirbisse) mit monotoner Fixpunkt-Schleife über `LoverEdge`.
   - **Striktes Backtracking & Diagramm-Spotlight:** `sliceProvenanceForPlayer` startet exakt bei den entscheidenden Ergebnis-Knoten einer Person und verfolgt strikt deren `parents` (ohne fremde Fakten). `getCausalSpotlightForPlayer` blendet im Stuhlkreis alle nicht-kausalen Pfeile auf ~7 % Transparenz ab, während der Inspektor nicht-blockierend daneben sichtbar bleibt.
   - **`.kreis`-Aufwachreihenfolge (`wake_order`) & Smart-Merge-Skip:** Packs können eine Default-Order (`active: [...]`, `reveal_only: [...]`) definieren (`core < pack < houserule`). Rollen in `reveal_only` (`Jaeger`, `Gerber`, `Inquisitor`, `Prinz`) wachen nur in **Nacht 1** zum Rollen-Kennenlernen am Ende auf; liegt eine `reveal_only`-Rolle als Kombi-Slot auf derselben Person wie eine aktive Nacht-1-Rolle (z. B. `Gerber + Amor`), entfällt der separate Kennenlern-Aufruf automatisch.
   - **Touch-Setup, Outline-Highlights & Smartphone-Stuhlkreis:** Das Setup kombiniert Katalog (`Tap` → ins Deck, `Drag` oder `⊕` → Kombi-Rolle mergen) mit einem einheitlichen vertikalen Deck+Order-Feld (`Swipe-Rechts` → `+1`, `Swipe-Links` → `−1`, vertikaler `Drag` → Aufwachreihenfolge, Toggle `callDeadRoles`, klickbares `Konflikte`-Badge zur DSL-Diagnose). Der SVG-Stuhlkreis (`540×540`, unter `820px` sticky) markiert aktive/designierte/inspizierte Sitze ausschließlich per **Outline**, während Pfeile farblich nach Bedeutung codiert sind (Gelb = Besuch, Pink = Drogen, Grün = Heilung/Guard, Rot = Angriff, Cyan = Scan, Violett = Paar/Zuhälter).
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
rule resolve(<KillType>, <DefenseType>) => Blocked("...") | RevealAndBlock("...") | Pierced("...") | SacrificeDefender("...") | CollateralDefender("...")
rule inspect(<LensType>, <AuraType>) => AuraSignal(<sig>, "<label>", "<reason>")
rule on_drugs(<RoleType>, <DrugType>) => GrantPrompt(<id>, "...") | GrantPrompts(<id1>, <id2>, "...") | GrantBuff(<Buff>, "...") | GrantPhaseMod(<Mod>, <Val>, "...") | Announce("<text>", "...")

wake_order {
  active: [Drogendealer, Amor, ...]
  reveal_only: [Jaeger, Gerber, Inquisitor, Prinz]
}
```
