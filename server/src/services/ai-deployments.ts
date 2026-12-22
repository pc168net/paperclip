import { and, eq } from "drizzle-orm";
import { aiDeployments, connectionGrants, toolConnections, type Db } from "@paperclipai/db";
import { aiConnectionMetadataSchema, type AiDeploymentProtocol, type AiProviderRouting } from "@paperclipai/shared";
import { aiConnectionConfigurationFailure } from "./ai-connection-configuration-failure.js";

function headers(credential: string, auth: AiProviderRouting["auth"]): HeadersInit {
  if (auth === "none") return { "content-type": "application/json" };
  return {
    "content-type": "application/json",
    ...(auth === "api_key" ? { "api-key": credential } : { Authorization: `Bearer ${credential}` }),
  };
}

function headersWithAuth(
  credential: string,
  auth: AiProviderRouting["auth"],
  protocol: AiDeploymentProtocol,
): HeadersInit {
  if (protocol === "messages") {
    return {
      "content-type": "application/json",
      "anthropic-version": "2023-06-01",
      ...(auth === "api_key"
        ? { "x-api-key": credential }
        : auth === "bearer"
          ? { Authorization: `Bearer ${credential}` }
          : {}),
    };
  }
  return {
    "content-type": "application/json",
    ...(auth === "api_key" ? { "api-key": credential } : auth === "bearer" ? { Authorization: `Bearer ${credential}` } : {}),
  };
}

function isAzureOpenAiGateway(routing: AiProviderRouting): boolean {
  try {
    return routing.kind === "gateway" && new URL(routing.baseUrl ?? "").hostname.endsWith(".openai.azure.com");
  } catch {
    return false;
  }
}

function messageForStatus(status: number) {
  if (status === 401 || status === 403) return "The stored credential was rejected.";
  if (status === 404) return "The deployment or API path was not found.";
  if (status === 429) return "The provider rate-limited the verification probe.";
  return "The provider rejected the verification probe.";
}

function configFailure(details: Record<string, unknown>) {
  return aiConnectionConfigurationFailure("ai_connection_deployment_missing", "The selected deployment is not verified", details);
}

/**
 * Verify the selected deployment, rather than treating a /models catalog as
 * proof. The deliberately tiny non-streaming request exercises the exact
 * model/deployment and protocol that an agent will use.
 */
export async function verifyAiDeployment(
  routing: AiProviderRouting,
  credential: string,
  deployment: { modelId: string; protocol: AiDeploymentProtocol },
  request: typeof fetch = fetch,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const baseUrl = (routing.baseUrl ?? "").replace(/\/+$/, "");
  if (!baseUrl || routing.kind === "bedrock") return { ok: false, error: "This connection does not expose a deployable HTTP endpoint." };
  const url = deployment.protocol === "messages"
    ? (baseUrl.endsWith("/v1") ? `${baseUrl}/messages` : `${baseUrl}/v1/messages`)
    : `${baseUrl}/${deployment.protocol === "responses" ? "responses" : "chat/completions"}`;
  const body = deployment.protocol === "responses"
    ? { model: deployment.modelId, input: "ping", max_output_tokens: 16 }
    : { model: deployment.modelId, messages: [{ role: "user", content: "ping" }], max_tokens: 1 };
  const azureFallback = deployment.protocol !== "messages" && isAzureOpenAiGateway(routing) && routing.auth === "api_key";

  const probe = async (auth: AiProviderRouting["auth"], requestBody: Record<string, unknown>): Promise<Response> => request(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: headersWithAuth(credential, auth, deployment.protocol),
    body: JSON.stringify(requestBody),
  });

  const probeWithFallback = async (auth: AiProviderRouting["auth"]): Promise<Response> => {
    const first = await probe(auth, body);
    if (first.ok || deployment.protocol !== "chat" || first.status !== 400) return first;
    await first.body?.cancel();
    return probe(auth, {
      model: deployment.modelId,
      messages: [{ role: "user", content: "ping" }],
      max_completion_tokens: 16,
    });
  };

  try {
    const response = await probeWithFallback(azureFallback ? "api_key" : routing.auth);
    await response.body?.cancel();
    if (response.ok) return { ok: true };
    if (!azureFallback || (response.status !== 401 && response.status !== 403)) {
      return { ok: false, error: messageForStatus(response.status) };
    }

    const retry = await probeWithFallback("bearer");
    await retry.body?.cancel();
    return retry.ok ? { ok: true } : { ok: false, error: messageForStatus(retry.status) };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || /timed?\s*out|timeout/i.test(error.message));
    return { ok: false, error: timedOut ? "The verification probe timed out." : "The endpoint could not be reached." };
  }
}

