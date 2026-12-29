/**
 * Share links from cloud storage (Mega, Google Drive, Dropbox, OneDrive, MediaFire, Pixeldrain) turned
 * into links to the file itself. Direct links from these services expire, so a download resolves its
 * share link again every time it starts or resumes.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { pipeline } from "node:stream/promises";
import { defaultUserAgent } from "./http.js";
import { isTransferShare, transferLink } from "./wetransfer.js";
import { readMediaDetails } from "./mediainfo.js";
import type { CloudEntry, MediaDetails } from "../shared/types.js";

/** A link to the file itself. */
export interface CloudFile {
  host: string;
  url: string;
  headers: Record<string, string>;
  name?: string;
  size: number; // -1 unknown
  /** Mega: the file arrives encrypted (AES-128-CTR) */
  mega?: { key: Buffer; iv: Buffer };
}

export interface CloudFolder {
  host: string;
  name: string;
  files: CloudEntry[];
}

/** A problem worth showing as is ("This file was removed from Mega"). */
export class CloudError extends Error {}

type Opts = { headers?: Record<string, string>; signal?: AbortSignal };

const HOSTS: [RegExp, string][] = [
  [/(^|\.)mega\.(nz|co\.nz|io)$/i, "Mega"],
  [/(^|\.)(drive|docs|drive\.usercontent)\.google\.com$/i, "Google Drive"],
  [/(^|\.)(dropbox\.com|dropboxusercontent\.com)$/i, "Dropbox"],
  [/(^|\.)(1drv\.ms|onedrive\.live\.com|sharepoint\.com)$/i, "OneDrive"],
  [/(^|\.)mediafire\.com$/i, "MediaFire"],
  [/(^|\.)pixeldrain\.(com|net)$/i, "Pixeldrain"],
  [/(^|\.)(terabox|teraboxapp|1024terabox|terabox\.app|teraboxlink|terasharelink|terafileshare|4funbox|mirrobox|nephobox|freeterabox|momerybox|tibibox)\.(com|app|co)$/i, "Terabox"],
];

/** The cloud service a share link belongs to, or null for an ordinary link. */
export function cloudHost(url: string): string | null {
  let host = "";
  try {
    const parsed = new URL(url);
    if (isTransferShare(parsed)) return "WeTransfer";
    host = parsed.hostname;
  } catch {
    return null;
  }
  if (/^(download\d*\.mediafire\.com|dl\.dropboxusercontent\.com)$/i.test(host)) return null; // already direct
  for (const [re, name] of HOSTS) if (re.test(host)) return name;
  return null;
}

export async function resolveCloud(url: string, opts: Opts = {}): Promise<CloudFile | CloudFolder> {
  switch (cloudHost(url)) {
    case "WeTransfer": {
      const ua = defaultUserAgent();
      try {
        const direct = await transferLink(url, ua, signalFor(opts));
        return { host: "WeTransfer", url: direct, size: -1, headers: { "User-Agent": ua } };
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        throw new CloudError((err as Error).message);
      }
    }
    case "Mega":
      return resolveMega(url, opts);
    case "Google Drive":
      return resolveDrive(url, opts);
    case "Dropbox":
      return resolveDropbox(url);
    case "OneDrive":
      return resolveOneDrive(url, opts);
    case "MediaFire":
      return resolveMediaFire(url, opts);
    case "Pixeldrain":
      return resolvePixeldrain(url, opts);
    case "Terabox":
      throw new CloudError(
        "Terabox only hands files to a signed-in account. Open the link in your browser, sign in, and click Download: the Lanes extension catches it.",
      );
    default:
      throw new CloudError("Not a cloud storage link");
  }
}

export const isFolder = (r: CloudFile | CloudFolder): r is CloudFolder => "files" in r;

// ------------------------------------------------------------------ helpers

function signalFor(opts: Opts, ms = 20_000): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return opts.signal ? AbortSignal.any([opts.signal, t]) : t;
}

function browserHeaders(opts: Opts): Record<string, string> {
  return { "User-Agent": opts.headers?.["User-Agent"] || defaultUserAgent(), ...(opts.headers?.Cookie ? { Cookie: opts.headers.Cookie } : {}) };
}

