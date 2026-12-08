# Werwolf DM

Lokale, offline-fähige **Spielleiter-PWA** für Werwolf und andere Social-Deduction-Runden im Sitzkreis.

## Kernfunktionen

- **3 DM-Phasen (`1. Sitzplan` → `2. Rollen` → `3. Spiel`):**
  - **1. Sitzplan:** Plätze per `+/−` ohne Namenszwang anlegen (`#1..#N`), jederzeit umbenennen und frei anordnen: ein Sitz = Stuhl, Sitz auf Sitz ziehen = ausgerichtetes **Sofa** (mit Live-Einfüge-Signal), herausziehen = Sofa schrumpft automatisch, Sofa-Rahmen per `↻`-Griff drehen oder gemeinsam verschieben.
  - **2. Rollen (ohne Raumansicht):** Einheitliche Liste aus Katalog (`0×`, ausgegraut) + aktivem Deck nach `.werwolf`-`wake_order` inkl. Deck-vs.-Plätze-Abgleich; `Tap`/`Swipe-Rechts` (`+1`), `Swipe-Links` (`−1`), `☰`-Drag-Handle (Rand = Sortieren, Mitte = Kombi mergen).
  - **3. Spiel:** Verlustfreier Phasenwechsel (`1 ↔ 2 ↔ 3`), geführter Nacht-1-Ablauf (`Assign → Play` pro aktivem Slot in gewählter Reihenfolge), Nacht-, Junkie-, Tag- und sequenzielle Abstimmungsrunden.
- **Kausales Backtracking & Diagramm-Spotlight:** Antippen einer Person verfolgt exakt deren kausale Elternkette zurück, dockt den Inspektor nicht-blockierend daneben an und blendet unbeteiligte Pfeile auf ~7 % Transparenz aus.
- **Smartphone-Stuhlkreis mit Outline-Status & Pfeil-Farben:** Kompakter `540×540`-SVG-Kreis (auf Smartphones sticky oben angedockt). Aktive Akteure, Designierte, Auswahl und Inspektor werden über **Sitz-Outlines** markiert, Interaktionspfeile über klare Farben (Gelb = Besuch/Pull, Pink = Drogen, Grün = Schutz/Heilung, Rot = Angriff, Cyan = Scan, Violett = Paar/Relation).
- **Lineare 5-Step-Nacht-Engine & strikt UTF-8 `.werwolf`-DSL:** `Positions (Move → Pull) → Attacks → Defenses → Poison → Dawn` über generischem `GroundFact`-Log, 1D-`on_drug(Rolle)`-Dispatch, Multi-Emit (z. B. `Inquisitor`: `[InquisitorLinse, InquisitorBrand]`), generischen Relationen `rel(...)`, `ConsumeAndBlock`/`RevealAndBlock` (`GuardExtraLeben`, `PrinzSchutz`) und sequenziellen `VoteQuota`-Abstimmungen.
- **Local-First PWA:** Persistenz in IndexedDB, Live-Hausregel-Editor mit `.werwolf`-Export für Git-Commits.

## Entwicklung & Prüfung

```bash
npm install
npm run validate-packs
npm run typecheck
npm test
npm run build
npm run dev
```

## Neue Rollen oder Hausregeln ergänzen

Einfach eine `.werwolf`-Datei unter `src/packs/` anlegen oder bearbeiten (Vite erkennt sie automatisch per `import.meta.glob`, strikt UTF-8 inklusive Umlaute wie `Zuhälter`, `WeißerWolf`, `Jäger`) und mit `npm run validate-packs` auf Syntax- und Dispatch-Konflikte prüfen. Die formale Sprach- und Engine-Spezifikation liegt in [`SPEC.md`](./SPEC.md).
