# Stuhlkreis — Architektur- & DSL-Spezifikation (v0.1)

**Stuhlkreis** ist eine lokale, offline-fähige PWA als Spielleiter-Assistent (DM-Assistent) für Werwolf- und andere Social-Deduction-Spiele im Sitzkreis.

## 1. Kernprinzipien

1. **No-OOP Structs & reine Funktionen:** Alle Datenstrukturen in `src/engine/`, `src/dsl/` und `src/store/` sind unveränderliche `readonly`-Typen und Discriminated Unions (keine `class`-Deklarationen).
2. **Deskriptives Event-Calculus-Log:** Gespeichert wird ausschließlich eine append-only-Liste unveränderlicher `GroundFact`s. Alle abgeleiteten Zustände (Belegung, Leben/Tod, aktive Tags, Cooldowns, Ziel-Verbote, offene Prompts) entstehen durch eine reine On-the-fly-Evaluation `evaluateLog(log, ir)`.
3. **Haus-Modell + Holy Traits (`TargetMode`):** Jeder Sitzplatz ist ein Haus (`House(seatOwnerId)`). Zu Beginn jeder Nacht gilt `InHouse(p, House(p))`. Besuche ändern nur die Belegung dieser einen Nacht. Über `TargetMode` wird pro Effekt-Typ deklarativ gebunden, ob er `ByHouse` (alle Insassen), `ByOwner` (nur Hausherr) oder `ByPlayer` (ortsunabhängig) wirkt.
4. **Geschichtetes Multiple Dispatch (`core < pack < houserule`):** Interaktionen (`reroute`, `resolve`, `inspect`) dispatchen symmetrisch auf Subtyp-Tupeln nach Julia-Spezifität. Höhere Layer überschreiben niedrigere deterministisch (gezielte Type Piracy als Hausregel-Layer). Innerhalb desselben Layers werden mehrdeutige Signaturen statisch vor Spielbeginn als `AmbiguousMethodError` gemeldet.
5. **Stratifizierter Bottom-Up-Fixpunkt & Provenance-DAG:** Jede Phase läuft durch deterministische Mikro-Wellen (Welle 0: Spatial/Routing/Fan-Out/Phase-Trigger → Welle 1: `resolve` → Welle 2+: reaktive Todes-Kaskaden wie Verliebte/Jäger). Jeder abgeleitete Fakt trägt seine `parents`-IDs und die Gewinner-/überstimmten Regeln. Die „Chain of Interactions" für jede Person ist ein $O(k)$-Rückwärts-Slice entlang dieser Elternkanten.

---

## 2. Die `.kreis`-DSL

Dateien unter `src/packs/**/*.kreis` werden von Vite automatisch entdeckt und beim Bauen/Testen per `npm run validate-packs` gegen das Typsystem und die Ambiguitätsprüfung validiert.

### Top-Level-Konstrukte

```kreis
pack <id> layer <core | pack | houserule>

abstract <TypeName> [<: <ParentType>]
struct <TypeName> [<: <ParentType>]

bind TargetMode(<EffectType>) = <ByHouse | ByOwner | ByPlayer>

bundle <BundleName> {
  traits: [Trait.Value, ...]
  prompt <prompt_id> {
    label: "..."
    scope: self | group(<Trait.Value>)
    at: night(<order>) | day(<order>)
    select: <min>..<max> from <alive|dead|any> [where <expr>]
    cadence: every(<n> [, from: <turn>]) | once [(from: <turn>)]
    emit: <EffectType>
    hint: <none | speculative_wolf_victims | aura_inspect(<Lens>)>
  }
}

role <RoleName> [with Bundle1, Bundle2] {
  icon: "🐺"
  color: "#ef4444"
  traits: [Trait.Value, ...]
  replace <OldTrait> -> <NewTrait>
  prompt <prompt_id> { ... }
  on <TriggerSpec> => defer when <Pattern> [&& <Guard>] emit <Kill(Kind) | Prompt(prompt_id)>
}

[@layer(<core | pack | houserule>)]
rule <reroute|resolve|inspect>(<Arg1Type>, <Arg2Type>) => <OutcomeSpec>
```