async function getText(url: string, opts: Opts): Promise<{ status: number; text: string; finalUrl: string; type: string }> {
  const res = await fetch(url, { headers: browserHeaders(opts), signal: signalFor(opts), redirect: "follow" });
  const type = res.headers.get("content-type") ?? "";
  if (!/text|json|xml/i.test(type)) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, text: "", finalUrl: res.url, type };
  }
  return { status: res.status, text: await res.text(), finalUrl: res.url, type };
}

export function b64url(s: string): Buffer {
  const b = s.replace(/-/g, "+").replace(/_/g, "/").replace(/,/g, "");
  return Buffer.from(b + "=".repeat((4 - (b.length % 4)) % 4), "base64");
}

const b64urlEncode = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function nameFromDisposition(d: string | null): string | undefined {
  if (!d) return undefined;
  const star = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(d);
  if (star)
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
    } catch {}
  return /filename\s*=\s*"?([^";]+)"?/.exec(d)?.[1]?.trim();
}

// ------------------------------------------------------------------ Mega

export type MegaLink = { kind: "file"; handle: string; key: string } | { kind: "folder"; handle: string; key: string; file?: string; sub?: string };

/** mega.nz/file/H#K, mega.nz/folder/H#K[/file/F | /folder/S], and the older #!H!K / #F!H!K forms. */
export function parseMegaLink(url: string): MegaLink | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const hash = decodeURIComponent(u.hash.replace(/^#/, ""));
  let m = /^\/(?:file|embed)\/([\w-]+)\/?$/.exec(u.pathname);
  if (m && hash) return { kind: "file", handle: m[1], key: hash.split(/[/?]/)[0] };
  m = /^\/folder\/([\w-]+)\/?$/.exec(u.pathname);
  if (m && hash) {
    const [key, ...rest] = hash.split("/");
    const tail = rest.join("/");
    const file = /^file\/([\w-]+)/.exec(tail)?.[1];
    const sub = /^folder\/([\w-]+)/.exec(tail)?.[1];
    return { kind: "folder", handle: m[1], key, file, sub };
  }
  m = /^!([\w-]+)!([\w-]+)/.exec(hash);
  if (m) return { kind: "file", handle: m[1], key: m[2] };
  m = /^F!([\w-]+)!([\w-]+)(?:[!@]([\w-]+))?/.exec(hash);
  if (m) return { kind: "folder", handle: m[1], key: m[2], file: m[3] };
  return null;
}

/** A file's 256-bit Mega key holds the AES key (both halves XORed) and the CTR nonce. */
export function megaFileKey(k: Buffer): { key: Buffer; iv: Buffer } {
  if (k.length !== 32) throw new CloudError("The key in this Mega link is incomplete. Copy the whole link, including the part after #.");
  const key = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) key[i] = k[i] ^ k[i + 16];
  const iv = Buffer.alloc(16);
  k.copy(iv, 0, 16, 24);
  return { key, iv };
}

/** File and folder names are stored encrypted: AES-CBC, zero IV, "MEGA{json}". */
export function megaAttrs(at: string, key: Buffer): { n?: string } {
  try {
    const d = crypto.createDecipheriv("aes-128-cbc", key, Buffer.alloc(16));
    d.setAutoPadding(false);
    const buf = Buffer.concat([d.update(b64url(at)), d.final()]);
    const s = buf.toString("utf8").replace(/\0+$/, "");
    if (!s.startsWith("MEGA{")) return {};
    return JSON.parse(s.slice(4));
  } catch {
    return {};
  }
}

/** The CTR counter for the 16-byte block at `block`: the nonce plus the block number, as one 128-bit number. */
export function ctrAt(iv: Buffer, block: number): Buffer {
  let n = BigInt("0x" + iv.toString("hex")) + BigInt(block);
  n &= (1n << 128n) - 1n;
  return Buffer.from(n.toString(16).padStart(32, "0"), "hex");
}

function ecbDecrypt(data: Buffer, key: Buffer): Buffer {
  const d = crypto.createDecipheriv("aes-128-ecb", key, null);
  d.setAutoPadding(false);
  return Buffer.concat([d.update(data), d.final()]);
}