export async function markAiDeploymentsStale(db: Db, companyId: string, connectionId: string, previousEpoch?: number): Promise<void> {
  const conditions = [
    eq(aiDeployments.companyId, companyId),
    eq(aiDeployments.connectionId, connectionId),
    eq(aiDeployments.status, "verified"),
  ];
  if (previousEpoch !== undefined) conditions.push(eq(aiDeployments.verifiedCredentialEpoch, previousEpoch));
  await db.update(aiDeployments).set({ status: "stale", lastError: null, verifiedAt: null, updatedAt: new Date() }).where(and(...conditions));
}

export async function resolveVerifiedAiDeployment(
  db: Db,
  input: { companyId: string; deploymentId: string; connectionId: string; grantId?: string },
  options: { requireVerified?: boolean } = {},
): Promise<{
  deployment: typeof aiDeployments.$inferSelect;
  connection: typeof toolConnections.$inferSelect;
  grant: typeof connectionGrants.$inferSelect;
  routing: AiProviderRouting;
}> {
  if (!input.grantId) {
    throw configFailure({ companyId: input.companyId, connectionId: input.connectionId, deploymentId: input.deploymentId, grantId: null, grantRequired: true });
  }
  const [row] = await db
    .select({ deployment: aiDeployments, connection: toolConnections, grant: connectionGrants })
    .from(aiDeployments)
    .innerJoin(toolConnections, and(eq(toolConnections.companyId, aiDeployments.companyId), eq(toolConnections.id, aiDeployments.connectionId)))
    .innerJoin(connectionGrants, and(eq(connectionGrants.companyId, toolConnections.companyId), eq(connectionGrants.connectionId, toolConnections.id), eq(connectionGrants.id, input.grantId)))
    .where(and(
      eq(aiDeployments.companyId, input.companyId),
      eq(aiDeployments.id, input.deploymentId),
      eq(aiDeployments.connectionId, input.connectionId),
      eq(toolConnections.connectionPurpose, "ai"),
      eq(toolConnections.status, "active"),
      eq(toolConnections.enabled, true),
      eq(toolConnections.healthStatus, "ok"),
      eq(connectionGrants.status, "active"),
    ))
    .limit(1);

  if (!row) throw configFailure({ companyId: input.companyId, connectionId: input.connectionId, deploymentId: input.deploymentId, grantId: input.grantId });

  const metadata = aiConnectionMetadataSchema.safeParse(row.connection.config.ai);
  if (!metadata.success || !metadata.data.routing || !["gateway", "local"].includes(metadata.data.routing.kind)) {
    throw configFailure({ companyId: input.companyId, connectionId: input.connectionId, deploymentId: input.deploymentId, grantId: input.grantId });
  }
  if (options.requireVerified !== false && (row.deployment.status !== "verified" || row.deployment.verifiedCredentialEpoch !== row.connection.credentialEpoch)) {
    throw configFailure({ companyId: input.companyId, connectionId: input.connectionId, deploymentId: input.deploymentId, grantId: input.grantId, verifiedCredentialEpoch: row.deployment.verifiedCredentialEpoch, currentCredentialEpoch: row.connection.credentialEpoch });
  }
  return { deployment: row.deployment, connection: row.connection, grant: row.grant, routing: metadata.data.routing };
}
