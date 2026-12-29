import { test } from "node:test";
import assert from "node:assert/strict";
import { cloudHost, resolveCloud } from "../src/main/cloud.js";

test("WeTransfer distinguishes signed file URLs from shares", () => {
  assert.equal(cloudHost("https://we.tl/t-AbC"), "WeTransfer");
  assert.equal(cloudHost("https://wetransfer.com/downloads/id/hash"), "WeTransfer");
  assert.equal(cloudHost("https://wetransfer.com.example.org/downloads/id/hash"), null);
  assert.equal(cloudHost("https://download.wetransfer.com/file?token=abc"), null);
});

test("WeTransfer short link resolves an anonymous recipient session", async t => {
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    if (String(url) === "https://we.tl/t-AbC")
      return Response.redirect("https://wetransfer.com/downloads/id/recipient/hash?x=1");
    if (init.method !== "POST")
      return new Response('<meta name="csrf-token" content="test">', { headers: { "Set-Cookie": "sid=temp; Secure" } });
    assert.equal(String(url), "https://wetransfer.com/api/v4/transfers/id/download");
    assert.equal(new Headers(init.headers).get("cookie"), "sid=temp");
    assert.equal(new Headers(init.headers).get("x-csrf-token"), "test");
    assert.deepEqual(JSON.parse(String(init.body)), { intent: "entire_transfer", recipient_id: "recipient", security_hash: "hash" });
    return Response.json({ direct_link: "https://cdn.example.com/test.zip" });
  });
  const f = await resolveCloud("https://we.tl/t-AbC", { headers: { Cookie: "private" } });
  assert.ok("url" in f);
  assert.equal(f.url, "https://cdn.example.com/test.zip");
  assert.equal(f.headers.Cookie, undefined);
});

test("WeTransfer reports expired shares", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 410 }));
  await assert.rejects(resolveCloud("https://wetransfer.com/downloads/id/hash"), /expired/);
});

test("WeTransfer keeps the transfer identity across a same-site landing redirect", async t => {
  t.mock.method(globalThis, "fetch", async (url: URL | string, init: RequestInit) => {
    if (String(url).includes("/downloads/"))
      return new Response(null, { status: 307, headers: { Location: "/landing/id/hash" } });
    if (init.method !== "POST") return new Response("landing");
    assert.equal(String(url), "https://wetransfer.com/api/v4/transfers/id/download");
    assert.equal(JSON.parse(String(init.body)).security_hash, "hash");
    return Response.json({ direct_link: "https://cdn.example.com/archive.zip" });
  });
  const file = await resolveCloud("https://wetransfer.com/downloads/id/hash");
  assert.ok("url" in file && file.url.endsWith("/archive.zip"));
});
