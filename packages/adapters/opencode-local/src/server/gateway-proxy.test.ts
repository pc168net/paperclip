import { describe, expect, it } from "vitest";
import {
  buildGatewayAuthHeaders,
  normalizeChatCompletionsPayload,
  rewriteOpenCodeGatewayConfig,
  shouldRetryWithReasoningEffortNone,
} from "./gateway-proxy.js";

describe("opencode-local gateway proxy helpers", () => {
  it("rewrites max_tokens to max_completion_tokens without clobbering existing max_completion_tokens", () => {
    expect(
      normalizeChatCompletionsPayload({
        model: "gpt-5.6-sol",
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 64,
      }),
    ).toEqual({
      model: "gpt-5.6-sol",
      messages: [{ role: "user", content: "hi" }],
      max_completion_tokens: 64,
    });

    expect(
      normalizeChatCompletionsPayload({
        model: "gpt-5.6-sol",
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 64,
        max_completion_tokens: 128,
      }),
    ).toEqual({
      model: "gpt-5.6-sol",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 64,
      max_completion_tokens: 128,
    });
  });

  it("builds api-key, bearer, and no-auth upstream headers", () => {
    expect(buildGatewayAuthHeaders("api_key", "azure-secret")).toEqual({
      "content-type": "application/json",
      "api-key": "azure-secret",
    });
    expect(buildGatewayAuthHeaders("bearer", "litellm-secret")).toEqual({
      "content-type": "application/json",
      authorization: "Bearer litellm-secret",
    });
    expect(buildGatewayAuthHeaders("none", "ignored")).toEqual({
      "content-type": "application/json",
    });
  });

  it("rewrites OPENCODE_CONFIG_CONTENT paperclip provider options to point at the local proxy", () => {
    const raw = JSON.stringify({
      provider: {
        paperclip: {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "https://twsoft-claw.openai.azure.com/openai/v1", apiKey: "real-secret" },
          models: { "gpt-5.6-sol": { name: "gpt-5.6-sol" } },
        },
      },
      enabled_providers: ["paperclip"],
    });
    const rewritten = rewriteOpenCodeGatewayConfig(raw, {
      baseURL: "http://127.0.0.1:43210/v1",
      apiKey: "ephemeral-token",
    });
    expect(rewritten).toBeTruthy();
    expect(JSON.parse(rewritten!)).toMatchObject({
      provider: {
        paperclip: {
          options: { baseURL: "http://127.0.0.1:43210/v1", apiKey: "ephemeral-token" },
        },
      },
    });
  });

  it("retries with reasoning_effort=none only when Azure/OpenAI rejects tools with reasoning_effort", () => {
    const azureError = JSON.stringify({
      error: {
        message: "Function tools with reasoning_effort are not supported for gpt-5.6-luna in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.",
      },
    });
    expect(shouldRetryWithReasoningEffortNone(400, azureError, { model: "gpt-5.6-luna", tools: [{}] })).toBe(true);
    expect(shouldRetryWithReasoningEffortNone(400, azureError, { model: "gpt-5.6-luna", reasoning_effort: "none" })).toBe(false);
    expect(shouldRetryWithReasoningEffortNone(400, "other error", { model: "gpt-5.6-luna" })).toBe(false);
    expect(shouldRetryWithReasoningEffortNone(500, azureError, { model: "gpt-5.6-luna" })).toBe(false);
  });
});
