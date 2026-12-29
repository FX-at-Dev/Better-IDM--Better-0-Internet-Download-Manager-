// Turning network and yt-dlp errors into short sentences people can act on.

const BROWSER_NAME: Record<string, string> = {
  edge: "Edge",
  chrome: "Chrome",
  firefox: "Firefox",
  brave: "Brave",
  opera: "Opera",
  vivaldi: "Vivaldi",
  chromium: "Chromium",
  safari: "Safari",
  whale: "Whale",
};

export const browserName = (b: string): string => BROWSER_NAME[b.toLowerCase()] ?? b;

/** yt-dlp couldn't read the browser's cookies (browser open and locking them, Chrome's app-bound encryption…). */
export function isCookieReadError(msg: string): boolean {
  return /could not (copy|find|open|read|decrypt)[^\n]*cookie|cookie[^\n]*(database|could not|failed)|failed to decrypt|dpapi|app[- ]?bound|could not find [^\n]* profile|unsupported browser/i.test(msg);
}

/** The site wants a signed-in account (or the video is private, members-only or age-restricted). */
export function isSignInError(msg: string): boolean {
  return /sign in to confirm|sign in to view|please sign in|need to (log|sign) ?in|log ?in (is )?required|login required|requires? (authentication|a login|login|sign[- ]in|an account)|use --cookies|--cookies-from-browser|members[- ]only|join this channel|private video|video is private|age[- ]restricted|confirm your age|inappropriate for some users|empty media response|HTTP Error 401|registered users/i.test(
    msg,
  );
}

/** One readable sentence for a failed request, or the cleaned-up message itself. */
export function friendlyError(msg: string): string {
  if (/failed to establish|unreachable|getaddrinfo|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timed out|10051|10060|10065/i.test(msg))
    return "Couldn't reach the site. Check your internet connection and try again.";
  if (/HTTP Error 404|HTTP 404|not found/i.test(msg)) return "The page or file wasn't found (404).";
  if (/HTTP Error 403|HTTP 403|forbidden/i.test(msg)) return "The site refused the request (403).";
  if (/HTTP Error 410|HTTP 410/i.test(msg)) return "This link has expired (410). Copy a fresh one from the page.";
  if (/HTTP Error 400|HTTP 400|bad request/i.test(msg)) return "The site didn't accept this link (400). It may have expired: copy a fresh one from the page.";
  if (/HTTP Error 429|too many requests/i.test(msg)) return "The site is rate-limiting requests. Wait a minute and try again.";
  const clean = msg
    .replace(/^ERROR:\s*/i, "")
    .replace(/^\[[^\]]+\]\s*[\w-]+:\s*/, "")
    .replace(/\s*\(caused by[\s\S]*$/i, "")
    .replace(/\s*Use --cookies[\s\S]*$/i, "")
    .replace(/;?\s*please report this issue[\s\S]*$/i, "")
    .trim();
  return clean.length > 220 ? clean.slice(0, 217) + "…" : clean;
}

export type MediaErrorKind = "not-media" | "cookies" | "sign-in" | "other";

/** Why yt-dlp couldn't read a link, in words for the New download window and the download list. */
export function explainMediaError(msg: string, opts: { cookiesFrom?: string; site?: string; httpError?: string } = {}): { kind: MediaErrorKind; message: string } {
  const where = opts.site ? ` ${opts.site}` : "";
  if (opts.cookiesFrom && isCookieReadError(msg)) {
    const b = browserName(opts.cookiesFrom);
    return {
      kind: "cookies",
      message: `Lanes couldn't read ${b}'s cookies. Close ${b} completely and try again, or pick another browser in Settings → Video sites.`,
    };
  }
  if (/\[vimeo[^\]]*\]/i.test(msg) && /403|forbidden/i.test(msg))
    return { kind: "other", message: "Vimeo refused this request (403). Open the video page to check access, then retry. Vimeo may restrict this network." };
  if (/unsupported url|no video|no media|unable to extract|no suitable/i.test(msg))
    return { kind: "not-media", message: opts.httpError || "No video or downloadable file was found at this link." };
  if (/\[youtube[^\]]*\]/i.test(msg) && /sign in to confirm you[’']re not a bot/i.test(msg)) {
    const action = opts.cookiesFrom ? "Sign in to the site in " + browserName(opts.cookiesFrom) + ", then retry." : "Open YouTube in your browser and complete verification. If needed, enable Use cookies from browser in Settings → Video sites.";
    return { kind: "sign-in", message: "YouTube asked for verification on this connection. " + action };
  }
  if (isSignInError(msg)) {
    if (opts.cookiesFrom) {
      const b = browserName(opts.cookiesFrom);
      return {
        kind: "sign-in",
        message: `This${where} link needs a signed-in account, or it's private. Sign in to the site in ${b}, then try again.`,
      };
    }
    return {
      kind: "sign-in",
      message: `This${where} link needs you to be signed in, or it's private. Turn on “Use cookies from browser” in Settings → Video sites, then try again.`,
    };
  }
  // yt-dlp's generic reader failing on a page Lanes couldn't fetch either: the first error says more
  if (opts.httpError && /\[generic\]|unable to download webpage/i.test(msg)) return { kind: "other", message: opts.httpError };
  return { kind: "other", message: friendlyError(msg) || "Could not read this link" };
}
