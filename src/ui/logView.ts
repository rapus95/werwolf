import type { AuditEntry } from '../store/gameStore.ts';
import type { GroundFact } from '../engine/types.ts';
import {
  buildDebugReport,
  formatDebugReportFilename,
  getAppVersion,
  parseImportedLogOrReport,
  type ParsedImportPayload,
} from '../store/debugReport.ts';
import {
  computeGameDurationMs,
  getPlayerDisplayName,
  isFactDeletableInLog,
  type StoreState,
} from '../store/gameStore.ts';

function formatClockTime(ts?: number): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export type LogViewCallbacks = {
  readonly onDeleteFact: (factId: string) => void;
  readonly onImportPayload: (payload: ParsedImportPayload) => void;
  readonly onCloseLog: () => void;
  readonly onJumpToFact?: (factId: string) => void;
};

type LogFilter = 'all' | 'facts' | 'audit';
let activeLogFilter: LogFilter = 'all';

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatFact(
  f: GroundFact,
  players: readonly { readonly playerId: string; readonly name: string }[],
): string {
  const nameOf = (id: string) => getPlayerDisplayName(players, id);
  switch (f.kind) {
    case 'PlayerAdded':
      return `Platz #${f.seatIndex + 1}${f.name ? `: ${f.name}` : ' (ohne Name)'}`;
    case 'PlayerRenamed':
      return `${nameOf(f.playerId)} → ${f.name ? `Name "${f.name}"` : 'Name entfernt'}`;
    case 'SeatsReordered':
      return `Sitzordnung: ${f.order.map(nameOf).join(' → ')}`;
    case 'RoleAssigned':
      return `${nameOf(f.playerId)} erhält Rolle ${f.roleId}`;
    case 'RoleRemoved':
      return `${nameOf(f.playerId)} verliert Rolle ${f.roleId}`;
    case 'PhaseReached':
      return `Phase ${f.at.stage} ${f.at.day}`;
    case 'ActionLogged':
      return `[${f.at.stage} ${f.at.day}] ${
        f.actorId === '__assign__'
          ? 'Zuweisung'
          : f.actorId === '__reveal__'
            ? 'N1-Kennen'
            : f.actorId === '__dead__'
              ? 'Schein-Aufruf'
              : nameOf(f.actorId)
      }: ${f.effectType}(${f.skipped ? 'übersprungen' : f.targetIds.map(nameOf).join(', ')})`;
    case 'Lynched':
      return `[Vote ${f.at.day}] Gehängt: ${nameOf(f.targetId)}`;
    case 'DMOverride':
      return `[DM-Override ${f.at.stage} ${f.at.day}] ${f.action} → ${nameOf(f.targetId)}: ${f.reason}`;
  }
}