### Filter-Ausdrücke (`where`)

Unterstützte Atome und Operatoren:
- `self` / `!self` (Akteur selbst)
- `last_target` / `!last_target` (wurde im direkt vorherigen Zug derselben `prompt_id` gewählt)
- `has(<Trait.Value>)` / `!has(<Trait.Value>)` (Ziel trägt Trait auf mindestens einer aktiven Rolle)
- `has_tag(<tag>)` / `!has_tag(<tag>)`
- `pending(<EffectType>)` (Ziel ist in der laufenden Nacht vorläufiges Opfer dieses Effekts)
- Logische Verknüpfung über `&&`, `||`, `!`, `( ... )`

### Reaktive Trigger (`on ... => defer when ... emit ...`)

- `on <EffectType> => defer when PhaseReached(PostVote) && alive(target) emit Kill(<EffectType>)`
- `on <EffectType> => defer when Died(partner) && alive(self) emit Kill(<EffectType>)`
- `on Self => defer when Died(self) emit Prompt(<prompt_id>)`

---

## 3. Zeitachse & Mikro-Wellen

Diskrete, total geordnete Zeitpunkte für Tag $k \ge 1$:

```
Night(k) -> Dawn(k) -> Day(k) -> Vote(k) -> PostVote(k) -> Night(k+1)
```

- **Welle 0 (`Night(k)` / Phasenwechsel):**
  1. Lebende Spieler erhalten `InHouse(p, House(p))`.
  2. `Visit`-Aktionen bewegen den Akteur ins Zielhaus (`InHouse(actor, House(target))`), wodurch das eigene Haus leer wird.
  3. `SwapHouses`-Aktionen (z. B. Zuhälter) erzeugen `HouseSwap(a, b)`-Routen.
  4. `reroute(effectType, routeType)` entscheidet per Multiple Dispatch, ob ein Effekt umgelenkt wird (`Redirected(to)`), direkt auf das Original geht (`Bypassed`) oder geblockt wird (`BlockedRoute`).
  5. `TargetMode` (`ByHouse`, `ByOwner`, `ByPlayer`) expandiert Effekte auf konkrete Zielspieler und legt `KillClaim`, `SaveClaim`, `LinkPair`, `InspectResult` oder verzögerte `DeferredTrigger` an. Leere Häuser erzeugen explizite `EmptyHouseMiss`-Fakten für die Kausal-Kette.
  6. `PhaseReached(stage)` aktiviert fällige zeitgesteuerte Trigger (z. B. `VampireBite` bei `PostVote(k)`).
- **Welle 1 (`Dawn(k)`, `Vote(k)`, `PostVote(k)`):**
  - Offene `KillClaim`s werden gegen aktive `SaveClaim`s desselben Spielers mittels `resolve(killType, saveType)` aufgelöst (`Blocked` vs. `Pierced`).
  - Jeder ungeschützte bzw. durchschlagene Kill erzeugt `Died(player, at, cause)`.
- **Welle 2+ (Fixpunkt-Schleife):**
  - Jedes neue `Died(p)` aktiviert `Died(...)`-Trigger (`Heartbreak` für Verliebte, `Prompt(...)` für Jäger).
  - Neue `KillClaim`s durchlaufen erneut Welle 1; `alreadyDied`-Guard garantiert Termination in höchstens $|P|$ Wellen.
  - Neue `PendingPrompt`s pausieren den automatischen Phasenabschluss bis zur DM-Eingabe.
- **Spekulative Vorschau (z. B. Hexe):**
  - `evaluateSpeculativeNight(log, ir)` fügt virtuell `PhaseReached(Dawn(k))` an und berechnet exakt, wer beim aktuellen Stand der Nacht sterben würde — inklusive Dorfmatratze-Kollateralen und Zuhälter-Umlenkungen.
