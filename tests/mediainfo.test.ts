import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFfmpegInfo } from "../src/main/mediainfo.js";

test("parseFfmpegInfo reads a video with two audio tracks and subtitles", () => {
  const out = `Input #0, matroska,webm, from 'movie.mkv':
  Metadata:
    title           : Example
  Duration: 01:42:07.52, start: 0.000000, bitrate: 6123 kb/s
  Stream #0:0(eng): Video: hevc (Main 10), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160 [SAR 1:1 DAR 16:9], 23.98 fps, 23.98 tbr, 1k tbn (default)
  Stream #0:1(eng): Audio: eac3, 48000 Hz, 5.1(side), fltp, 640 kb/s (default)
  Stream #0:2(fre): Audio: aac (LC), 48000 Hz, stereo, fltp
  Stream #0:3(eng): Subtitle: subrip
  Stream #0:4(fre): Subtitle: subrip
  Stream #0:5: Video: mjpeg (Baseline), yuvj420p(pc, bt470bg/unknown/unknown), 600x900, 90k tbr, 90k tbn (attached pic)
At least one output file must be specified`;
  const d = parseFfmpegInfo(out)!;
  assert.equal(d.duration, 6127.52);
  assert.equal(d.bitrate, 6123);
  assert.equal(d.width, 3840);
  assert.equal(d.height, 2160);
  assert.equal(d.fps, 23.98);
  assert.match(d.videoCodec!, /HEVC/);
  assert.equal(d.sampleRate, 48000);
  assert.equal(d.channels, "5.1");
  assert.equal(d.audioBitrate, 640);
  assert.equal(d.audioTracks, 2);
  assert.equal(d.subtitles, 2);
});

test("parseFfmpegInfo reads an mp4 from the web", () => {
  const out = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'https://example.com/talk.mp4':
  Duration: 00:12:30.04, start: 0.000000, bitrate: 1210 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 1280x720 [SAR 1:1 DAR 16:9], 1080 kb/s, 29.97 fps, 29.97 tbr, 30k tbn (default)
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 125 kb/s (default)`;
  const d = parseFfmpegInfo(out)!;
  assert.equal(d.duration, 750.04);
  assert.equal(d.videoCodec, "H.264");
  assert.equal(d.width, 1280);
  assert.equal(d.height, 720);
  assert.equal(d.fps, 29.97);
  assert.equal(d.audioCodec, "AAC");
  assert.equal(d.channels, "stereo");
  assert.equal(d.audioTracks, 1);
  assert.equal(d.subtitles, undefined);
});

test("parseFfmpegInfo reads audio files and skips cover art", () => {
  const out = `Input #0, mp3, from 'song.mp3':
  Duration: 00:03:21.65, start: 0.025057, bitrate: 320 kb/s
  Stream #0:0: Audio: mp3 (mp3float), 44100 Hz, stereo, fltp, 320 kb/s
  Stream #0:1: Video: png, rgba(pc), 500x500, 90k tbr, 90k tbn (attached pic)`;
  const d = parseFfmpegInfo(out)!;
  assert.equal(d.duration, 201.65);
  assert.equal(d.videoCodec, undefined);
  assert.equal(d.width, undefined);
  assert.equal(d.audioBitrate, 320);
});

test("parseFfmpegInfo returns null for files that aren't media", () => {
  assert.equal(parseFfmpegInfo("https://example.com/page: Invalid data found when processing input"), null);
});
