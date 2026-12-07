# Stuhlkreis

Lokale, offline-fähige **DM-Assistent-PWA** für Werwolf und andere Social-Deduction-Spiele im Sitzkreis.

## Kernfunktionen

- **Kartendeck-Katalog & Sitzkreis-Setup:** Katalog-Rollen per Tap zum Deck hinzufügen (`+1`), per Wegziehen/Wischen wieder vom Stapel werfen (`−1`) und anschließend frei auf Sitzplätze (inkl. Kombi-Rollen wie `Gerber + Amor`) verteilen.
- **Interaktiver SVG-Stuhlkreis mit Aktiv-Leuchten:** Aktiver Akteur (Gold) und beim Zuhälter die designierte Person (Magenta) leuchten im Kreis; räumliche Züge (`Dorfmatratze`, `Zuhälter`, Hausparty) lassen sich direkt per Drag & Drop ausführen.
- **Drogendealer, Junkie-Phase & `on_drugs`-Dispatch:** Jede Rolle bindet ihren Drogen-Effekt über `rule on_drugs(Rolle, StandardDrug)` direkt an sich selbst (`GrantPrompt`, `GrantPrompts`, `GrantBuff` wie `GuardExtraLife`/`GerberDrugWin`, `GrantPhaseMod` wie `VoteQuota = 2`, `Announce`).
- **Stratifizierte Bottom-Up-Datalog-Engine & Provenance-DAG:** Unveränderliches `GroundFact`-Log, 5 Straten über `Night -> Junkie -> Dawn -> Day -> Vote -> PostVote` mit `originDay`-Verknüpfung (z. B. `Hexe` heilt das gesamte Haus vor `Vampir`-Bissen, nicht aber vor eigenem `WitchPoison`), spekulativer Hexen-Vorschau, Guard `ByLocation`-Opferung/Kollateral und per Tap einsehbarem **Chain of Interactions**-Graph.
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
