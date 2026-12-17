import type { LogEntry, LogsOptions } from "@keel-kit/drive";
import { LEVELS, type Level } from "@keel-kit/log";

const levels: Record<string, Level> = {
  V: "debug",
  D: "debug",
  I: "info",
  W: "warn",
  E: "error",
  F: "error",
  A: "error",
};

// A bounded snapshot keeps noisy devices from filling the session or the command socket.
// This is an estimated budget, not a guarantee of lossless capture between calls.
export const LOG_LIMIT = 500;
export class LogWindow {
  mark = 0;
  private previous: string[] = [];
  private entries: LogEntry[] = [];
  read(text: string, options: LogsOptions): LogEntry[] {
    const lines = text.split(/\r?\n/).filter((line) => /^\s*\d+\.\d+\s/.test(line));
    // Match the suffix of the last dump to this prefix, including repeated messages at one timestamp.
    let overlap = Math.min(this.previous.length, lines.length);
    while (overlap > 0 && !this.previous.slice(-overlap).every((line, i) => line === lines[i]))
      overlap--;
    for (const line of lines.slice(overlap)) {
      const match = /^\s*(\d+\.\d+)\s+\d+\s+\d+\s+([VDIWEFA])\s+(.*)/.exec(line);
      if (!match) continue;
      this.entries.push({
        mark: ++this.mark,
        at: Math.round(Number(match[1]) * 1000),
        level: levels[match[2] ?? ""] ?? "info",
        source: "logcat",
        text: match[3] ?? "",
      });
    }
    this.previous = lines;
    this.entries = this.entries.slice(-LOG_LIMIT);
    const threshold = LEVELS.indexOf(options.level ?? "debug");
    return this.entries.filter(
      (e) => e.mark > (options.sinceMark ?? 0) && LEVELS.indexOf(e.level) >= threshold,
    );
  }
}
