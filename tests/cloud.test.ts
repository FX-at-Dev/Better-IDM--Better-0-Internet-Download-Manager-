import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { b64url, cloudHost, ctrAt, driveTarget, megaAttrs, megaFileKey, parseMegaLink } from "../src/main/cloud.js";

const enc = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

test("cloudHost recognises share links and leaves direct links alone", () => {
  assert.equal(cloudHost("https://mega.nz/file/abc#key"), "Mega");
  assert.equal(cloudHost("https://drive.google.com/file/d/xyz/view"), "Google Drive");
  assert.equal(cloudHost("https://docs.google.com/document/d/xyz/edit"), "Google Drive");
  assert.equal(cloudHost("https://www.dropbox.com/s/abc/file.zip?dl=0"), "Dropbox");
  assert.equal(cloudHost("https://1drv.ms/u/s!abc"), "OneDrive");
  assert.equal(cloudHost("https://www.mediafire.com/file/abc/file.zip/file"), "MediaFire");
  assert.equal(cloudHost("https://pixeldrain.com/u/abc"), "Pixeldrain");
  assert.equal(cloudHost("https://www.terabox.com/s/1abc"), "Terabox");
  assert.equal(cloudHost("https://1024terabox.com/s/1abc"), "Terabox");
  assert.equal(cloudHost("https://download1234.mediafire.com/x/file.zip"), null);
  assert.equal(cloudHost("https://dl.dropboxusercontent.com/s/abc/file.zip"), null);
  assert.equal(cloudHost("https://example.com/file.zip"), null);
  assert.equal(cloudHost("not a link"), null);
});

test("parseMegaLink reads new and old link forms", () => {
  assert.deepEqual(parseMegaLink("https://mega.nz/file/AbC-123#KeY_9"), { kind: "file", handle: "AbC-123", key: "KeY_9" });
  assert.deepEqual(parseMegaLink("https://mega.nz/#!AbC!KeY"), { kind: "file", handle: "AbC", key: "KeY" });
  assert.deepEqual(parseMegaLink("https://mega.nz/folder/Fold#FKey"), { kind: "folder", handle: "Fold", key: "FKey", file: undefined, sub: undefined });
  assert.deepEqual(parseMegaLink("https://mega.nz/folder/Fold#FKey/file/Fh"), { kind: "folder", handle: "Fold", key: "FKey", file: "Fh", sub: undefined });
  assert.deepEqual(parseMegaLink("https://mega.nz/folder/Fold#FKey/folder/Sub"), { kind: "folder", handle: "Fold", key: "FKey", file: undefined, sub: "Sub" });
  assert.deepEqual(parseMegaLink("https://mega.nz/#F!Fold!FKey"), { kind: "folder", handle: "Fold", key: "FKey", file: undefined });
  assert.equal(parseMegaLink("https://mega.nz/file/AbC"), null);
});

test("megaFileKey splits a 256-bit key and rejects short keys", () => {
  const k = crypto.randomBytes(32);
  const { key, iv } = megaFileKey(k);
  for (let i = 0; i < 16; i++) assert.equal(key[i], k[i] ^ k[i + 16]);
  assert.deepEqual(iv.subarray(0, 8), k.subarray(16, 24));
  assert.deepEqual(iv.subarray(8), Buffer.alloc(8));
  assert.throws(() => megaFileKey(crypto.randomBytes(16)), /incomplete/);
  assert.deepEqual(b64url(enc(k)), k);
});

test("megaAttrs decrypts the file name", () => {
  const key = crypto.randomBytes(16);
  let plain = Buffer.from('MEGA{"n":"Holiday video.mp4","c":"x"}');
  plain = Buffer.concat([plain, Buffer.alloc((16 - (plain.length % 16)) % 16)]);
  const c = crypto.createCipheriv("aes-128-cbc", key, Buffer.alloc(16));
  c.setAutoPadding(false);
  const at = enc(Buffer.concat([c.update(plain), c.final()]));
  assert.equal(megaAttrs(at, key).n, "Holiday video.mp4");
  assert.deepEqual(megaAttrs(at, crypto.randomBytes(16)), {});
});

test("ctrAt lets a download be decrypted from any block", () => {
  const key = crypto.randomBytes(16);
  const iv = Buffer.concat([crypto.randomBytes(8), Buffer.alloc(8)]);
  const data = crypto.randomBytes(16 * 50 + 7);
  const c = crypto.createCipheriv("aes-128-ctr", key, iv);
  const sealed = Buffer.concat([c.update(data), c.final()]);
  const block = 23;
  const d = crypto.createDecipheriv("aes-128-ctr", key, ctrAt(iv, block));
  const part = Buffer.concat([d.update(sealed.subarray(block * 16)), d.final()]);
  assert.deepEqual(part, data.subarray(block * 16));
  // the counter carries into the high half and wraps at 2^128
  assert.equal(ctrAt(Buffer.from("00000000000000ffffffffffffffffff", "hex"), 1).toString("hex"), "00000000000001000000000000000000");
  assert.equal(ctrAt(Buffer.alloc(16, 0xff), 1).toString("hex"), "0".repeat(32));
});

test("driveTarget finds the file id and kind", () => {
  assert.deepEqual(driveTarget("https://drive.google.com/file/d/1AbC_x-9/view?usp=sharing"), { id: "1AbC_x-9", kind: "file" });
  assert.deepEqual(driveTarget("https://drive.google.com/open?id=1Xyz"), { id: "1Xyz", kind: "file" });
  assert.deepEqual(driveTarget("https://drive.google.com/uc?export=download&id=1Xyz"), { id: "1Xyz", kind: "file" });
  assert.deepEqual(driveTarget("https://docs.google.com/spreadsheets/d/1Sheet/edit#gid=0"), { id: "1Sheet", kind: "spreadsheets" });
  assert.deepEqual(driveTarget("https://drive.google.com/drive/folders/1Fold"), { id: "1Fold", kind: "folder" });
  assert.equal(driveTarget("https://drive.google.com/"), null);
});
