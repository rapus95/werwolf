import { getBuiltinRulesetSources } from '../dsl/compiler.ts';
import type { StoreState } from '../store/gameStore.ts';

export type DslViewCallbacks = {
  readonly onApplyHouseRules: (source: string) => void;
  readonly onOpenLogView: () => void;
  readonly onOpenBugReport?: () => void;
};

let activeDocTab = 'freiburg.werwolf';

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

const PRESET_SEER_HOUSE_AURA = `ruleset lokale_hausregeln extends freiburg

// Normale Seherin prüft das Haus-Aura-Aggregat statt direkt die Person
bind TargetMode(SeherLinse) = ByHouse
`;

const PRESET_KULT_FACTION = `ruleset lokale_hausregeln extends freiburg

// Neue Fraktion + Rolle komplett in .werwolf
struct KultFluch <: NachtAngriff
struct AuraKult  <: AuraBöse
bind TargetMode(KultFluch) = ByHouse

faction Kult {
  label: "Kult"
  icon: "🕯️"
  color: "#9333ea"
  aura: AuraKult

  prompt {
    label: "Kult wählt ein Opfer"
    at: night(45)
    select: 1..1 from alive where !has(Group.Kult)
    cadence: every(1)
    emit: [KultFluch]
  }
}

role Kultist joins Kult {}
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
  const builtinSources = getBuiltinRulesetSources();
  const validTab =
    activeDocTab === 'overview' || builtinSources.some((s) => s.file === activeDocTab)
      ? activeDocTab
      : builtinSources[0]?.file ?? 'overview';
  activeDocTab = validTab;
  const activeSource = builtinSources.find((s) => s.file === validTab);

  const overviewHtml = `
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
  `;

  const sourceViewerHtml = activeSource
    ? `<div class="dsl-source-wrap">
         <div class="dsl-source-meta">
           <span class="muted small">${esc(activeSource.file)} (${activeSource.source.split('\n').length} Zeilen)</span>
           <button type="button" class="btn btn-ghost btn-sm" id="copy-dsl-source-btn">📋 Kopieren</button>
         </div>
         <pre class="dsl-source-code"><code>${esc(activeSource.source)}</code></pre>
       </div>`
    : overviewHtml;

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
          <button type="button" class="btn btn-secondary btn-sm" id="preset-seer-btn">+ Seher Haus-Aura</button>
          <button type="button" class="btn btn-secondary btn-sm" id="preset-kult-btn">+ Fraktion Kult</button>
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
          <h2>Rulesets (.werwolf)</h2>
          <span class="badge">${roles.length} Rollen · ${ir.rules.length} Regeln · ${Object.keys(ir.factions).length} Fraktionen</span>
        </div>
        <div class="dsl-source-tabs" role="tablist" aria-label="Geladene Rulesets">
          ${builtinSources
            .map(
              (s) =>
                `<button type="button" class="btn btn-sm ${validTab === s.file ? 'btn-accent' : 'btn-ghost'}" data-dsl-doc-tab="${esc(s.file)}">${esc(s.file)}</button>`,
            )
            .join('')}
          <button type="button" class="btn btn-sm ${validTab === 'overview' ? 'btn-accent' : 'btn-ghost'}" data-dsl-doc-tab="overview">Übersicht (${roles.length})</button>
        </div>
        ${sourceViewerHtml}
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
      editor.value = PRESET_SEER_HOUSE_AURA;
      cb.onApplyHouseRules(editor.value);
    }
  });

  container.querySelector('#preset-kult-btn')?.addEventListener('click', () => {
    if (editor) {
      editor.value = PRESET_KULT_FACTION;
      cb.onApplyHouseRules(editor.value);
    }
  });

  container.querySelectorAll<HTMLElement>('[data-dsl-doc-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = btn.dataset.dslDocTab;
      if (!nextTab || nextTab === activeDocTab) return;
      const draftRules = editor?.value;
      activeDocTab = nextTab;
      renderDslView(container, state, cb);
      if (draftRules !== undefined) {
        const nextEditor = container.querySelector<HTMLTextAreaElement>('#houserules-editor');
        if (nextEditor) nextEditor.value = draftRules;
      }
    });
  });

  const copySourceBtn = container.querySelector<HTMLButtonElement>('#copy-dsl-source-btn');
  copySourceBtn?.addEventListener('click', async () => {
    if (!activeSource) return;
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(activeSource.source);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const ta = document.createElement('textarea');
      ta.value = activeSource.source;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        copied = document.execCommand('copy');
      } catch {
        copied = false;
      }
      ta.remove();
    }
    if (copied && copySourceBtn) {
      copySourceBtn.textContent = '✓ Kopiert';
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
