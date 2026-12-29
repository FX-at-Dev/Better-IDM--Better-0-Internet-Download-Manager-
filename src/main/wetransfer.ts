const wtHost = /(^|\.)(wetransfer\.com|we\.tl)$/i;

export function fromWeTransfer(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    return wtHost.test(new URL(value).hostname);
  } catch {
    return false;
  }
}

export function isTransferShare(url: URL): boolean {
  return (url.hostname === "we.tl" && /^\/t-[\w-]+\/?$/.test(url.pathname)) ||
    (/(^|\.)wetransfer\.com$/i.test(url.hostname) && url.pathname.startsWith("/downloads/"));
}

// Keep the anonymous page session local to WeTransfer. Never send browser cookies to the file server.
export async function transferLink(input: string, ua: string, signal: AbortSignal): Promise<string> {
  const origin = "https://wetransfer.com";
  const fallback = "Open this transfer in your browser and click Download there.";
  let page = new URL(input);
  page.protocol = "https:";
  const cookies = new Map<string, string>();
  const cookie = () => Array.from(cookies, ([k,v]) => k + "=" + v).join("; ");
  let match: RegExpExecArray | null = null;
  for (let i = 0; i < 6; i++) {
    if (page.protocol !== "https:" || page.port || page.username || page.password) break;
    // WeTransfer sometimes redirects a valid share to an alternate landing page.
    // Keep the original transfer identity and only follow that detour on the same service.
    if (!isTransferShare(page) && !(match && page.origin === origin)) break;
    match ??= /^\/downloads\/([\w-]+)\/(?:([\w-]+)\/)?([\w-]+)\/?$/.exec(page.pathname);
    const res = await fetch(page, { signal, redirect: "manual", headers: {
      "User-Agent": ua, ...(page.origin === origin ? { Cookie: cookie() } : {}),
    }});
    if (page.origin === origin) {
      for (const line of res.headers.getSetCookie()) {
        const pair = line.split(";")[0];
        const sep = pair.indexOf("=");
        if (sep > 0) cookies.set(pair.slice(0, sep), pair.slice(sep + 1));
      }
    }
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      page = new URL(location, page);
      continue;
    }
    if (res.status === 410 || res.status === 404) throw new Error("This WeTransfer link has expired or was removed.");
    if (!res.ok || !match) break;
    const [, id, recipient_id, security_hash] = match;
    const html = await res.text();
    const csrf = /<meta[^>]+name=["']csrf-token["'][^>]+content=["']([^"']+)/i.exec(html)?.[1];
    const reply = await fetch(origin + "/api/v4/transfers/" + id + "/download", {
      method: "POST", redirect: "error", signal,
      headers: {
        "User-Agent": ua, Accept: "application/json", "Content-Type": "application/json",
        Origin: origin, Referer: page.href, Cookie: cookie(),
        ...(csrf ? { "X-CSRF-Token": csrf } : {}),
      },
      body: JSON.stringify({ intent: "entire_transfer", security_hash, recipient_id }),
    });
    const data = await reply.json().catch(() => null) as { direct_link?: string; error?: string } | null;
    if (reply.ok && data?.direct_link && /^https:\/\//i.test(data.direct_link)) return data.direct_link;
    if (reply.status === 410 || /expired|deleted/i.test(data?.error ?? "")) throw new Error("This WeTransfer link has expired or was removed.");
    if (reply.status === 429) throw new Error("WeTransfer is limiting downloads. Try again later.");
    break;
  }
  throw new Error("WeTransfer did not return a file. " + fallback);
}