const MEGA_ERRORS: Record<number, string> = {
  [-2]: "Mega didn't accept this link.",
  [-3]: "Mega is busy. Try again in a moment.",
  [-6]: "Mega says too many people are downloading this right now. Try again later.",
  [-9]: "This file isn't on Mega any more (it was deleted, or the link is wrong).",
  [-11]: "Mega refused access to this file.",
  [-14]: "The key in this Mega link is wrong.",
  [-16]: "Mega has blocked this file.",
  [-17]: "Mega's transfer limit is used up. Try again later.",
  [-18]: "Mega is temporarily unavailable. Try again later.",
};

let megaSeq = Math.floor(Math.random() * 1e9);

async function megaApi(cmd: object, opts: Opts, folder?: string): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://g.api.mega.co.nz/cs?id=${megaSeq++}${folder ? `&n=${folder}` : ""}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": defaultUserAgent() },
      body: JSON.stringify([cmd]),
      signal: signalFor(opts),
    });
    if (!res.ok) throw new CloudError(`Mega answered HTTP ${res.status}`);
    const body = await res.json();
    const r = Array.isArray(body) ? body[0] : body;
    if (typeof r === "number" && r < 0) {
      if (r === -3 && attempt < 3) {
        await new Promise((ok) => setTimeout(ok, 800 * (attempt + 1)));
        continue;
      }
      throw new CloudError(MEGA_ERRORS[r] ?? `Mega error ${r}`);
    }
    return r;
  }
}

interface MegaNode {
  h: string;
  p: string;
  t: number; // 0 file, 1 folder
  a: string;
  k: string;
  s?: number;
}

async function megaFolderNodes(handle: string, folderKey: Buffer, opts: Opts) {
  const r = await megaApi({ a: "f", c: 1, ca: 1, r: 1 }, opts, handle);
  const nodes: MegaNode[] = r?.f ?? [];
  return nodes.map((n) => {
    // "owner:key" (sometimes several, slash-separated): the key is encrypted with the folder key
    const enc = n.k?.split("/").map((x) => x.split(":")[1]).find(Boolean);
    let raw: Buffer | null = null;
    try {
      raw = enc ? ecbDecrypt(b64url(enc), folderKey) : null;
    } catch {}
    const attrKey = raw ? (n.t === 0 && raw.length >= 32 ? megaFileKey(raw.subarray(0, 32)).key : raw.subarray(0, 16)) : null;
    const name = attrKey ? megaAttrs(n.a, attrKey).n : undefined;
    return { ...n, raw, name: name || n.h };
  });
}

async function resolveMega(url: string, opts: Opts): Promise<CloudFile | CloudFolder> {
  const link = parseMegaLink(url);
  if (!link || !link.key) throw new CloudError("This Mega link has no key. Copy the whole link, including the part after #.");
  if (link.kind === "file") {
    const { key, iv } = megaFileKey(b64url(link.key));
    const r = await megaApi({ a: "g", g: 1, ssl: 2, p: link.handle }, opts);
    return megaFile(r, key, iv);
  }
  const folderKey = b64url(link.key);
  if (folderKey.length !== 16) throw new CloudError("The key in this Mega folder link is incomplete. Copy the whole link.");
  const nodes = await megaFolderNodes(link.handle, folderKey, opts);
  if (link.file) {
    const n = nodes.find((x) => x.h === link.file);
    if (!n || !n.raw || n.raw.length < 32) throw new CloudError("This file isn't in the Mega folder any more.");
    const { key, iv } = megaFileKey(n.raw.subarray(0, 32));
    const r = await megaApi({ a: "g", g: 1, ssl: 2, n: n.h }, opts, link.handle);
    return megaFile(r, key, iv);
  }
  // the whole folder (or one of its subfolders): every file in it, with its folder path in the name
  const byId = new Map(nodes.map((n) => [n.h, n]));
  const root = link.sub ?? nodes.find((n) => n.t === 1 && !byId.has(n.p))?.h;
  const pathOf = (n: (typeof nodes)[number]): string[] | null => {
    const parts: string[] = [];
    let cur = byId.get(n.p);
    while (cur && cur.h !== root) {
      parts.unshift(cur.name);
      cur = byId.get(cur.p);
    }
    return cur || !root ? parts : null; // null: not under the chosen folder
  };
  const files: CloudEntry[] = [];
  for (const n of nodes) {
    if (n.t !== 0) continue;
    const dirs = pathOf(n);
    if (!dirs) continue;
    files.push({ url: `https://mega.nz/folder/${link.handle}#${link.key}/file/${n.h}`, name: [...dirs, n.name].join("/"), size: n.s ?? -1 });
  }
  if (!files.length) throw new CloudError("This Mega folder is empty.");
  return { host: "Mega", name: (root && byId.get(root)?.name) || "Mega folder", files };
}

