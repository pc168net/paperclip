import { randomBytes } from "node:crypto";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
const UPSTREAM_TIMEOUT_MS = 600_000;

export interface OpenCodeGatewayProxy {
  baseURL: string;
  apiKey: string;
  close(): Promise<void>;
}

export function normalizeChatCompletionsPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (typeof payload.max_tokens === "number" && payload.max_completion_tokens === undefined) {
    const next: Record<string, unknown> = { ...payload, max_completion_tokens: payload.max_tokens };
    delete next.max_tokens;
    return next;
  }
  return payload;
}

export function buildGatewayAuthHeaders(auth: string, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (auth === "api_key" && apiKey) {
    headers["api-key"] = apiKey;
  } else if (auth !== "none" && apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

export function shouldRetryWithReasoningEffortNone(
  status: number,
  errorBody: string,
  payload: Record<string, unknown>,
): boolean {
  return (
    status === 400 &&
    payload.reasoning_effort !== "none" &&
    /reasoning_effort/i.test(errorBody) &&
    /\bnone\b/i.test(errorBody)
  );
}

export async function startOpenCodeGatewayProxy(input: {
  baseUrl: string;
  apiKey: string;
  auth: string;
}): Promise<OpenCodeGatewayProxy> {
  const upstreamUrl = new URL(`${input.baseUrl.replace(/\/+$/, "")}/chat/completions`);
  const token = randomBytes(32).toString("base64url");
  const controllers = new Set<AbortController>();

  const server: Server = createHttpServer((request, response) => {
    const controller = new AbortController();
    controllers.add(controller);
    response.once("close", () => controller.abort());

    void (async () => {
      if (request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(401).end();
        return;
      }
      if (request.method !== "POST" || (request.url !== "/v1/chat/completions" && request.url !== "/chat/completions")) {
        response.writeHead(404).end();
        return;
      }

      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > MAX_REQUEST_BYTES) {
          response.writeHead(413).end();
          return;
        }
        chunks.push(Buffer.from(chunk));
      }

      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      } catch {
        response.writeHead(400).end();
        return;
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        response.writeHead(400).end();
        return;
      }

      // Newer OpenAI / Azure OpenAI models reject `max_tokens` on /chat/completions
      // and require `max_completion_tokens`.
      const normalizedPayload = normalizeChatCompletionsPayload(payload);
      const headers = buildGatewayAuthHeaders(input.auth, input.apiKey);

      const sendUpstream = (bodyPayload: Record<string, unknown>) =>
        fetch(upstreamUrl, {
          method: "POST",
          redirect: "error",
          headers,
          body: JSON.stringify(bodyPayload),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)]),
        });

      let upstream = await sendUpstream(normalizedPayload);
      if (upstream.status === 400) {
        const errorText = await upstream.text();
        if (shouldRetryWithReasoningEffortNone(upstream.status, errorText, normalizedPayload)) {
          upstream = await sendUpstream({ ...normalizedPayload, reasoning_effort: "none" });
        } else {
          const contentType = upstream.headers.get("content-type");
          response.writeHead(upstream.status, contentType ? { "content-type": contentType } : undefined);
          response.end(errorText);
          return;
        }
      }

      const contentType = upstream.headers.get("content-type");
      response.writeHead(upstream.status, contentType ? { "content-type": contentType } : undefined);
      if (!upstream.body) {
        response.end();
        return;
      }
      const stream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream);
      stream.on("error", () => {
        if (!response.destroyed) response.destroy();
      });
      stream.pipe(response);
    })()
      .catch(() => {
        if (!response.headersSent) response.writeHead(502);
        if (!response.writableEnded) response.end();
      })
      .finally(() => {
        controllers.delete(controller);
      });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  return {
    baseURL: `http://127.0.0.1:${address.port}/v1`,
    apiKey: token,
    close: async () => {
      for (const controller of controllers) controller.abort();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export function rewriteOpenCodeGatewayConfig(
  rawConfigContent: string,
  proxy: Pick<OpenCodeGatewayProxy, "baseURL" | "apiKey">,
): string | null {
  try {
    const parsed = JSON.parse(rawConfigContent) as {
      provider?: Record<string, { options?: Record<string, unknown> }>;
    };
    const paperclipProvider = parsed?.provider?.paperclip;
    if (!paperclipProvider || typeof paperclipProvider !== "object") return null;
    paperclipProvider.options = {
      ...(paperclipProvider.options ?? {}),
      baseURL: proxy.baseURL,
      apiKey: proxy.apiKey,
    };
    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}
