# Stuhlkreis

Lokale, offline-fähige **DM-Assistent-PWA** für Werwolf und andere Social-Deduction-Spiele im Sitzkreis.

## Kernfunktionen

- **Touch-Setup (Katalog + Deck & Order in einem Feld):** Katalog-Tap legt Karten mit Standard-Aufwachreihenfolge (`wake_order` aus `.kreis`) ins Deck; `Swipe-Rechts` (`+1`), `Swipe-Links` (`−1`) und vertikaler `Drag` (`↑`/`↓`) steuern Anzahl und Aufwachreihenfolge direkt in derselben vertikalen Liste; Katalog-Drag oder `⊕` merged Kombi-Rollen (z. B. `Gerber + Amor` — mit Smart-Merge-Skip für reine Nacht-1-Kennenlernrollen); inkl. Toggle für Schein-Aufrufe toter Rollen (`callDeadRoles`) und klickbarem Konflikte-Badge für die statische `.kreis`-DSL-Prüfung.
- **Kausales Backtracking & Diagramm-Spotlight:** Antippen einer Person verfolgt exakt deren kausale Elternkette zurück, dockt den Inspektor nicht-blockierend daneben an und blendet alle unbeteiligten Pfeile im Stuhlkreis fast vollständig transparent aus.
- **Smartphone-Stuhlkreis mit Outline-Status & Pfeil-Farben:** Kompakter `540×540`-SVG-Kreis (am Handy sticky oben angedockt). Aktive Akteure, Zuhälter-Designierte, Auswahl und Inspektor werden sauber über **Sitz-Outlines** markiert, während Interaktionspfeile klar nach Typ codiert sind (Gelb = Besuch/Hausstand, Pink = Drogen, Grün = Heilung/Guard, Rot = Angriff, Cyan = Scan, Violett = Liebespaar/Zuhälter); räumliche Züge lassen sich direkt per Drag & Drop ausführen.
- **Drogendealer, Junkie-Phase & `on_drugs`-Dispatch:** Jede Rolle bindet ihren Drogen-Effekt über `rule on_drugs(Rolle, StandardDrug)` direkt an sich selbst (`GrantPrompt`, `GrantPrompts`, `GrantBuff` wie `GuardExtraLife`/`GerberDrugWin`, `GrantPhaseMod` wie `VoteQuota = 2`, `Announce`).
- **Stratifizierte Bottom-Up-Datalog-Engine & Provenance-DAG:** Unveränderliches `GroundFact`-Log, 5 Straten über `Night -> Junkie -> Dawn -> Day -> Vote -> PostVote` mit `originDay`-Verknüpfung (z. B. `Hexe` heilt das gesamte Haus vor `Vampir`-Bissen, nicht aber vor eigenem `WitchPoison`), sequenzielle `VoteQuota`-Abstimmungen inkl. `Prinz`/`PrincePardon` (`RevealAndBlock`), spekulativer Hexen-Vorschau, Guard `ByLocation`-Opferung/Kollateral und per Tap einsehbarem **Chain of Interactions**-Graph.
- **Local-First PWA:** Persistenz in IndexedDB, Live-Hausregel-Editor mit `.kreis`-Export für Git-Commits.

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

Einfach eine `.kreis`-Datei unter `src/packs/` anlegen oder bearbeiten (Vite erkennt sie beim Build automatisch per `import.meta.glob`) und mit `npm run validate-packs` auf Syntax- und Dispatch-Konflikte prüfen. Die formale Sprach- und Engine-Spezifikation liegt in [`SPEC.md`](./SPEC.md).
