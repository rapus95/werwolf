import type { StoreState } from '../store/gameStore.ts';

export type DslViewCallbacks = {
  readonly onApplyHouseRules: (source: string) => void;
  readonly onOpenLogView: () => void;
  readonly onOpenBugReport?: () => void;
};

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const PRESET_VAMPIRE_PIRACY = `ruleset lokale_hausregeln extends freiburg

// Beispiel Type Piracy: Heiltrank schützt nicht gegen Vampirbiss
rule resolve(Vampirbiss, Heiltrank) => Pierce("Hausregel: Heiltrank wirkt nicht gegen Vampirbiss")
`;

const PRESET_SEER_BYHOUSE = `ruleset lokale_hausregeln extends freiburg

// Seherin prüft das Haus statt direkt die Person
bind TargetMode(SeherLinse)     = ByHouse
bind TargetMode(SeherVollLinse) = ByHouse
`;

const PRESET_SEER_REVEAL = `ruleset lokale_hausregeln extends freiburg

// Full-Reveal Seherin per Subtyping auf RevealInfo
struct SeherLinse <: RevealInfo
`;

export function renderDslView(
  container: HTMLElement,
  state: StoreState,
  cb: DslViewCallbacks,
): void {
  const { ir } = state;
  const roles = Object.values(ir.roles);
  const errorCount = ir.errors.length;
  const ambCount = ir.ambiguities.length;

  container.innerHTML = `
    <div class="subview-wrap dsl-grid">
      <section class="card">
        <div class="card-head">
          <h2>Hausregeln (.werwolf)</h2>
          ${
            errorCount + ambCount > 0
              ? `<span class="badge badge-err">${errorCount} Fehler · ${ambCount} Konflikte</span>`
              : ''
          }
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-secondary btn-sm" id="preset-vamp-btn">+ Vampir/Heiltrank</button>
          <button type="button" class="btn btn-secondary btn-sm" id="preset-seer-btn">+ Seher ByHouse</button>
          <button type="button" class="btn btn-secondary btn-sm" id="preset-seer-reveal-btn">+ Full-Reveal Seher</button>
          <button type="button" class="btn btn-ghost btn-sm" id="export-kreis-btn">⬇ Export</button>
          <button type="button" class="btn btn-ghost btn-sm" id="open-log-from-dsl-btn">≡ Log / Backup</button>
          <button type="button" class="btn btn-ghost btn-sm" id="open-bugreport-from-dsl-btn">🐞 Bugreport</button>
        </div>
        <textarea id="houserules-editor" class="code-editor" spellcheck="false" placeholder="// .werwolf-Regeln">${esc(state.customHouseRules)}</textarea>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" id="compile-houserules-btn">✓ Anwenden</button>
        </div>
        ${
          errorCount > 0 || ambCount > 0
            ? `<div class="diag-box">
                ${ir.errors.map((e) => `<div class="diag-line">❌ [${esc(e.file)}:${e.line}:${e.col}] ${esc(e.message)}</div>`).join('')}
                ${ir.ambiguities.map((a) => `<div class="diag-line">⚠️ ${esc(a.message)}</div>`).join('')}
              </div>`
            : ''
        }
      </section>

      <section class="card">
        <div class="card-head">
          <h2>Geladene Rollen (${roles.length}) &amp; Regeln (${ir.rules.length})</h2>
          <span class="badge">${ir.rulesets.length} Rulesets · ${Object.keys(ir.factions).length} Fraktionen</span>
        </div>
        <div class="roles-catalog">
          ${roles
            .map(
              (r) => `
            <div class="role-doc">
              <div class="role-doc-head">
                <span style="color:${r.color}">${esc(r.icon)} <strong>${esc(r.name)}</strong></span>
                <span class="muted">${esc(r.rulesetId)}</span>
              </div>
              <div class="muted small">Traits: ${esc(r.traits.join(', ') || '–')}</div>
              ${
                r.prompts.length > 0
                  ? `<div class="muted small">Prompts: ${esc(
                      r.prompts
                        .map((p) => {
                          const eff = p.emits.find((e) => e.kind === 'effect')?.effectType;
                          const label = p.emits
                            .map((e) =>
                              e.kind === 'effect'
                                ? e.effectType
                                : e.kind === 'move'
                                  ? 'Move'
                                  : e.kind === 'pull'
                                    ? 'Pull'
                                    : e.kind === 'link'
                                      ? `Link(${e.rel})`
                                      : 'Drug',
                            )
                            .join(' + ');
                          return `${p.id} (${label}${eff ? ` · ${ir.targetModes[eff] ?? 'ByHouse'}` : ''})`;
                        })
                        .join(', '),
                    )}</div>`
                  : ''
              }
            </div>`,
            )
            .join('')}
        </div>
      </section>
    </div>
  `;

  const editor = container.querySelector<HTMLTextAreaElement>('#houserules-editor');

  container.querySelector('#compile-houserules-btn')?.addEventListener('click', () => {
    if (editor) cb.onApplyHouseRules(editor.value);
  });

  container.querySelector('#preset-vamp-btn')?.addEventListener('click', () => {
    if (editor) {
      editor.value = PRESET_VAMPIRE_PIRACY;
      cb.onApplyHouseRules(editor.value);
    }
  });

  container.querySelector('#preset-seer-btn')?.addEventListener('click', () => {
    if (editor) {
      editor.value = PRESET_SEER_BYHOUSE;
      cb.onApplyHouseRules(editor.value);
    }
  });

  container.querySelector('#preset-seer-reveal-btn')?.addEventListener('click', () => {
    if (editor) {
      editor.value = PRESET_SEER_REVEAL;
      cb.onApplyHouseRules(editor.value);
    }
  });

  container.querySelector('#export-kreis-btn')?.addEventListener('click', () => {
    const content = editor?.value ?? state.customHouseRules;
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'hausregeln.werwolf';
    a.click();
    URL.revokeObjectURL(url);
  });

  container.querySelector('#open-log-from-dsl-btn')?.addEventListener('click', cb.onOpenLogView);
  container.querySelector('#open-bugreport-from-dsl-btn')?.addEventListener('click', () => {
    if (cb.onOpenBugReport) {
      cb.onOpenBugReport();
    } else {
      cb.onOpenLogView();
    }
  });
}
