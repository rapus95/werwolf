const BANNER_ID = 'pwa-update-banner';
const UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

export function mountUpdateBanner(onApply: () => void): HTMLElement {
  const existing = document.getElementById(BANNER_ID);
  if (existing) existing.remove();

  const banner = document.createElement('div');
  banner.id = BANNER_ID;
  banner.className = 'pwa-update-banner';
  banner.setAttribute('role', 'status');
  banner.setAttribute('aria-live', 'polite');

  banner.innerHTML = `
    <span class="pwa-update-text">✨ Neue Version verfügbar</span>
    <div class="pwa-update-actions">
      <button type="button" class="btn btn-primary btn-sm" id="pwa-update-apply-btn">↻ Aktualisieren</button>
      <button type="button" class="btn btn-ghost btn-sm" id="pwa-update-dismiss-btn" aria-label="Hinweis schließen">✕</button>
    </div>
  `;

  const applyBtn = banner.querySelector<HTMLButtonElement>('#pwa-update-apply-btn');
  const dismissBtn = banner.querySelector<HTMLButtonElement>('#pwa-update-dismiss-btn');

  applyBtn?.addEventListener('click', () => {
    applyBtn.disabled = true;
    applyBtn.textContent = 'Aktualisiere…';
    onApply();
  });

  dismissBtn?.addEventListener('click', () => {
    banner.remove();
  });

  document.body.appendChild(banner);
  return banner;
}

export function initPwaUpdater(): void {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }

  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  const promptForWorker = (worker: ServiceWorker | null): void => {
    if (!worker) return;
    mountUpdateBanner(() => {
      worker.postMessage({ type: 'SKIP_WAITING' });
    });
  };

  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('./sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        if (reg.waiting) {
          promptForWorker(reg.waiting);
        }

        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              promptForWorker(reg.waiting ?? installing);
            }
          });
        });

        const checkUpdate = (): void => {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
          void reg.update().catch(() => undefined);
        };

        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            checkUpdate();
          }
        });

        window.addEventListener('online', checkUpdate);
        window.setInterval(checkUpdate, UPDATE_CHECK_INTERVAL_MS);
      })
      .catch(() => undefined);
  });
}
