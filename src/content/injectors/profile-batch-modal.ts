/**
 * Downplaygram Profile Batch Download Modal
 * Isolated Shadow DOM dialog for configuring, scanning, pausing, and downloading
 * all posts from an Instagram profile safely with rate-limit protection.
 */

import { fetchProfilePostsBatch, type ProfilePostFile } from '../../lib/profile-posts';
import { downloadFile } from '../../lib/downloader';
import { sanitizeUsername } from '../../lib/sanitizer';
import { iconClose, iconDownload, iconSpinner } from '../../ui/icons';
import { SYSTEM_FONT_FAMILY } from '../../ui/theme';

const MODAL_ID = 'downplaygram-profile-batch-modal';

export class ProfileBatchModal {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  private username = '';
  private maxPosts: number | 'all' = 24;
  private mediaFilter: 'all' | 'photo' | 'video' = 'all';
  private abortController: AbortController | null = null;
  private isPaused = false;
  private isRunning = false;
  private keyHandler: ((e: KeyboardEvent) => void) | null = null;

  constructor() {
    const existing = document.getElementById(MODAL_ID);
    if (existing) {
      this.host = existing;
      this.shadow = existing.shadowRoot || existing.attachShadow({ mode: 'open' });
    } else {
      this.host = document.createElement('div');
      this.host.id = MODAL_ID;
      this.shadow = this.host.attachShadow({ mode: 'open' });
      document.body?.appendChild(this.host);
    }
    this.attachIsolation();
  }

  private attachIsolation(): void {
    const stop = (e: Event) => e.stopPropagation();
    this.shadow.addEventListener('keydown', stop, true);
    this.shadow.addEventListener('keyup', stop, true);
    this.shadow.addEventListener('wheel', stop, { capture: true, passive: true });
  }

  public open(rawUsername: string): void {
    this.username = sanitizeUsername(rawUsername);
    if (!this.host.parentElement && document.body) {
      document.body.appendChild(this.host);
    }
    this.isPaused = false;
    this.isRunning = false;
    this.host.style.display = 'block';
    this.bindEsc();
    this.renderConfigView();
  }

  public close(): void {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    this.isRunning = false;
    this.isPaused = false;
    this.host.style.display = 'none';
    this.unbindEsc();
  }