function megaFile(r: any, key: Buffer, iv: Buffer): CloudFile {
  if (typeof r?.e === "number" && r.e < 0) throw new CloudError(MEGA_ERRORS[r.e] ?? `Mega error ${r.e}`);
  if (!r?.g || typeof r.g !== "string") throw new CloudError("Mega didn't hand out this file. Its transfer limit may be used up; try again later.");
  const attrs = megaAttrs(r.at ?? "", key);
  if (r.at && !attrs.n) throw new CloudError("The key in this Mega link is wrong.");
  return { host: "Mega", url: r.g, headers: {}, name: attrs.n, size: Number(r.s ?? -1), mega: { key, iv } };
}

/** Turn a downloaded (encrypted) Mega file into the real one. */
export async function megaDecrypt(src: string, dest: string, mega: { key: Buffer; iv: Buffer }, onProgress?: (done: number) => void): Promise<void> {
  const d = crypto.createDecipheriv("aes-128-ctr", mega.key, mega.iv);
  let done = 0;
  const input = fs.createReadStream(src, { highWaterMark: 1 << 20 });
  input.on("data", (c) => {
    done += c.length;
    onProgress?.(done);
  });
  await pipeline(input, d, fs.createWriteStream(dest));
}

/**
 * A local web address that serves a Mega file decrypted, with byte ranges, so ffmpeg can read its
 * duration and streams without downloading it all.
 */
export function megaProxy(src: string, mega: { key: Buffer; iv: Buffer }, size: number): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let start = 0;
    let end = size - 1;
    const m = /bytes=(\d*)-(\d*)/.exec(String(req.headers.range ?? ""));
    if (m) {
      if (!m[1] && m[2]) start = Math.max(0, size - Number(m[2])); // "bytes=-N": the last N bytes
      else {
        if (m[1]) start = Number(m[1]);
        if (m[2]) end = Math.min(Number(m[2]), size - 1);
      }
    }
    if (start >= size || start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return res.end();
    }
    const head = {
      "Content-Type": "application/octet-stream",
      "Accept-Ranges": "bytes",
      "Content-Length": String(end - start + 1),
      ...(m ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    };
    if (req.method === "HEAD") {
      res.writeHead(m ? 206 : 200, head);
      return res.end();
    }
    const aligned = start - (start % 16);
    // Mega's file servers take the byte range as a path suffix
    const up = https.get(`${src}/${aligned}-${end}`, { headers: { "User-Agent": defaultUserAgent() } }, (ur) => {
      if ((ur.statusCode ?? 0) >= 400) {
        res.writeHead(502);
        ur.resume();
        return res.end();
      }
      res.writeHead(m ? 206 : 200, head);
      const d = crypto.createDecipheriv("aes-128-ctr", mega.key, ctrAt(mega.iv, aligned / 16));
      let skip = start - aligned;
      ur.pipe(d).on("data", (c: Buffer) => {
        if (skip) {
          const n = Math.min(skip, c.length);
          skip -= n;
          c = c.subarray(n);
        }
        if (c.length) res.write(c);
      });
      d.on("end", () => res.end());
      d.on("error", () => res.destroy());
    });
    up.on("error", () => res.destroy());
    req.on("close", () => up.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve({ url: `http://127.0.0.1:${port}/file`, close: () => server.close() });
    });
  });
}