export function renderLogView(
  container: HTMLElement,
  state: StoreState,
  cb: LogViewCallbacks,
  options?: { readonly initialOpenBugReport?: boolean },
): void {
  const players = state.evaluation.players;
  const openBugReport = Boolean(options?.initialOpenBugReport);
  const appVersion = getAppVersion();
  const phase = state.evaluation.currentPhase;
  const phaseSummary = phase.day > 0 ? `${phase.stage} ${phase.day}` : 'Setup';
  const durationMs = computeGameDurationMs(state.log);
  const durationText = durationMs !== null ? formatDuration(durationMs) : null;

  let canShareFile = false;
  try {
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.canShare === 'function' &&
      typeof File === 'function'
    ) {
      const probe = new File(['{}'], 'werwolf-dm-bugreport.json', { type: 'application/json' });
      canShareFile = navigator.canShare({ files: [probe] });
    }
  } catch {
    canShareFile = false;
  }

  const firstPhaseIdx = state.log.findIndex((f) => f.kind === 'PhaseReached');

  type UnifiedEntry =
    | { readonly kind: 'fact'; readonly fact: GroundFact; readonly index: number; readonly sortTs: number }
    | { readonly kind: 'audit'; readonly audit: AuditEntry; readonly index: number; readonly sortTs: number };

  const factEntries: UnifiedEntry[] = state.log.map((fact, index) => ({
    kind: 'fact',
    fact,
    index,
    sortTs: typeof fact.ts === 'number' ? fact.ts : index,
  }));
  const auditEntries: UnifiedEntry[] = state.auditLog.map((audit, index) => ({
    kind: 'audit',
    audit,
    index: state.log.length + index,
    sortTs: audit.ts,
  }));

  const visibleEntries: UnifiedEntry[] =
    activeLogFilter === 'facts'
      ? [...factEntries].reverse()
      : activeLogFilter === 'audit'
        ? [...auditEntries].reverse()
        : [...factEntries, ...auditEntries].sort(
            (a, b) => b.sortTs - a.sortTs || b.index - a.index,
          );

  const renderRow = (entry: UnifiedEntry): string => {
    if (entry.kind === 'audit') {
      const a = entry.audit;
      return `
        <li class="fact-row audit-row">
          <span class="fact-time">${esc(formatClockTime(a.ts))}</span>
          <span class="fact-kind audit-kind-${esc(a.kind)}">${esc(a.kind)}</span>
          <span class="fact-text">${esc(a.summary)}</span>
        </li>`;
    }
    const f = entry.fact;
    const deletable = isFactDeletableInLog(f);
    const timeStr = formatClockTime(f.ts);
    const canJump = Boolean(cb.onJumpToFact && firstPhaseIdx >= 0 && entry.index >= firstPhaseIdx);
    return `
      <li class="fact-row">
        <span class="fact-seq">#${f.seq}</span>
        ${timeStr ? `<span class="fact-time">${esc(timeStr)}</span>` : ''}
        <span class="fact-kind">${esc(f.kind)}</span>
        <span class="fact-text">${esc(formatFact(f, players))}</span>
        ${
          canJump
            ? `<button type="button" class="btn btn-ghost btn-sm" data-jump-fact="${esc(f.id)}" title="Spielstand zu diesem Zeitpunkt ansehen">⏪</button>`
            : ''
        }
        ${
          deletable
            ? `<button type="button" class="btn btn-ghost btn-sm" data-del-fact="${esc(f.id)}" title="Aktion löschen & neu berechnen">✕</button>`
            : `<span class="fact-lock" title="Struktur-Fakt (über 1. Sitzplan oder ↩ Undo ändern)">🔒</span>`
        }
      </li>`;
  };

  container.innerHTML = `
    <div class="subview-wrap">
      <section class="card">
        <div class="card-head">
          <div class="btn-row-compact">
            <button type="button" class="btn btn-ghost btn-sm" id="close-log-btn">← Zurück</button>
            <h2>Log (${state.log.length})${durationText ? ` · ⏱️ ${esc(durationText)}` : ''}</h2>
          </div>
          <div class="btn-row-compact">
            <button type="button" class="btn btn-secondary btn-sm ${openBugReport ? 'is-active' : ''}" id="toggle-bugreport-btn">🐞 Bugreport</button>
            <button type="button" class="btn btn-secondary btn-sm" id="export-log-btn">⬇ Export</button>
            <button type="button" class="btn btn-secondary btn-sm" id="import-log-btn">⬆ Import</button>
            <input type="file" id="import-log-file" accept=".json,application/json" style="display:none" />
          </div>
        </div>
        <details class="debug-report-box" id="debug-report-box" ${openBugReport ? 'open' : ''}>
          <summary class="debug-report-summary">🐞 Bugreport / Debug-Export</summary>
          <div class="debug-report-body">
            <label class="bugreport-label" for="bugreport-feedback">Was ist falsch?</label>
            <textarea id="bugreport-feedback" class="bugreport-textarea" rows="3" placeholder="Kurz beschreiben, was passiert ist und was du erwartet hast…"></textarea>
            <div class="bugreport-meta muted small">v${esc(appVersion)} · ${state.log.length} Log-Einträge · ${state.auditLog.length} Änderungen · ${esc(phaseSummary)}${durationText ? ` · ⏱️ ${esc(durationText)}` : ''}</div>
            <div class="btn-row-compact">
              <button type="button" class="btn btn-primary btn-sm" id="download-bugreport-btn">⬇ Bugreport (.json)</button>
              <button type="button" class="btn btn-secondary btn-sm" id="copy-bugreport-btn">📋 Kopieren</button>
              ${
                canShareFile
                  ? '<button type="button" class="btn btn-secondary btn-sm" id="share-bugreport-btn">📤 Teilen</button>'
                  : ''
              }
            </div>
            <span class="bugreport-status muted small" id="bugreport-status" role="status"></span>
          </div>
        </details>
        <div class="log-filter-bar" role="tablist" aria-label="Log-Filter">
          <button type="button" class="btn btn-sm ${activeLogFilter === 'all' ? 'btn-accent' : 'btn-secondary'}" data-log-filter="all">Alle (${state.log.length + state.auditLog.length})</button>
          <button type="button" class="btn btn-sm ${activeLogFilter === 'facts' ? 'btn-accent' : 'btn-secondary'}" data-log-filter="facts">Datalog (${state.log.length})</button>
          <button type="button" class="btn btn-sm ${activeLogFilter === 'audit' ? 'btn-accent' : 'btn-secondary'}" data-log-filter="audit">Änderungen &amp; Sitzplan (${state.auditLog.length})</button>
        </div>
        ${
          visibleEntries.length === 0
            ? '<p class="muted">Leer.</p>'
            : `<ul class="fact-list">${visibleEntries.map(renderRow).join('')}</ul>`
        }
      </section>
    </div>
  `;

  container.querySelector('#close-log-btn')?.addEventListener('click', cb.onCloseLog);
  container.querySelectorAll<HTMLElement>('[data-log-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.logFilter as LogFilter | undefined;
      if (next) {
        activeLogFilter = next;
        renderLogView(container, state, cb, { initialOpenBugReport: bugBox?.open ?? false });
      }
    });
  });
  container.querySelectorAll<HTMLElement>('[data-jump-fact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.jumpFact;
      if (id) cb.onJumpToFact?.(id);
    });
  });
  container.querySelectorAll<HTMLElement>('[data-del-fact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.delFact;
      if (id) cb.onDeleteFact(id);
    });
  });

  const bugBox = container.querySelector<HTMLDetailsElement>('#debug-report-box');
  const feedbackEl = container.querySelector<HTMLTextAreaElement>('#bugreport-feedback');
  const statusEl = container.querySelector<HTMLElement>('#bugreport-status');

  const createReportJson = (): { readonly filename: string; readonly json: string } => {
    const report = buildDebugReport(state, feedbackEl?.value ?? '', {
      environment: {
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
        viewport:
          typeof window !== 'undefined'
            ? { width: window.innerWidth, height: window.innerHeight }
            : undefined,
        url: typeof location !== 'undefined' ? location.href : undefined,
      },
    });
    return {
      filename: formatDebugReportFilename(),
      json: JSON.stringify(report, null, 2),
    };
  };

  container.querySelector('#toggle-bugreport-btn')?.addEventListener('click', () => {
    if (!bugBox) return;
    bugBox.open = !bugBox.open;
    if (bugBox.open) {
      feedbackEl?.focus();
    }
  });

  container.querySelector('#download-bugreport-btn')?.addEventListener('click', () => {
    const { filename, json } = createReportJson();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    if (statusEl) statusEl.textContent = `✓ Gespeichert: ${filename}`;
  });

  container.querySelector('#copy-bugreport-btn')?.addEventListener('click', async () => {
    const { json } = createReportJson();
    let copied = false;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(json);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      const ta = document.createElement('textarea');
      ta.value = json;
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
    if (statusEl) {
      statusEl.textContent = copied
        ? '✓ Bugreport-JSON in Zwischenablage kopiert.'
        : 'Konnte nicht automatisch kopieren — nutze ⬇ Bugreport (.json).';
    }
  });

  container.querySelector('#share-bugreport-btn')?.addEventListener('click', async () => {
    const { filename, json } = createReportJson();
    try {
      const file = new File([json], filename, { type: 'application/json' });
      await navigator.share({
        files: [file],
        title: 'Werwolf DM Bugreport',
        text: (feedbackEl?.value ?? '').trim() || undefined,
      });
      if (statusEl) statusEl.textContent = `✓ Geteilt: ${filename}`;
    } catch {
      // User aborted or share unavailable — no noise
    }
  });

  container.querySelector('#export-log-btn')?.addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state.log, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `werwolf-dm-log-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  const importFile = container.querySelector<HTMLInputElement>('#import-log-file');
  container.querySelector('#import-log-btn')?.addEventListener('click', () => {
    importFile?.click();
  });
  importFile?.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const payload = parseImportedLogOrReport(parsed);
      if (!payload) {
        window.alert('Ungültiges Werwolf-DM JSON-Log oder Bugreport-Format.');
        return;
      }
      cb.onImportPayload(payload);
    } catch {
      window.alert('JSON-Datei konnte nicht gelesen werden.');
    } finally {
      importFile.value = '';
    }
  });
}
