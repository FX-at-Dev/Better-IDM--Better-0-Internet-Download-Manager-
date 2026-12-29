import { test } from "node:test";
import assert from "node:assert/strict";
import { explainMediaError, friendlyError, isCookieReadError, isSignInError } from "../src/main/errors.js";

test("a page that fails to load is not mistaken for a sign-in problem", () => {
  const msg = "ERROR: [generic] AP1Gcz=w1024-h768: Unable to download webpage: HTTP Error 400: Bad Request (caused by <HTTPError 400: Bad Request>)";
  assert.equal(isSignInError(msg), false);
  const r = explainMediaError(msg);
  assert.equal(r.kind, "other");
  assert.match(r.message, /expired/);
  // the plain request's error is the better one when yt-dlp's generic reader also failed
  assert.equal(explainMediaError(msg, { httpError: "The site refused the request (403)." }).message, "The site refused the request (403).");
  for (const m of ["Unable to download image", "Error parsing message", "usage: yt-dlp", "page not available"]) assert.equal(isSignInError(m), false, m);
});

test("real sign-in errors still ask for cookies", () => {
  const story = "ERROR: [instagram:story] You need to log in to access this content. Use --cookies-from-browser or --cookies for the authentication.";
  const empty = "ERROR: [Instagram] DOESNOTEXIST1: Instagram sent an empty media response. Check if this post is accessible in your browser without being logged-in.";
  const bot = "ERROR: [youtube] abc: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.";
  const age = "ERROR: [youtube] abc: Sign in to confirm your age. This video may be inappropriate for some users.";
  for (const m of [story, empty, bot, age]) assert.equal(explainMediaError(m).kind, "sign-in", m);
  assert.match(explainMediaError(story, { site: "Instagram" }).message, /^This Instagram link needs you to be signed in.*Use cookies from browser/);
  // already on: tell them to sign in in that browser instead
  assert.match(explainMediaError(bot, { cookiesFrom: "chrome" }).message, /Sign in to the site in Chrome/);
});

test("unreadable browser cookies get their own message", () => {
  const msgs = [
    "ERROR: Could not copy Chrome cookie database. See  https://github.com/yt-dlp/yt-dlp/issues/7271  for more info",
    "ERROR: Failed to decrypt with DPAPI. See  https://github.com/yt-dlp/yt-dlp/issues/10927  for more info",
  ];
  for (const m of msgs) {
    assert.equal(isCookieReadError(m), true, m);
    assert.match(explainMediaError(m, { cookiesFrom: "chrome" }).message, /couldn't read Chrome's cookies/);
  }
});

test("pages without a video and other errors", () => {
  assert.equal(explainMediaError("ERROR: Unsupported URL: https://example.com/").kind, "not-media");
  assert.equal(explainMediaError("ERROR: [Instagram] x: There is no video in this post").kind, "not-media");
  assert.equal(friendlyError("ERROR: [vimeo] 123: This video is DRM protected"), "This video is DRM protected");
  assert.match(friendlyError("HTTP Error 404: Not Found"), /404/);
});

test("verification and Vimeo network refusals are distinct from private videos", () => {
  const bot = explainMediaError("[youtube] id: Sign in to confirm you’re not a bot.");
  assert.match(bot.message, /verification/);
  const denied = explainMediaError("[vimeo] id: Got HTTP Error 403 when using impersonate target");
  assert.match(denied.message, /Vimeo refused/);
  assert.doesNotMatch(denied.message, /private/);
});