/** Duration, resolution and codecs of a resolved cloud file (Mega through the decrypting proxy). */
export async function readCloudDetails(ffmpeg: string, f: CloudFile, signal?: AbortSignal): Promise<MediaDetails | null> {
  if (!f.mega) return readMediaDetails(ffmpeg, f.url, { headers: f.headers, signal });
  if (f.size <= 0) return null;
  const proxy = await megaProxy(f.url, f.mega, f.size);
  try {
    return await readMediaDetails(ffmpeg, proxy.url, { signal });
  } finally {
    proxy.close();
  }
}

// ------------------------------------------------------------------ Google Drive

export function driveTarget(url: string): { id: string; kind: "file" | "document" | "spreadsheets" | "presentation" | "folder" } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  let m = /\/(document|spreadsheets|presentation)\/d\/([\w-]+)/.exec(u.pathname);
  if (m) return { id: m[2], kind: m[1] as "document" };
  m = /\/folders\/([\w-]+)/.exec(u.pathname);
  if (m) return { id: m[1], kind: "folder" };
  m = /\/file\/d\/([\w-]+)/.exec(u.pathname);
  if (m) return { id: m[1], kind: "file" };
  const id = u.searchParams.get("id");
  if (id) return { id, kind: "file" };
  return null;
}

async function resolveDrive(url: string, opts: Opts): Promise<CloudFile> {
  const t = driveTarget(url);
  if (!t) throw new CloudError("This Google Drive link doesn't point to a file.");
  if (t.kind === "folder") throw new CloudError("Google Drive folders can't be downloaded as a whole yet. Open the folder and copy the link of each file.");
  if (t.kind !== "file") {
    const fmt = { document: "pdf", spreadsheets: "xlsx", presentation: "pptx" }[t.kind];
    return { host: "Google Drive", url: `https://docs.google.com/${t.kind}/d/${t.id}/export?format=${fmt}`, headers: {}, size: -1 };
  }
  let direct = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(t.id)}&export=download&confirm=t`;
  // Big files get a "can't scan for viruses" page first; its form holds the real link
  for (let i = 0; i < 2; i++) {
    const res = await fetch(direct, { headers: { ...browserHeaders(opts), Range: "bytes=0-0" }, signal: signalFor(opts), redirect: "follow" });
    const type = res.headers.get("content-type") ?? "";
    if (!/text\/html/i.test(type)) {
      const total = /\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1];
      const name = nameFromDisposition(res.headers.get("content-disposition"));
      await res.body?.cancel().catch(() => {});
      if (res.status >= 400) throw new CloudError(res.status === 404 ? "This Google Drive file wasn't found." : `Google Drive answered HTTP ${res.status}`);
      return { host: "Google Drive", url: direct, headers: {}, name, size: total ? Number(total) : -1 };
    }
    const html = await res.text();
    if (/quota exceeded|too many users have viewed or downloaded/i.test(html)) throw new CloudError("Google Drive says too many people downloaded this file today. Try again in a day.");
    if (/accounts\.google\.com|you need access|request access/i.test(html) || res.url.includes("accounts.google.com"))
      throw new CloudError("This Google Drive file isn't shared publicly. Ask for a link that “Anyone with the link” can open.");
    const form = /<form[^>]+id="download-form"[^>]+action="([^"]+)"[\s\S]*?<\/form>/.exec(html);
    if (!form) break;
    const action = new URL(form[1].replace(/&amp;/g, "&"), "https://drive.usercontent.google.com/");
    for (const inp of form[0].matchAll(/<input[^>]+name="([^"]+)"[^>]+value="([^"]*)"/g)) action.searchParams.set(inp[1], inp[2]);
    direct = action.toString();
  }
  throw new CloudError("Google Drive didn't hand out this file.");
}

// ------------------------------------------------------------------ Dropbox, OneDrive, MediaFire, Pixeldrain

function resolveDropbox(url: string): CloudFile {
  const u = new URL(url);
  u.searchParams.delete("raw");
  u.searchParams.set("dl", "1"); // folders arrive as one .zip
  return { host: "Dropbox", url: u.toString(), headers: {}, size: -1 };
}

async function resolveOneDrive(url: string, opts: Opts): Promise<CloudFile> {
  const u = new URL(url);
  if (/sharepoint\.com$/i.test(u.hostname)) {
    u.searchParams.set("download", "1");
    return { host: "OneDrive", url: u.toString(), headers: {}, size: -1 };
  }
  // the OneDrive share API takes the share link itself, encoded
  const api = `https://api.onedrive.com/v1.0/shares/u!${b64urlEncode(Buffer.from(url))}/root/content`;
  const res = await fetch(api, { headers: { ...browserHeaders(opts), Range: "bytes=0-0" }, signal: signalFor(opts), redirect: "follow" });
  await res.body?.cancel().catch(() => {});
  if (res.ok) return { host: "OneDrive", url: api, headers: {}, size: -1, name: nameFromDisposition(res.headers.get("content-disposition")) };
  // older links: their redirect says "redir", the download address says "download"
  const r2 = await fetch(url, { headers: browserHeaders(opts), signal: signalFor(opts), redirect: "manual" });
  const loc = r2.headers.get("location") ?? "";
  await r2.body?.cancel().catch(() => {});
  if (/onedrive\.live\.com\/redir/i.test(loc)) return { host: "OneDrive", url: loc.replace(/\/redir\b/, "/download"), headers: {}, size: -1 };
  throw new CloudError(res.status === 404 || res.status === 403 ? "This OneDrive file isn't shared publicly, or the link is wrong." : `OneDrive answered HTTP ${res.status}`);
}

