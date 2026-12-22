/**
 * Turns raw agent-session chunks into the text a person should see while a
 * query answer streams.
 *
 * Session chunks are the agent run's log stream, not the reply itself. For
 * acpx-based adapters (codex_local, claude_local, ...) stdout is JSON lines:
 * the reply arrives as `acpx.text_delta` events on the `output` channel, mixed
 * with tool calls, status updates and `[paperclip]` runtime banners. Plain
 * text adapters stream the reply directly. The final, canonical reply comes
 * with the run's `done` event, so streamed text is only a live preview.
 */

const RUNTIME_BANNER = /^\[paperclip\]/;

export type SessionTextDecoder = {
  /** Feed one chunk; returns the display text it adds (possibly ""). */
  push(chunk: string): string;
};

function textFromJsonLine(line: string): string | null {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }
  if (!event || typeof event !== "object") return null;
  const record = event as Record<string, unknown>;
  if (typeof record.type !== "string") return null;
  if (record.type === "acpx.text_delta" && typeof record.text === "string") {
    // Thinking/reasoning deltas use another channel; only the reply is shown.
    const channel = typeof record.channel === "string" ? record.channel : "output";
    return channel === "output" ? record.text : "";
  }
  return "";
}

export function createSessionTextDecoder(): SessionTextDecoder {
  let pending = "";

  function decodeLine(line: string): string {
    const trimmed = line.trim();
    if (!trimmed) return line.endsWith("\n") ? "\n" : "";
    if (RUNTIME_BANNER.test(trimmed)) return "";
    if (trimmed.startsWith("{")) {
      const text = textFromJsonLine(trimmed);
      if (text !== null) return text;
    }
    return line;
  }

  return {
    push(chunk: string): string {
      const input = pending + chunk;
      pending = "";
      let out = "";
      let start = 0;
      for (let index = input.indexOf("\n"); index !== -1; index = input.indexOf("\n", start)) {
        out += decodeLine(input.slice(start, index + 1));
        start = index + 1;
      }
      const rest = input.slice(start);
      if (rest) {
        // A JSON event may be split across chunks: wait for its newline. Plain
        // text streams token by token without newlines, so pass it through.
        if (rest.trimStart().startsWith("{") || RUNTIME_BANNER.test(rest.trimStart()) || "[paperclip]".startsWith(rest.trimStart())) {
          pending = rest;
        } else {
          out += rest;
        }
      }
      return out;
    },
  };
}

/** The answer to keep once the session ends: the run's final reply when it has one. */
export function finalQueryAnswer(doneMessage: string | null | undefined, streamed: string): string {
  const final = typeof doneMessage === "string" ? doneMessage.trim() : "";
  return final || streamed.trim();
}
