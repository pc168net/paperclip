import { z } from "zod";

const LOOPBACK_HOSTNAMES = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Internal gateways that only speak plain HTTP (for example an intranet
 * LiteLLM proxy) can be allowed by hostname or `host:port`. The server reads
 * PAPERCLIP_AI_GATEWAY_INSECURE_HTTP_HOSTS (comma-separated) at startup; the
 * UI receives the same list from the AI connections API and applies it with
 * setAiGatewayInsecureHttpHosts so client-side validation matches the server.
 */
export function parseAiGatewayInsecureHttpHosts(
  raw: string | readonly string[] | null | undefined,
): ReadonlySet<string> {
  const entries = typeof raw === "string" ? raw.split(",") : raw ?? [];
  return new Set(entries.map((entry) => entry.trim().toLowerCase()).filter(Boolean));
}

let insecureHttpGatewayHosts = parseAiGatewayInsecureHttpHosts(
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env
    ?.PAPERCLIP_AI_GATEWAY_INSECURE_HTTP_HOSTS,
);

export function setAiGatewayInsecureHttpHosts(hosts: string | readonly string[] | null | undefined): void {
  insecureHttpGatewayHosts = parseAiGatewayInsecureHttpHosts(hosts);
}

export function getAiGatewayInsecureHttpHosts(): string[] {
  return [...insecureHttpGatewayHosts];
}

export function isLoopbackAiEndpoint(url: URL): boolean {
  return LOOPBACK_HOSTNAMES.includes(url.hostname);
}

/** True when a gateway URL may use plain HTTP: loopback, or an allowlisted internal host. */
export function isAiGatewayHttpAllowed(url: URL): boolean {
  if (url.protocol !== "http:") return false;
  if (isLoopbackAiEndpoint(url)) return true;
  return (
    insecureHttpGatewayHosts.has(url.hostname.toLowerCase())
    || insecureHttpGatewayHosts.has(url.host.toLowerCase())
  );
}

/** Value-free routing stored on the connection, never supplied by an agent binding. */
export const aiProviderRoutingSchema = z
  .object({
    kind: z.enum(["openrouter", "bedrock", "gateway", "local"]),
    protocol: z.enum(["responses", "messages", "chat", "bedrock"]),
    baseUrl: z.string().trim().max(2048).optional(),
    auth: z
      .enum(["bearer", "api_key", "none"])
      .default("bearer"),
    region: z
      .string()
      .regex(/^[a-z]{2}(?:-[a-z]+)+-\d$/)
      .optional(),
    models: z
      .array(
        z
          .object({
            id: z.string().trim().min(1).max(256),
            label: z.string().trim().max(160).optional(),
          })
          .strict(),
      )
      .max(200)
      .default([]),
  })
  .strict()
  .superRefine((route, ctx) => {
    const invalid = (message: string) =>
      ctx.addIssue({ code: "custom", message });
    if (route.kind === "bedrock") {
      if (
        route.protocol !== "bedrock" ||
        !route.region ||
        route.auth !== "bearer" ||
        route.baseUrl
      )
        invalid(
          "Bedrock requires a region and a Bedrock API key.",
        );
    } else if (
      route.protocol === "bedrock" ||
      route.region
    )
      invalid("AWS settings require Bedrock.");
    if (
      route.kind === "openrouter" &&
      (route.baseUrl || route.auth !== "bearer")
    )
      invalid("OpenRouter uses its official endpoint and an API key.");
    if (route.auth === "api_key" && route.protocol !== "messages" && route.kind !== "gateway")
      invalid("API-key header authentication requires Anthropic Messages.");
    if (route.kind === "gateway" || route.kind === "local") {
      try {
        const url = new URL(route.baseUrl ?? "");
        const loopback = isLoopbackAiEndpoint(url);
        if (
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          (url.protocol !== "https:" && !isAiGatewayHttpAllowed(url))
        )
          throw new Error();
        if (route.kind === "local" && !loopback)
          invalid("A local endpoint must use localhost or a loopback address.");
      } catch {
        invalid(
          "Enter an HTTPS base URL without credentials, query parameters, or a fragment. Local endpoints and hosts listed in PAPERCLIP_AI_GATEWAY_INSECURE_HTTP_HOSTS may use HTTP.",
        );
      }
    }
  });
export type AiProviderRouting = z.infer<typeof aiProviderRoutingSchema>;
export function aiRoutingHarness(
  adapter: string,
  provider?: unknown,
  acpxAgent?: unknown,
): string {
  if (adapter !== "paperclip_runner") return adapter;
  const runner =
    provider === "acpx" && (acpxAgent === "claude" || acpxAgent === "grok")
      ? acpxAgent
      : provider;
  return (
    (
      {
        claude: "claude_local",
        codex: "codex_local",
        custom: "custom_local",
        opencode: "opencode_local",
        grok: "grok_local",
      } as Record<string, string>
    )[String(runner)] ?? "unsupported"
  );
}
export function isAiRoutingCompatible(
  route: AiProviderRouting,
  harness: string,
): boolean {
  if (route.kind === "bedrock") return harness === "claude_local";
  if (route.kind === "openrouter")
    return [
      "claude_local",
      "codex_local",
      "opencode_local",
      "hermes_local",
    ].includes(harness);
  if (route.protocol === "responses") return ["codex_local", "custom_local"].includes(harness);
  if (route.protocol === "messages") return harness === "claude_local";
  return ["opencode_local", "hermes_local", "custom_local"].includes(harness);
}
export function aiRoutingBaseUrl(
  route: AiProviderRouting,
  harness: string,
): string {
  return route.kind === "openrouter"
    ? `https://openrouter.ai/api${harness === "claude_local" ? "" : "/v1"}`
    : (route.baseUrl ?? "").replace(/\/+$/, "");
}

/** OpenCode names models with a provider prefix; other harnesses use the raw ID. */
export function aiRoutingModel(
  route: AiProviderRouting,
  harness: string,
  model: string,
): string {
  if (!model || harness !== "opencode_local") return model;
  const prefix = route.kind === "openrouter" ? "openrouter" : "paperclip";
  return model.startsWith(`${prefix}/`) ? model : `${prefix}/${model}`;
}

/** Catalog identity is derived from routing, including accounts saved before these rows existed. */
export function aiConnectionCatalogSlug(provider: string, routing?: Pick<AiProviderRouting, "kind" | "protocol">): string {
  if (routing?.kind === "gateway") {
    return routing.protocol === "messages" ? "messages-api"
      : routing.protocol === "chat" ? "chat-completions-api" : "responses-api";
  }
  return routing?.kind ?? provider;
}

/** Direct catalog setup presets; legacy gateway links still open their existing setup. */
export function aiProviderSetupPreset(source: string | null): {
  provider: "openrouter" | "bedrock" | "gateway" | "local" | "google";
  protocol?: AiProviderRouting["protocol"];
  label?: string;
} | undefined {
  switch (source) {
    case "responses-api": return { provider: "gateway", protocol: "responses", label: "Responses API" };
    case "messages-api": return { provider: "gateway", protocol: "messages", label: "Messages API" };
    case "chat-completions-api": return { provider: "gateway", protocol: "chat", label: "Chat Completions API" };
    case "google-ai": return { provider: "google" };
    case "google": case "openrouter": case "bedrock": case "gateway": case "local": return { provider: source };
    default: return undefined;
  }
}
