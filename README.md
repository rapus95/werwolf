# Stuhlkreis

Lokale, offline-fähige **DM-Assistent-PWA** für Werwolf und andere Social-Deduction-Spiele im Sitzkreis.

## Kernfunktionen

- **Interaktiver SVG-Stuhlkreis:** Spieler per Drag & Drop im Kreis anordnen, Rollen-Chips per Drag & Drop oder Tap zuweisen (mehrere Rollen je Person möglich), Besuchs-Tokens und Aktionspfeile live sehen.
- **Haus-Modell & `TargetMode` Holy Traits:** Jeder Sitzplatz ist ein Haus (`ByHouse`, `ByOwner`, `ByPlayer`). Besuche (z. B. Dorfmatratze) verändern nur die Nacht-Belegung; verlassene Häuser erzeugen explizite `EmptyHouseMiss`-Fakten.
- **Deklarative `.kreis`-DSL & geschichtetes Multiple Dispatch:** Typ-Taxonomie (`Effect`, `Lethal`, `Defense`, `Info`, `Route`), wiederverwendbare `bundle`s (`WolfPack`), Rollen mit `replace`-Overrides (`WeisserWolf`) und geschichtete Regeln (`core < pack < houserule`) inklusive statischer `AmbiguousMethodError`-Prüfung.
- **Event-Calculus-Evaluator & Provenance-DAG:** Unveränderliches `GroundFact`-Log, spekulative Vorschau für die Hexe (`Vorläufiges Wolfsopfer`), verzögerte Trigger (`Vampir` -> `PostVote`), reaktive Kaskaden (`Amor`, `Jäger`), DM-Gottmodus und per Tap einsehbarer **Chain of Interactions**-Graph für jede Person.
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