  private bindEsc(): void {
    this.unbindEsc();
    this.keyHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.close();
    };
    window.addEventListener('keydown', this.keyHandler);
  }

  private unbindEsc(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler);
      this.keyHandler = null;
    }
  }

  private getStyles(): string {
    return `
      :host {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        font-family: ${SYSTEM_FONT_FAMILY};
      }
      * { box-sizing: border-box; }
      .backdrop {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.78);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      .card {
        width: 100%;
        max-width: 400px;
        background: #111113;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 16px;
        color: #fafafa;
        box-shadow: 0 24px 56px rgba(0, 0, 0, 0.75);
        overflow: hidden;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 18px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      }
      .title {
        font-size: 15px;
        font-weight: 700;
        margin: 0;
      }
      .subtitle {
        font-size: 12px;
        color: #a1a1aa;
        margin-top: 2px;
      }
      .close-btn {
        background: transparent;
        border: none;
        color: #a1a1aa;
        cursor: pointer;
        padding: 6px;
        border-radius: 8px;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .close-btn:hover { background: rgba(255,255,255,0.08); color: #fff; }
      .body { padding: 18px; display: flex; flex-direction: column; gap: 16px; }
      .section-label {
        font-size: 12px;
        font-weight: 600;
        color: #d4d4d8;
        margin-bottom: 8px;
        display: block;
      }
      .chip-grid {
        display: grid;
        grid-template-columns: repeat(2, 1fr);
        gap: 8px;
      }
      .chip-row-3 {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 8px;
      }
      .chip {
        background: #18181b;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 10px;
        padding: 9px 10px;
        color: #d4d4d8;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        text-align: center;
        transition: all 0.15s ease;
      }
      .chip:hover { border-color: rgba(91, 142, 199, 0.5); color: #fff; }
      .chip.active {
        background: rgba(49, 91, 140, 0.25);
        border-color: #5b8ec7;
        color: #ffffff;
        font-weight: 600;
      }
      .notice {
        font-size: 11.5px;
        line-height: 1.45;
        color: #a1a1aa;
        background: rgba(255, 255, 255, 0.03);
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 10px;
        padding: 10px 12px;
      }
      .footer {
        display: flex;
        gap: 8px;
        padding: 14px 18px;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
      }
      .btn-primary {
        flex: 1;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        background: #315B8C;
        color: #ffffff;
        border: none;
        border-radius: 10px;
        padding: 10px 14px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .btn-primary:hover { background: #3b6ca4; }
      .btn-secondary {
        background: #18181b;
        color: #e4e4e7;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 10px;
        padding: 10px 14px;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
      }
      .btn-secondary:hover { background: #27272a; }
      .btn-danger {
        background: rgba(239, 68, 68, 0.14);
        color: #f87171;
        border: 1px solid rgba(239, 68, 68, 0.3);
        border-radius: 10px;
        padding: 10px 14px;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
      }
      .progress-track {
        width: 100%;
        height: 6px;
        background: rgba(255, 255, 255, 0.08);
        border-radius: 999px;
        overflow: hidden;
      }
      .progress-fill {
        height: 100%;
        background: #5b8ec7;
        width: 0%;
        transition: width 0.2s ease;
      }
      .status-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 12.5px;
        color: #e4e4e7;
        font-variant-numeric: tabular-nums;
      }
      .error-box {
        font-size: 12px;
        color: #fca5a5;
        background: rgba(239, 68, 68, 0.12);
        border: 1px solid rgba(239, 68, 68, 0.3);
        border-radius: 10px;
        padding: 10px 12px;
      }
    `;
  }

  private renderConfigView(): void {
    this.shadow.innerHTML = `
      <style>${this.getStyles()}</style>
      <div class="backdrop" id="modal-backdrop">
        <div class="card" role="dialog" aria-modal="true" aria-label="Unduh Postingan Profil">
          <div class="header">
            <div>
              <div class="title">Unduh Postingan Profil</div>
              <div class="subtitle">@${this.username}</div>
            </div>
            <button class="close-btn" id="btn-close" aria-label="Tutup">${iconClose(18, 'currentColor')}</button>
          </div>
          <div class="body">
            <div>
              <span class="section-label">Jumlah Postingan</span>
              <div class="chip-grid" id="limit-chips">
                <button type="button" class="chip ${this.maxPosts === 12 ? 'active' : ''}" data-limit="12">12 Terbaru</button>
                <button type="button" class="chip ${this.maxPosts === 24 ? 'active' : ''}" data-limit="24">24 Terbaru</button>
                <button type="button" class="chip ${this.maxPosts === 50 ? 'active' : ''}" data-limit="50">50 Terbaru</button>
                <button type="button" class="chip ${this.maxPosts === 'all' ? 'active' : ''}" data-limit="all">Semua Postingan</button>
              </div>
            </div>
            <div>
              <span class="section-label">Jenis Media</span>
              <div class="chip-row-3" id="filter-chips">
                <button type="button" class="chip ${this.mediaFilter === 'all' ? 'active' : ''}" data-filter="all">Semua</button>
                <button type="button" class="chip ${this.mediaFilter === 'photo' ? 'active' : ''}" data-filter="photo">Foto</button>
                <button type="button" class="chip ${this.mediaFilter === 'video' ? 'active' : ''}" data-filter="video">Video</button>
              </div>
            </div>
            <div class="notice">
              Setiap slide carousel dan video diambil pada resolusi penuh dengan jeda otomatis agar sesi Instagram tetap aman dari rate-limit.
            </div>
          </div>
          <div class="footer">
            <button type="button" class="btn-secondary" id="btn-cancel">Batal</button>
            <button type="button" class="btn-primary" id="btn-start">
              ${iconDownload(16, 'currentColor')}
              <span>Mulai Unduh</span>
            </button>
          </div>
        </div>
      </div>
    `;

    this.shadow.querySelector('#modal-backdrop')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget && !this.isRunning) this.close();
    });
    this.shadow.querySelector('#btn-close')?.addEventListener('click', () => this.close());
    this.shadow.querySelector('#btn-cancel')?.addEventListener('click', () => this.close());

    this.shadow.querySelectorAll<HTMLButtonElement>('#limit-chips .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.limit;
        this.maxPosts = val === 'all' ? 'all' : Number(val) || 24;
        this.shadow.querySelectorAll('#limit-chips .chip').forEach((c) => c.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    this.shadow.querySelectorAll<HTMLButtonElement>('#filter-chips .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.mediaFilter = (btn.dataset.filter as 'all' | 'photo' | 'video') || 'all';
        this.shadow.querySelectorAll('#filter-chips .chip').forEach((c) => c.classList.remove('active'));
        btn.classList.add('active');
      });
    });

    this.shadow.querySelector('#btn-start')?.addEventListener('click', () => {
      this.startBatchDownload();
    });
  }

  private renderProgressView(): void {
    this.shadow.innerHTML = `
      <style>${this.getStyles()}</style>
      <div class="backdrop">
        <div class="card" role="dialog" aria-modal="true" aria-label="Progres Unduhan Profil">
          <div class="header">
            <div>
              <div class="title">Mengunduh @${this.username}</div>
              <div class="subtitle" id="batch-phase">Memindai postingan...</div>
            </div>
            <button class="close-btn" id="btn-close" aria-label="Tutup">${iconClose(18, 'currentColor')}</button>
          </div>
          <div class="body">
            <div class="status-row">
              <span id="batch-status-text" style="display:flex;align-items:center;gap:8px;">
                ${iconSpinner(15, '#5b8ec7')} Menghubungi Instagram...
              </span>
              <span id="batch-count-text">0</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" id="batch-progress-bar"></div>
            </div>
            <div id="batch-error-slot"></div>
          </div>
          <div class="footer" id="batch-footer">
            <button type="button" class="btn-secondary" id="btn-pause">Jeda</button>
            <button type="button" class="btn-danger" id="btn-abort">Batalkan</button>
          </div>
        </div>
      </div>
    `;

    this.shadow.querySelector('#btn-close')?.addEventListener('click', () => this.close());
    this.shadow.querySelector('#btn-abort')?.addEventListener('click', () => {
      this.abortController?.abort();
    });

    const pauseBtn = this.shadow.querySelector<HTMLButtonElement>('#btn-pause');
    pauseBtn?.addEventListener('click', () => {
      this.isPaused = !this.isPaused;
      pauseBtn.textContent = this.isPaused ? 'Lanjutkan' : 'Jeda';
      const statusText = this.shadow.querySelector('#batch-status-text');
      if (statusText && this.isPaused) {
        statusText.textContent = 'Dijeda oleh pengguna';
      }
    });
  }

  private async startBatchDownload(): Promise<void> {
    this.isRunning = true;
    this.isPaused = false;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;

    this.renderProgressView();

    const phaseEl = this.shadow.querySelector('#batch-phase');
    const statusText = this.shadow.querySelector('#batch-status-text');
    const countText = this.shadow.querySelector('#batch-count-text');
    const barEl = this.shadow.querySelector<HTMLElement>('#batch-progress-bar');
    const errorSlot = this.shadow.querySelector('#batch-error-slot');
    const footerEl = this.shadow.querySelector('#batch-footer');

    try {
      const scanRes = await fetchProfilePostsBatch(this.username, {
        maxPosts: this.maxPosts,
        mediaFilter: this.mediaFilter,
        signal,
        onPageProgress: (posts, filesCount) => {
          if (statusText) statusText.textContent = `Memindai ${posts} postingan...`;
          if (countText) countText.textContent = `${filesCount} file`;
        },
      });

      if (signal.aborted) {
        this.finishProgress('Dibatalkan', `Pemindaian dihentikan.`);
        return;
      }

      const files: ProfilePostFile[] = scanRes.files;
      if (files.length === 0) {
        this.finishProgress('Selesai', 'Tidak ada media yang cocok ditemukan di profil ini.');
        return;
      }

      if (phaseEl) {
        phaseEl.textContent =
          scanRes.stoppedReason === 'rate_limited'
            ? `Batas laju tercapai — mengunduh ${files.length} file yang ditemukan`
            : `${scanRes.postsScanned} postingan ditemukan • ${files.length} file`;
      }

      let successful = 0;
      let failed = 0;

      for (let i = 0; i < files.length; i++) {
        while (this.isPaused && !signal.aborted) {
          await new Promise((r) => setTimeout(r, 250));
        }
        if (signal.aborted) break;

        const file = files[i]!;
        if (statusText) statusText.textContent = `Mengunduh ${file.shortcode}...`;
        if (countText) countText.textContent = `${i + 1} / ${files.length}`;
        if (barEl) barEl.style.width = `${Math.round(((i + 1) / files.length) * 100)}%`;

        const dlRes = await downloadFile(file.url, file.filepath, { silent: true });
        if (dlRes.success) {
          successful++;
        } else {
          failed++;
        }

        if (i < files.length - 1 && !signal.aborted) {
          await new Promise((r) => setTimeout(r, 500));
        }
      }

      const summary = signal.aborted
        ? `Dihentikan (${successful} terunduh)`
        : failed > 0
          ? `Selesai: ${successful} berhasil, ${failed} gagal`
          : `Berhasil mengunduh ${successful} file ke Downplaygram/${scanRes.username}/posts/`;

      this.finishProgress(signal.aborted ? 'Dibatalkan' : 'Unduhan Selesai', summary, barEl, footerEl);
    } catch (err: any) {
      if (errorSlot) {
        errorSlot.innerHTML = '';
        const errDiv = document.createElement('div');
        errDiv.className = 'error-box';
        errDiv.textContent = err?.message || 'Gagal mengambil postingan profil.';
        errorSlot.appendChild(errDiv);
      }
      this.finishProgress('Gagal', 'Terjadi kendala saat memproses profil.', barEl, footerEl);
    } finally {
      this.isRunning = false;
      this.abortController = null;
    }
  }

  private finishProgress(
    phaseLabel: string,
    statusLabel: string,
    barEl?: HTMLElement | null,
    footerEl?: Element | null
  ): void {
    const phaseEl = this.shadow.querySelector('#batch-phase');
    const statusText = this.shadow.querySelector('#batch-status-text');
    if (phaseEl) phaseEl.textContent = phaseLabel;
    if (statusText) statusText.textContent = statusLabel;
    if (barEl && phaseLabel === 'Unduhan Selesai') barEl.style.width = '100%';

    const footer = footerEl || this.shadow.querySelector('#batch-footer');
    if (footer) {
      footer.innerHTML = `<button type="button" class="btn-primary" id="btn-done">Tutup</button>`;
      footer.querySelector('#btn-done')?.addEventListener('click', () => this.close());
    }
  }
}

let modalInstance: ProfileBatchModal | null = null;

export function openProfileBatchModal(username: string): void {
  if (!modalInstance) {
    modalInstance = new ProfileBatchModal();
  }
  modalInstance.open(username);
}
