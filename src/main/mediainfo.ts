import { spawn } from "node:child_process";
import { killTree } from "./tools.js";
import type { MediaDetails } from "../shared/types.js";

const VIDEO_CODECS: Record<string, string> = {
  h264: "H.264",
  hevc: "HEVC (H.265)",
  h265: "HEVC (H.265)",
  av1: "AV1",
  vp9: "VP9",
  vp8: "VP8",
  mpeg4: "MPEG-4",
  mpeg2video: "MPEG-2",
  mpeg1video: "MPEG-1",
  prores: "ProRes",
  theora: "Theora",
  wmv3: "WMV",
  vc1: "VC-1",
  mjpeg: "Motion JPEG",
};

const AUDIO_CODECS: Record<string, string> = {
  aac: "AAC",
  mp3: "MP3",
  mp3float: "MP3",
  opus: "Opus",
  vorbis: "Vorbis",
  flac: "FLAC",
  alac: "ALAC",
  ac3: "Dolby Digital",
  eac3: "Dolby Digital Plus",
  truehd: "Dolby TrueHD",
  dts: "DTS",
  wmav2: "WMA",
  wmapro: "WMA Pro",
  amr_nb: "AMR",
};

function codecName(raw: string, table: Record<string, string>): string {
  const c = raw.toLowerCase();
  if (table[c]) return table[c];
  if (c.startsWith("pcm_")) return "PCM";
  return raw.toUpperCase();
}

/**
 * Read the header ffmpeg prints for `ffmpeg -i <input>` (it lists the container and every stream).
 * Returns null when there's no audio or video in it.
 */
export function parseFfmpegInfo(text: string): MediaDetails | null {
  const d: MediaDetails = {};
  const dur = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(text);
  if (dur) d.duration = Math.round((Number(dur[1]) * 3600 + Number(dur[2]) * 60 + Number(dur[3])) * 100) / 100;
  const br = /Duration:[^\n]*bitrate:\s*(\d+)\s*kb\/s/.exec(text);
  if (br) d.bitrate = Number(br[1]);

  let audioTracks = 0;
  let subtitles = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = /Stream #\d+:\d+[^:]*:\s*(Video|Audio|Subtitle):\s*(.*)$/.exec(line);
    if (!m) continue;
    const [, type, rest] = m;
    if (type === "Subtitle") {
      subtitles++;
      continue;
    }
    if (type === "Audio") {
      audioTracks++;
      if (audioTracks > 1) continue;
      const codec = /^([\w-]+)/.exec(rest)?.[1];
      if (codec) d.audioCodec = codecName(codec, AUDIO_CODECS);
      const hz = /(\d+)\s*Hz/.exec(rest);
      if (hz) d.sampleRate = Number(hz[1]);
      const ch = /Hz,\s*([^,]+)/.exec(rest);
      if (ch) d.channels = ch[1].trim().replace(/\(side\)|\(back\)/, "").trim();
      const kb = /(\d+)\s*kb\/s/.exec(rest);
      if (kb) d.audioBitrate = Number(kb[1]);
      continue;
    }
    // Video: skip cover art (an attached picture), keep the first real video stream
    if (d.videoCodec || /attached pic/.test(rest)) continue;
    const codec = /^([\w-]+)/.exec(rest)?.[1];
    if (codec) d.videoCodec = codecName(codec, VIDEO_CODECS);
    const size = /\b(\d{2,5})x(\d{2,5})\b/.exec(rest);
    if (size) {
      d.width = Number(size[1]);
      d.height = Number(size[2]);
    }
    const fps = /([\d.]+)\s*fps/.exec(rest);
    if (fps) d.fps = Math.round(Number(fps[1]) * 100) / 100;
  }
  if (audioTracks) d.audioTracks = audioTracks;
  if (subtitles) d.subtitles = subtitles;
  if (!d.videoCodec && !d.audioCodec) return null;
  return d;
}

/** Ask ffmpeg what's inside a local file or a web link: it only reads the start (and the index) of the file. */
export function readMediaDetails(
  ffmpeg: string,
  input: string,
  opts: { headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<MediaDetails | null> {
  const args = ["-hide_banner", "-nostdin", "-probesize", "5000000", "-analyzeduration", "5000000"];
  const h = { ...opts.headers };
  if (/^https?:/i.test(input)) {
    const ua = h["User-Agent"];
    delete h["User-Agent"];
    if (ua) args.push("-user_agent", ua);
    const extra = Object.entries(h)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}: ${v}\r\n`)
      .join("");
    if (extra) args.push("-headers", extra);
    args.push("-rw_timeout", "15000000");
  }
  args.push("-i", input);
  return new Promise((resolve) => {
    let err = "";
    let done = false;
    const p = spawn(ffmpeg, args, { windowsHide: true });
    const finish = (r: MediaDetails | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", stop);
      resolve(r);
    };
    const stop = () => {
      killTree(p.pid);
      finish(null);
    };
    const timer = setTimeout(stop, opts.timeoutMs ?? 25_000);
    opts.signal?.addEventListener("abort", stop, { once: true });
    p.stderr.on("data", (c) => {
      err += c;
      if (err.length > 200_000) err = err.slice(-200_000);
    });
    p.on("error", () => finish(null));
    // ffmpeg exits with an error ("At least one output file must be specified") after printing the header
    p.on("close", () => finish(parseFfmpegInfo(err)));
  });
}
