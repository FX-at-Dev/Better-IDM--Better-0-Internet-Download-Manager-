import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startApi } from "../src/main/api.js";
import { defaultSettings } from "../src/main/store.js";
import { BrowserHandoff } from "../src/main/handoff.js";

const PORT = 46813;
const SELF = `http://127.0.0.1:${PORT}`;
const settings = { ...defaultSettings(), extensionBrowsers: [] as string[] };
const calls: { seen: string[]; open: string[]; ask: number; add: number } = { seen: [], open: [], ask: 0, add: 0 };
let server: http.Server;
const opened: string[] = [];
const handoff = new BrowserHandoff((u) => opened.push(u), 150);

before(async () => {
  server = await startApi(
    {
      version: "9.9.9",
      settings: () => settings,
      add: () => (calls.add++, { added: ["x"], duplicates: [], errors: [] }),
      ask: () => void calls.ask++,
      show: () => {},
      extensionSeen: (b) => {
        calls.seen.push(b);
        settings.extensionBrowsers = [...new Set([...settings.extensionBrowsers, b])];
      },
      extensionPaths: () => ({ chrome: "C:\\Users\\a\\Lanes\\extension\\chrome", firefox: "C:\\x\\firefox\\manifest.json" }),
      storeLinks: () => ({}),
      openForSetup: (a, b) => void calls.open.push(`${a}:${b}`),
      takeHandoffs: () => handoff.take(),
      passes: (...u) => handoff.passes(...u),
    },
    PORT,
  );
});
after(() => server.close());

function req(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port: PORT, method, path, headers: { Host: `127.0.0.1:${PORT}`, ...headers } }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode!, text, headers: res.headers }));
    });
    r.on("error", reject);
    if (body) r.write(body);
    r.end();
  });
}

test("setup page is served with the extension folder and a locked-down CSP", async () => {
  const r = await req("GET", "/welcome");
  assert.equal(r.status, 200);
  assert.match(r.headers["content-type"] ?? "", /text\/html/);
  assert.match(r.text, /Add Lanes to/);
  assert.ok(r.text.includes("C:\\Users\\a\\Lanes\\extension\\chrome"));
  assert.match(String(r.headers["content-security-policy"]), /connect-src 'self'/);
});

test("setup page status reports connected browsers", async () => {
  const r = await req("GET", "/welcome/status");
  assert.deepEqual(JSON.parse(r.text), { connected: [] });
});

test("only the setup page itself may trigger its actions", async () => {
  const body = JSON.stringify({ action: "folder", browser: "edge" });
  const json = { "Content-Type": "application/json" };
  assert.equal((await req("POST", "/welcome/open", { ...json, Origin: "https://evil.example" }, body)).status, 403);
  assert.equal((await req("POST", "/welcome/open", json, body)).status, 403, "no Origin = not from the page");
  assert.equal((await req("GET", "/welcome", { Origin: "https://evil.example" })).status, 403);
  assert.equal(calls.open.length, 0);
  const ok = await req("POST", "/welcome/open", { ...json, Origin: SELF }, body);
  assert.equal(ok.status, 200);
  assert.deepEqual(calls.open, ["folder:edge"]);
  const bad = await req("POST", "/welcome/open", { ...json, Origin: SELF }, JSON.stringify({ action: "rm -rf", browser: "edge" }));
  assert.equal(bad.status, 400);
});

test("DNS rebinding: a foreign Host header is refused everywhere", async () => {
  assert.equal((await req("GET", "/welcome", { Host: "attacker.example" })).status, 403);
});

test("the extension checking in marks its browser as connected", async () => {
  const edgeUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Edg/140.0";
  const r = await req("GET", "/api/ping", { Origin: "chrome-extension://abc", "X-Lanes-Extension": "1", "User-Agent": edgeUA });
  assert.equal(r.status, 200);
  assert.deepEqual(calls.seen, ["Edge"]);
  const s = await req("GET", "/welcome/status");
  assert.deepEqual(JSON.parse(s.text), { connected: ["Edge"] });
});

