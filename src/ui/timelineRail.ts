import type { StoreState } from '../store/gameStore.ts';
import { buildTimelineNodes } from '../store/timeline.ts';

export type TimelineRailCallbacks = {
  readonly onSelectPastFact: (factId: string) => void;
  readonly onSelectOpenPrompt: (promptKey: string) => void;
  readonly onReturnToHead: () => void;
  readonly onOpenRawLog: () => void;
};

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderTimelineRail(
  container: HTMLElement,
  state: StoreState,
  cb: TimelineRailCallbacks,
): void {
  const nodes = buildTimelineNodes(state);
  const inTimeTravel = state.timeTravelFactId !== null;

  const nodesHtml = nodes
    .map((n) => {
      const classes = [
        'tl-node',
        n.kind === 'phase' ? 'is-phase' : 'is-step',
        n.badge === '+' ? 'is-assign' : n.badge === '💊' ? 'is-drug' : '',
        `is-${n.status}`,
        n.isTimeTravelSelected ? 'is-timetravel' : '',
        n.isAfterTimeTravel ? 'is-after-tt' : '',
        n.hasConflict ? 'is-conflict' : '',
      ]
        .filter(Boolean)
        .join(' ');

      const badgeHtml = n.badge ? `<span class="tl-badge">${esc(n.badge)}</span>` : '';

      if (n.factId) {
        return `
          <button type="button"
                  class="${classes}"
                  data-timeline-fact="${esc(n.factId)}"
                  title="${esc(n.title)}">
            ${badgeHtml}
            <span class="tl-icon">${esc(n.icon)}</span>
            <span class="tl-tag">${esc(n.shortLabel)}</span>
            ${n.hasConflict ? '<span class="tl-warn" aria-label="Konflikt">!</span>' : ''}
          </button>`;
      }

      const canTapOpen = n.status === 'active';
      return `
        <button type="button"
                class="${classes}"
                ${n.promptKey ? `data-timeline-open="${esc(n.promptKey)}"` : ''}
                title="${esc(n.title)}"
                ${canTapOpen ? '' : 'disabled'}>
          ${badgeHtml}
          <span class="tl-icon">${esc(n.icon)}</span>
          <span class="tl-tag">${esc(n.shortLabel)}</span>
        </button>`;
    })
    .join('');

  container.innerHTML = `
    <div class="tl-track" id="tl-track">
      ${
        inTimeTravel
          ? `<button type="button" class="tl-head-btn" id="timeline-head-btn" title="Zurück zum Jetzt">▶</button>`
          : ''
      }
      <div class="tl-spine"></div>
      <div class="tl-list" id="tl-list">
        ${nodesHtml}
      </div>
    </div>
    <button type="button" class="tl-log-btn" id="open-raw-log-btn" title="Log & JSON">≡</button>
  `;

  container.querySelectorAll<HTMLElement>('[data-timeline-fact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const fId = btn.dataset.timelineFact;
      if (fId) cb.onSelectPastFact(fId);
    });
  });

  container.querySelectorAll<HTMLElement>('[data-timeline-open]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pKey = btn.dataset.timelineOpen;
      if (pKey) cb.onSelectOpenPrompt(pKey);
    });
  });

  container.querySelector('#timeline-head-btn')?.addEventListener('click', cb.onReturnToHead);
  container.querySelector('#open-raw-log-btn')?.addEventListener('click', cb.onOpenRawLog);

  const track = container.querySelector<HTMLElement>('#tl-track');
  const focusEl =
    container.querySelector<HTMLElement>('.tl-node.is-timetravel') ??
    container.querySelector<HTMLElement>('.tl-node.is-active');
  if (track && focusEl) {
    const targetTop =
      focusEl.offsetTop - Math.max(0, (track.clientHeight - focusEl.offsetHeight) / 2);
    track.scrollTop = Math.max(0, targetTop);
  }
}
