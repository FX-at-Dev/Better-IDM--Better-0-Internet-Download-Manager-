export interface Handoff {
  url: string;
  referer?: string;
}

/**
 * "Download in browser": give a download back to the browser, for links Lanes can't fetch
 * (one-time links, sites that only work inside the browser) without switching the extension off.
 *
 *  1. The link is queued; the extension collects it (GET /api/handoff) and starts it as an ordinary
 *     browser download, which it then leaves alone.
 *  2. If no extension collects it within a few seconds, the link opens in the default browser.
 *  3. For a couple of minutes the link "passes": if an extension offers it back to Lanes, Lanes
 *     declines, so the browser keeps the download.
 */
export class BrowserHandoff {
  private queue: (Handoff & { id: number })[] = [];
  private pass = new Map<string, number>();
  private next = 1;

  constructor(
    private open: (url: string) => void,
    private waitMs = 4000,
    private passMs = 120_000,
  ) {}

  send(url: string, referer?: string): boolean {
    if (!/^https?:\/\//i.test(url)) return false;
    const id = this.next++;
    this.pass.set(url, Date.now() + this.passMs);
    this.queue.push({ id, url, referer });
    setTimeout(() => {
      const i = this.queue.findIndex((h) => h.id === id);
      if (i < 0) return; // an extension took it
      this.queue.splice(i, 1);
      this.open(url);
    }, this.waitMs);
    return true;
  }

  /** Hand-offs waiting for the extension (each is given out once). */
  take(): Handoff[] {
    return this.queue.splice(0).map(({ url, referer }) => ({ url, ...(referer ? { referer } : {}) }));
  }

  /** True if any of these links was just handed back to the browser on purpose. */
  passes(...urls: unknown[]): boolean {
    const now = Date.now();
    for (const [u, until] of this.pass) if (until < now) this.pass.delete(u);
    return urls.some((u) => typeof u === "string" && this.pass.has(u));
  }
}