test("web pages can't add downloads; caught downloads open the download window by default", async () => {
  const json = { "Content-Type": "application/json" };
  const ext = { ...json, Origin: "chrome-extension://abc" };
  const body = JSON.stringify({ url: "https://example.com/a.zip", filename: "a.zip" });
  assert.equal((await req("POST", "/api/add", { ...json, Origin: "https://evil.example" }, body)).status, 403);
  assert.equal((await req("POST", "/api/add", { ...json, Origin: SELF }, body)).status, 403, "the setup page can't add downloads either");

  // default: the same New download window as a pasted link
  assert.equal(settings.downloadDialog, true);
  const r = await req("POST", "/api/add", ext, body);
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.text).asked, true);
  assert.equal(calls.ask, 1);
  assert.equal(calls.add, 0);

  // switched off: caught files start straight away
  settings.downloadDialog = false;
  const direct = await req("POST", "/api/add", ext, body);
  assert.equal(direct.status, 200);
  assert.equal(calls.add, 1);
  assert.equal(calls.ask, 1);
  settings.downloadDialog = true;

  // videos always open the quality picker
  const v = await req("POST", "/api/add", ext, JSON.stringify({ url: "https://youtube.com/watch?v=x", media: true }));
  assert.equal(JSON.parse(v.text).asked, true);
  assert.equal(calls.ask, 2);
});

test("Download in browser: the extension collects the hand-off, and Lanes won't take that link back", async () => {
  const ext = { "Content-Type": "application/json", Origin: "chrome-extension://abc" };
  const link = "https://download.example.com/one-time?token=abc";
  assert.equal(handoff.send(link, "https://example.com/page"), true);
  assert.equal(handoff.send("javascript:alert(1)"), false, "only web links");

  // web pages can't read the queue
  assert.equal((await req("GET", "/api/handoff", { Origin: "https://evil.example" })).status, 403);
  const got = await req("GET", "/api/handoff", { Origin: "chrome-extension://abc" });
  assert.deepEqual(JSON.parse(got.text).items, [{ url: link, referer: "https://example.com/page" }]);
  assert.deepEqual(JSON.parse((await req("GET", "/api/handoff", { Origin: "chrome-extension://abc" })).text).items, [], "given out once");

  // the browser starts it; the extension offers it to Lanes again: refused, so the browser keeps it
  const before = calls.ask + calls.add;
  const back = await req("POST", "/api/add", ext, JSON.stringify({ url: "https://cdn.example.com/redirected", originalUrl: link }));
  assert.equal(back.status, 409);
  assert.equal(calls.ask + calls.add, before);

  // nobody collected it: it opens in the default browser instead
  handoff.send("https://example.com/b.zip");
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(opened, ["https://example.com/b.zip"]);
});

test("WeTransfer browser takeover keeps inaccessible transfers in the browser", async () => {
  const cdn = http.createServer((request, res) => {
    if (request.url === "/denied") res.writeHead(403);
    else res.writeHead(200, { "Content-Type": request.url === "/login" ? "text/html" : "application/zip" });
    res.end("test");
  });
  await new Promise<void>(resolve => cdn.listen(0, "127.0.0.1", resolve));
  try {
    const addr = cdn.address();
    assert.ok(addr && typeof addr === "object");
    const before = calls.ask + calls.add;
    for (const route of ["denied", "login", "file"]) {
      const url = "http://127.0.0.1:" + addr.port + "/" + route;
      const r = await req("POST", "/api/add", { "Content-Type": "application/json", Origin: "chrome-extension://abc" },
        JSON.stringify({ url, originalUrl: url, referer: "https://wetransfer.com/" }));
      assert.equal(r.status, route === "file" ? 200 : 409);
    }
    assert.equal(calls.ask + calls.add, before + 1);
  } finally {
    cdn.close();
  }
});
