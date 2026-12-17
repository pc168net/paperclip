import { describe, expect, it } from "vitest";
import { createSessionTextDecoder, finalQueryAnswer } from "../src/wiki/session-text.js";

describe("session text decoder", () => {
  it("keeps acpx output deltas and drops tool calls, status, thinking and runtime banners", () => {
    const decoder = createSessionTextDecoder();
    const out = decoder.push([
      "[paperclip] No project workspace was available.",
      '{"type":"acpx.session","agent":"codex"}',
      '{"type":"acpx.text_delta","text":"先讀","channel":"output","tag":"agent_message_chunk"}',
      '{"type":"acpx.text_delta","text":"(hidden)","channel":"thought"}',
      '{"type":"acpx.tool_call","name":"sed -n 1,40p AGENTS.md","text":"sed -n 1,40p AGENTS.md"}',
      '{"type":"acpx.text_delta","text":" index。","channel":"output"}',
      '{"type":"acpx.result","summary":"completed"}',
      "",
    ].join("\n"));
    expect(out).toBe("先讀 index。");
  });

  it("waits for the rest of a JSON event or banner split across chunks", () => {
    const decoder = createSessionTextDecoder();
    expect(decoder.push('{"type":"acpx.text_delta","te')).toBe("");
    expect(decoder.push('xt":"答案","channel":"output"}\n[paper')).toBe("答案");
    expect(decoder.push("clip] banner\n")).toBe("");
  });

  it("passes plain text adapters through token by token", () => {
    const decoder = createSessionTextDecoder();
    expect(decoder.push("玉山")).toBe("玉山");
    expect(decoder.push("，約 3,952 公尺。\n")).toBe("，約 3,952 公尺。\n");
    expect(decoder.push("{not json}\n")).toBe("{not json}\n");
  });

  it("prefers the run's final reply and falls back to the streamed text", () => {
    expect(finalQueryAnswer("  最終回答  ", "串流草稿")).toBe("最終回答");
    expect(finalQueryAnswer(null, " 串流草稿 ")).toBe("串流草稿");
    expect(finalQueryAnswer("", "")).toBe("");
  });
});