async function resolveMediaFire(url: string, opts: Opts): Promise<CloudFile> {
  if (/\/folder\//i.test(url)) throw new CloudError("MediaFire folders can't be downloaded as a whole yet. Copy the link of each file.");
  const page = await getText(url, opts);
  if (!page.text) return { host: "MediaFire", url: page.finalUrl, headers: {}, size: -1 }; // it was the file already
  if (/File Removed|Invalid or Deleted File|file you requested has been removed/i.test(page.text)) throw new CloudError("This file was removed from MediaFire.");
  let direct = /href="(https?:\/\/download\d*\.mediafire\.com\/[^"]+)"/i.exec(page.text)?.[1];
  const scrambled = /data-scrambled-url="([^"]+)"/i.exec(page.text)?.[1];
  if (!direct && scrambled)
    try {
      direct = Buffer.from(scrambled, "base64").toString("utf8");
    } catch {}
  if (!direct) throw new CloudError("Couldn't find the download button on the MediaFire page.");
  return { host: "MediaFire", url: direct.replace(/&amp;/g, "&"), headers: { Referer: url }, size: -1 };
}

async function resolvePixeldrain(url: string, opts: Opts): Promise<CloudFile | CloudFolder> {
  const u = new URL(url);
  const base = `${u.protocol}//${u.host}`;
  const list = /\/l\/([\w-]+)/.exec(u.pathname)?.[1];
  if (list) {
    const r = await fetch(`${base}/api/list/${list}`, { signal: signalFor(opts) });
    if (!r.ok) throw new CloudError(r.status === 404 ? "This Pixeldrain list wasn't found." : `Pixeldrain answered HTTP ${r.status}`);
    const j = (await r.json()) as { title?: string; files?: { id: string; name: string; size: number }[] };
    return { host: "Pixeldrain", name: j.title || "Pixeldrain list", files: (j.files ?? []).map((f) => ({ url: `${base}/u/${f.id}`, name: f.name, size: f.size })) };
  }
  const id = /\/(?:u|api\/file)\/([\w-]+)/.exec(u.pathname)?.[1];
  if (!id) throw new CloudError("This Pixeldrain link doesn't point to a file.");
  const r = await fetch(`${base}/api/file/${id}/info`, { signal: signalFor(opts) });
  if (!r.ok) throw new CloudError(r.status === 404 ? "This file isn't on Pixeldrain any more." : `Pixeldrain answered HTTP ${r.status}`);
  const j = (await r.json()) as { name?: string; size?: number };
  return { host: "Pixeldrain", url: `${base}/api/file/${id}?download`, headers: {}, name: j.name, size: j.size ?? -1 };
}
