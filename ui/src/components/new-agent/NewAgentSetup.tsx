import { useConnectionModels } from "../ai-connections/useConnectionModels";
import { AgentCharacter } from "../AgentCharacter";
import { useAgentAppearanceDraft } from "../../hooks/useAgentAppearanceDraft";
import { AiConnectionField, aiProviderForAdapter } from "../ai-connections/AiConnectionField";
import type { AiConnectionBinding } from "@paperclipai/shared";
import type { AgentRunnerChoice } from "@paperclipai/shared";
import { CodexRunnerSelect } from "../CodexRunnerSelect";
import { SelectPopover } from "../ui/select";
import { DEFAULT_CODEX_LOCAL_MODEL } from "@paperclipai/adapter-codex-local";
import {
  SETUP_CREDENTIAL_KEYS,
  SETUP_LOGIN_HINTS,
  setupEfforts,
  setupProviderKeys,
} from "@/lib/agent-setup-fields";
import { testAgentSetup } from "@/lib/test-agent-setup";
import { useCloudInstance } from "@/hooks/useCloudInstance";
import { isNewAgentAdapterAllowed } from "@/lib/new-agent-adapters";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion, MotionConfig } from "motion/react";
import { ArrowLeft, ArrowRight, Check, Settings2 } from "lucide-react";
import type {
  AdapterEnvironmentTestResult,
  Agent,
  EnvBinding,
} from "@paperclipai/shared";
import { ADAPTER_AUTH_MISSING_CHECK_CODE } from "@paperclipai/shared";
import { useNavigate, useSearchParams } from "@/lib/router";
import { agentsApi } from "@/api/agents";
import { agentRoleProfilesApi } from "@/api/agentRoleProfiles";
import { adaptersApi } from "@/api/adapters";
import { environmentsApi } from "@/api/environments";
import { instanceSettingsApi } from "@/api/instanceSettings";
import { secretsApi } from "@/api/secrets";
import { useCompany } from "@/context/CompanyContext";
import { useDialogActions } from "@/context/DialogContext";
import { queryKeys } from "@/lib/queryKeys";
import { cn, agentUrl } from "@/lib/utils";
import { getUIAdapter } from "@/adapters";
import { getAdapterDisplay } from "@/adapters/adapter-display-registry";
import {
  resolveAdapterTestEnvironmentId,
  resolveLocalDefaultEnvironmentId,
  resolveManagedSandboxEnvironmentId,
} from "@/lib/adapter-test-environment";
import { resolveForcedKubernetesEnvironment } from "@/lib/forced-kubernetes-environment";
import { environmentDisplayLabel } from "@/lib/managed-sandbox-environment";
import { buildNewAgentRuntimeConfig } from "@/lib/new-agent-runtime-config";
import {
  PROVIDER_ENV_KEYS,
  storeProviderApiKey,
  storeOrganizationApiKey,
} from "@/lib/provider-credential";
import { defaultCreateValues } from "../agent-config-defaults";
import { aiConnectionsApi } from "@/api/ai-connections";
import { ModelDropdown } from "../AgentConfigForm";
import { Field, ToggleField } from "../agent-config-primitives";
import { SecretPicker } from "../environment-variables-editor/SecretPicker";
import { Button } from "../ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Input } from "../ui/input";
import { NativeSelect, nativeSelectClassName } from "../ui/select";
import {
  OnboardingCard,
  OnboardingHeading,
} from "../onboarding/OnboardingPrimitives";
import { stepMotion } from "../onboarding/onboarding-motion";
import { RuntimeTestCard, type TestState } from "../RuntimeTestCard";
import { AgentBasicsDialog, AdapterMark } from "./AgentBasicsDialog";
import type { CustomEndpointDraft } from "./AgentBasicsDialog";
import {
  AgentProviderConnection,
  type ProviderConnection,
} from "./AgentProviderConnection";
import { adapterCuratesModelOrder } from "../../lib/model-utils";

const controlClass = nativeSelectClassName;
const blocking = (result: AdapterEnvironmentTestResult) =>
  result.status === "fail" ||
  result.checks.some((check) => check.code === ADAPTER_AUTH_MISSING_CHECK_CODE);

function customEndpointFailure(cause: unknown): string {
  const message = cause instanceof Error ? cause.message.toLowerCase() : "";
  if (message.includes("timeout") || message.includes("timed out")) return "Endpoint timeout";
  if (message.includes("401") || message.includes("403") || message.includes("auth")) return "API key rejected by runtime";
  if (message.includes("unsupported") || message.includes("compatib")) return "Runtime does not support this protocol";
  if (message.includes("model") || message.includes("deployment")) return "Model/deployment rejected";
  if (message.includes("config")) return "Custom runner configuration error";
  return "Custom endpoint model request failed";
}

function customEndpointCheckFailure(result: AdapterEnvironmentTestResult): string | undefined {
  const check = result.checks.find((item) => item.level === "error");
  if (!check) return undefined;
  const code = check.code.toLowerCase();
  if (code.includes("timed_out") || code.includes("timeout")) return "Endpoint timeout";
  if (code.includes("auth") || code.includes("api_key")) return "API key rejected by runtime";
  if (code.includes("unsupported") || code.includes("compatib")) return "Runtime does not support this protocol";
  if (code.includes("model") || code.includes("deployment")) return "Model/deployment rejected";
  if (code.includes("config")) return "Custom runner configuration error";
  return "Custom endpoint model request failed";
}

function canDeferMissingCustomCli(result: AdapterEnvironmentTestResult, customEndpoint: boolean) {
  return customEndpoint &&
    result.checks.some((check) => check.code === "ai_connection_api_key_reverified") &&
    result.checks.some((check) => /command not found|not found in PATH/i.test(check.message));
}

export function NewAgentSetup() {
  const { selectedCompanyId } = useCompany();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const legacyCustomRoute = params.get("customEndpoint") === "true"
    || (params.get("adapterType") === "paperclip_runner" && params.get("runnerProvider") === "custom");
  // Custom Gateway setup moved to Connectors. Never hydrate the retired draft:
  // browser history may retain it, and it used to reopen the inline endpoint
  // dialog every time this page was refreshed.
  const customEndpoint = false;
  const customEndpointDraft: CustomEndpointDraft | undefined = undefined;
  useEffect(() => {
    const current = typeof window === "undefined"
      ? null
      : window.history.state as { usr?: Record<string, unknown> } | null;
    if (!legacyCustomRoute && !current?.usr?.customEndpointDraft) return;
    const next = new URLSearchParams(params);
    if (legacyCustomRoute) {
      next.set("adapterType", "custom_local");
      next.set("runnerProvider", "custom");
      next.delete("customEndpoint");
    }
    navigate(`/agents/new?${next}`, { replace: true, state: {} });
  }, [legacyCustomRoute, navigate, params]);
  if (!selectedCompanyId)
    return (
      <p className="text-sm text-muted-foreground">
        Select an organization to create an agent.
      </p>
    );
  return (
    <Setup
      key={`${selectedCompanyId}:${params.get("name")}:${legacyCustomRoute ? "custom_local" : params.get("adapterType")}:${legacyCustomRoute ? "custom" : params.get("runnerProvider")}:${params.get("runner")}`}
      companyId={selectedCompanyId}
      name={params.get("name") ?? ""}
      adapterType={legacyCustomRoute ? "custom_local" : params.get("adapterType") === "paperclip_runner" && (params.get("runnerProvider") ?? "codex") === "codex" ? "codex_local" : params.get("adapterType") ?? ""}
      initialRunner={params.get("runner") ?? (params.get("adapterType") === "paperclip_runner" && (params.get("runnerProvider") ?? "codex") === "codex" ? "paperclip" : "auto")}
      preserveNativeCodex={!legacyCustomRoute && params.get("adapterType") === "paperclip_runner" && (params.get("runnerProvider") ?? "codex") === "codex"}
      runnerProvider={legacyCustomRoute ? "custom" : params.get("runnerProvider") ?? "codex"}
      customEndpoint={customEndpoint}
      customEndpointDraft={customEndpointDraft}
      createdAgentId={params.get("createdAgentId")}
    />
  );
}

function Setup({
  companyId,
  name,
  adapterType,
  runnerProvider,
  customEndpoint,
  customEndpointDraft,
  initialRunner,
  preserveNativeCodex,
  createdAgentId,
}: {
  companyId: string;
  name: string;
  adapterType: string;
  runnerProvider: string;
  customEndpoint: boolean;
  customEndpointDraft?: CustomEndpointDraft;
  initialRunner: string;
  preserveNativeCodex: boolean;
  createdAgentId: string | null;
}) {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { openNewIssue } = useDialogActions();
  const appearanceDraft = useAgentAppearanceDraft(`${companyId}:new-agent`);
  const [runner, setRunner] = useState<AgentRunnerChoice>(initialRunner === "legacy" || initialRunner === "paperclip" ? initialRunner : "auto");
   // Custom model endpoints use the same native Paperclip/Codex execution
   // profile as the built-in CEO flow for newly created agents. Existing
   // agents retain their persisted adapter and are not migrated here.
   const nativeCustomRunner = customEndpoint;
   const requestAdapterType = preserveNativeCodex && runner === "paperclip"
     ? "paperclip_runner"
      : nativeCustomRunner
        ? "paperclip_runner"
        : adapterType;
   const isRunner = adapterType === "paperclip_runner" || nativeCustomRunner;
  const isDot = isRunner && runnerProvider === "openai_dot";
   const brandType = isDot ? "openai_dot" : nativeCustomRunner
        ? "custom_local"
        : isRunner
       ? runnerProvider === "custom"
       ? "custom_local"
       : runnerProvider === "grok"
      ? "grok_local"
      : runnerProvider === "claude"
      ? "claude_local"
      : runnerProvider === "opencode"
        ? "opencode_local"
        : runnerProvider === "codex" ? "codex_local" : runnerProvider
    : adapterType;
  const connectionAdapter =
    brandType === "claude_local" || brandType === "codex_local" || brandType === "custom_local" || brandType === "grok_local"
      ? brandType
      : null;
  const multiProvider =
    brandType === "opencode_local" || brandType === "pi_local";
  const providerKeys = setupProviderKeys(brandType);
  const chooseProvider = multiProvider || brandType === "hermes_local";
  const hasCredentialField =
    chooseProvider || Boolean(SETUP_CREDENTIAL_KEYS[adapterType]);
  const showModel = !isDot && !["cursor_cloud", "hermes_gateway"].includes(adapterType);
  const [allowUnmeteredProvider, setAllowUnmeteredProvider] = useState(false);
  const [gatewayUrl, setGatewayUrl] = useState("");
  const [kimiModel, setKimiModel] = useState("");
  const [kimiBaseUrl, setKimiBaseUrl] = useState("");
  const [kimiProtocol, setKimiProtocol] = useState("kimi");
  const [screen, setScreen] = useState<"connect" | "runtime" | "saved">(
    createdAgentId ? "saved" : connectionAdapter ? "connect" : "runtime",
  );
  const [model, setModel] = useState(() => customEndpointDraft?.models[0] ?? "");
  const efforts = isRunner ? [] : setupEfforts(adapterType, model);
  const [effort, setEffort] = useState("");
  const [modelOpen, setModelOpen] = useState(false);
  const [environmentOverride, setEnvironmentOverride] = useState("");
  const [provider, setProvider] = useState("openrouter");
  const [apiKey, setApiKey] = useState("");
  const [providerBinding, setProviderBinding] = useState<EnvBinding | null>(
    null,
  );
  const [runtimeAiBinding, setRuntimeAiBinding] = useState<AiConnectionBinding | undefined>(() =>
    brandType === "opencode_local"
      ? { provider: "openrouter", method: "api_key", mode: "responsible_user" }
      : undefined,
  );
  const [connection, setConnection] = useState<ProviderConnection | null>(null);
  const aiBinding = runtimeAiBinding ?? connection?.aiConnection;
  const connectionModels = useConnectionModels(companyId, aiBinding, brandType);
  const [repository, setRepository] = useState("");
  const [branch, setBranch] = useState("");
  const [createdInSession, setCreated] = useState<Agent | null>(null);
  const savedAgent = useQuery({
    queryKey: queryKeys.agents.detail(createdAgentId ?? "new"),
    queryFn: () => agentsApi.get(createdAgentId!, companyId),
    enabled: Boolean(createdAgentId),
    retry: false,
  });
  const created =
    createdInSession ??
    (savedAgent.data?.companyId === companyId ? savedAgent.data : null);
  const [saving, setSaving] = useState(false);
  const [testState, setTestState] = useState<TestState | "warn">("idle");
  const [result, setResult] = useState<AdapterEnvironmentTestResult | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [roleProfileId, setRoleProfileId] = useState("");
  const [duplicateProfileConfirmationOpen, setDuplicateProfileConfirmationOpen] = useState(false);
  const generation = useRef(0);
  const savingRef = useRef(false);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const resetTest = () => {
    generation.current++;
    setResult(null);
    setTestState("idle");
    setError(null);
  };
  // A managed gateway owns its approved deployment list. Do not carry a
  // harness default (for example, gpt-5.6-luna) into Azure or another custom
  // connection: that default is not necessarily a deployment on the selected
  // endpoint and makes the first hello test fail despite a healthy connection.
  useEffect(() => {
    const models = connectionModels?.models ?? [];
    if (!models.length || models.some((entry) => entry.id === model)) return;
    setModel(models[0]!.id);
    setEffort("");
    resetTest();
  }, [connectionModels, model]);
  const editConnection = () => {
    setConnection(null);
    setRuntimeAiBinding(undefined);
    resetTest();
    setScreen("connect");
  };
  const adapterInventory = useQuery({
    queryKey: queryKeys.adapters.all,
    queryFn: () => adaptersApi.list(),
  });
  const agents = useQuery({
    queryKey: queryKeys.agents.list(companyId),
    queryFn: () => agentsApi.list(companyId),
  });
  const roleProfiles = useQuery({
    queryKey: queryKeys.agentRoleProfiles.list(companyId),
    queryFn: () => agentRoleProfilesApi.list(companyId),
  });
  const selectedRoleProfile = roleProfiles.data?.find((profile) => profile.id === roleProfileId) ?? null;
  const isFirstAgent = (agents.data?.length ?? 0) === 0;
  const aiConnections = useQuery({
    queryKey: ["ai-connections", companyId],
    queryFn: () => aiConnectionsApi.list(companyId),
    enabled: Boolean(aiBinding),
  });
  const effectiveAiBinding = aiBinding ?? connection?.aiConnection;
  const selectedAiConnection = effectiveAiBinding && effectiveAiBinding.mode !== "responsible_user"
    ? aiConnections.data?.connections.find(connection => connection.id === effectiveAiBinding.connectionId)
    : undefined;
  const selectedDeployment = effectiveAiBinding && effectiveAiBinding.mode !== "responsible_user"
    ? selectedAiConnection?.deployments?.find((deployment) => deployment.id === effectiveAiBinding.deploymentId && deployment.status === "verified")
    : undefined;
  const selectedDeploymentNeedsVerification = Boolean(
    effectiveAiBinding &&
    effectiveAiBinding.mode !== "responsible_user" &&
    !selectedDeployment,
  );
  const nameConflict = Boolean(
    name.trim() && agents.data?.some((agent) =>
      agent.status !== "terminated" && String(agent.name ?? "").trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase(),
    ),
  );
  const envs = useQuery({
    queryKey: queryKeys.environments.list(companyId),
    queryFn: () => environmentsApi.list(companyId),
  });
  const settings = useQuery({
    queryKey: queryKeys.instance.settings,
    queryFn: instanceSettingsApi.get,
  });
  const experimental = useQuery({
    queryKey: queryKeys.instance.experimentalSettings,
    queryFn: instanceSettingsApi.getExperimental,
  });
  const general = useQuery({
    queryKey: queryKeys.instance.generalSettings,
    queryFn: instanceSettingsApi.getGeneral,
  });
  const caps = useQuery({
    queryKey: queryKeys.environments.capabilities(companyId),
    queryFn: () => environmentsApi.capabilities(companyId),
  });
  const models = useQuery({
    queryKey: queryKeys.agents.adapterModels(companyId, brandType, null, aiBinding?.provider),
    queryFn: () => agentsApi.adapterModels(companyId, brandType, { provider: aiBinding?.provider }),
    enabled: Boolean(brandType) && showModel && (!aiBinding || aiBinding.mode === "responsible_user") && !connectionModels,
    retry: false,
  });
  const companySecrets = useQuery({
    queryKey: queryKeys.secrets.list(companyId),
    queryFn: () => secretsApi.list(companyId),
    enabled: hasCredentialField && adapterType !== "cursor_cloud",
  });
  const userSecrets = useQuery({
    queryKey: queryKeys.secrets.myUserSecrets(companyId),
    queryFn: () => secretsApi.listMyUserSecrets(companyId),
    enabled: hasCredentialField && adapterType !== "cursor_cloud",
    retry: false,
  });
  const forced = resolveForcedKubernetesEnvironment(
    general.data?.executionMode,
    envs.data ?? [],
  );
  const managedOnly = experimental.data?.enableManagedSandboxOnly === true;
  let environmentId: string | null = null;
  let environmentError: string | null = null;
  try {
    environmentId = forced.forced
      ? (forced.kubernetesEnvironment?.id ?? null)
      : resolveAdapterTestEnvironmentId({
          agentDefaultEnvironmentId: environmentOverride || null,
          instanceDefaultEnvironmentId:
            settings.data?.defaultEnvironmentId ?? null,
          localDefaultEnvironmentId: resolveLocalDefaultEnvironmentId(
            envs.data ?? [],
          ),
          managedSandboxOnly: managedOnly,
          managedSandboxEnvironmentId: resolveManagedSandboxEnvironmentId(
            envs.data ?? [],
          ),
          visibleEnvironmentIds: (envs.data ?? []).map((env) => env.id),
        });
  } catch (cause) {
    environmentError =
      cause instanceof Error
        ? cause.message
        : "Could not resolve the environment.";
  }
  const environment = envs.data?.find((env) => env.id === environmentId);
  const adapters = useQuery({
    queryKey: queryKeys.adapters.availability(companyId, environmentId),
    queryFn: () => adaptersApi.list({ companyId, environmentId }),
  });
  const defaultRunner = adapters.data?.find(adapter => adapter.type === "codex_local")?.defaultRunner;
  useEffect(() => {
    resetTest();
  }, [companyId, environmentId, runner === "auto" ? defaultRunner : undefined]);
  const sandboxProvider =
    typeof environment?.config?.provider === "string"
      ? environment.config.provider
      : "";
  const canLogin =
    environment?.driver === "sandbox" &&
    caps.data?.sandboxProviders?.[sandboxProvider]?.supportsLoginPty === true;
  const envKey =
    SETUP_CREDENTIAL_KEYS[adapterType] ?? providerKeys[provider] ?? "API_KEY";
  const savedKey = userSecrets.data?.find(
    (entry) => entry.definition.key === envKey && entry.secret,
  );
  const savedOrganizationKey = companySecrets.data?.find(
    (entry) => entry.key === envKey && entry.status === "active",
  );
  const selectedBinding =
    adapterType === "cursor_cloud"
      ? null
      : (providerBinding ??
        (savedOrganizationKey
          ? {
              type: "secret_ref" as const,
              secretId: savedOrganizationKey.id,
              version: "latest" as const,
            }
          : savedKey
            ? {
                type: "user_secret_ref" as const,
                key: envKey,
                version: "latest" as const,
              }
            : null));
  const usingKimiApi =
    adapterType === "kimi_local" && Boolean(apiKey.trim() || selectedBinding);
  const cloud = Boolean(useCloudInstance());
  const available =
    isNewAgentAdapterAllowed(adapterType, {
      cloud,
      nativeRunnerEnabled: experimental.data?.enableNativeRunner === true,
      openAiDotEnabled: experimental.data?.enableOpenAiDot === true,
      runnerProvider,
    }) &&
    adapterInventory.data?.some(
      (adapter) =>
        adapter.type === adapterType &&
        adapter.loaded &&
        !adapter.disabled &&
        !getAdapterDisplay(adapterType).comingSoon,
    ) && (requestAdapterType !== "paperclip_runner" || adapterType === "paperclip_runner" || adapterInventory.data?.some(adapter => adapter.type === "paperclip_runner" && adapter.loaded && !adapter.disabled));
  const ready = Boolean(
    available &&
    (adapterType !== "codex_local" || runner !== "auto" || Boolean(adapters.data)) &&
    !environmentError &&
    !envs.isPending &&
    !settings.isPending &&
    !experimental.isPending &&
    !general.isPending &&
    !agents.isPending &&
    !caps.isPending &&
    !envs.error &&
    !settings.error &&
    !experimental.error &&
    !general.error &&
    !agents.error &&
    !caps.error &&
    (!(managedOnly || forced.forced) || environmentId),
  );
  const busy = testState === "running" || saving;

  function buildConfig(
    nextConnection = connection,
    binding = selectedBinding,
  ): Record<string, unknown> {
   const runnerModel = brandType === "custom_local" && model.trim() && !model.includes("/")
       ? `paperclip/${model.trim()}`
       : model;
    const values = {
      ...defaultCreateValues,
      adapterType,
      runner,
      ...(selectedDeployment ? { protocol: selectedDeployment.protocol } : {}),
        model:
        runnerModel || (brandType === "codex_local" ? DEFAULT_CODEX_LOCAL_MODEL : ""),
      thinkingEffort: effort,
      dangerouslyBypassSandbox: adapterType === "codex_local" && runner === "legacy",
      envBindings: nextConnection?.env ?? {},
      ...(isRunner
        ? {
            adapterSchemaValues: {
              provider: (runnerProvider === "claude" || runnerProvider === "grok") ? "acpx" : runnerProvider,
              ...(isDot ? { allowUnmeteredProvider } : {}),
              ...((runnerProvider === "claude" || runnerProvider === "grok") ? { acpxAgent: runnerProvider } : {}),
            },
          }
        : {}),
    };
    const config = getUIAdapter(adapterType).buildAdapterConfig(values);
    if (selectedDeployment) Object.assign(config, { protocol: selectedDeployment.protocol });
    if (nativeCustomRunner) {
      Object.assign(config, {
        provider: "codex",
        codexPermissionMode: "never",
        lifecycleMode: "per_turn",
        ...(model.trim() ? { model: model.trim() } : {}),
      });
    }
    if (preserveNativeCodex && runner === "paperclip") {
      Object.assign(config, { provider: "codex", codexPermissionMode: "never", lifecycleMode: "per_turn" });
    }
    if (isRunner)
      Object.assign(config, {
        provider: nativeCustomRunner ? "codex" : (runnerProvider === "claude" || runnerProvider === "grok") ? "acpx" : runnerProvider,
        ...((runnerProvider === "claude" || runnerProvider === "grok") ? { acpxAgent: runnerProvider } : {}),
         ...((nativeCustomRunner ? model.trim() : runnerModel) ? { model: nativeCustomRunner ? model.trim() : runnerModel } : {}),
      });
    if (!aiBinding && !nextConnection?.aiConnection && hasCredentialField && binding) {
      if (adapterType === "hermes_gateway") config.apiKey = binding;
      else
        config.env = { ...((config.env as object) ?? {}), [envKey]: binding };
    }
    if (adapterType === "cursor_cloud")
      Object.assign(config, {
        repoUrl: repository.trim(),
        ...(branch.trim() ? { repoStartingRef: branch.trim() } : {}),
      });
    if (adapterType === "hermes_gateway") config.apiBaseUrl = gatewayUrl.trim();
    if (usingKimiApi) {
      // --model overrides Kimi's environment-defined model. Let KIMI_MODEL_NAME win.
      delete config.model;
      config.env = {
        ...((config.env as object) ?? {}),
        KIMI_MODEL_NAME: { type: "plain", value: kimiModel.trim() },
        KIMI_MODEL_PROVIDER_TYPE: { type: "plain", value: kimiProtocol },
        ...(kimiBaseUrl.trim()
          ? {
              KIMI_MODEL_BASE_URL: { type: "plain", value: kimiBaseUrl.trim() },
            }
          : {}),
      };
    }
    return config;
  }
  function preparedConfig(nextConnection = connection) {
    if (isDot && !allowUnmeteredProvider) throw new Error("Acknowledge external provider billing before creating your Dot agent.");
    if (multiProvider && (!model.trim() || !model.includes("/")))
      throw new Error("Choose or enter a model in provider/model format.");
    if (
      adapterType === "cursor_cloud" &&
      !/^https:\/\/github\.com\/[^/]+\/[^/]+/.test(repository.trim())
    )
      throw new Error("Enter a GitHub repository URL.");
    if (
      ["cursor_cloud", "hermes_gateway"].includes(adapterType) &&
      !apiKey.trim() &&
      !selectedBinding
    )
      throw new Error(
        adapterType === "cursor_cloud"
          ? "Enter a Cursor API key."
          : `Enter ${envKey} or select an organization secret.`,
      );
    if (adapterType === "hermes_gateway") {
      try {
        const url = new URL(gatewayUrl.trim());
        if (!["https:", "http:"].includes(url.protocol)) throw new Error();
      } catch {
        throw new Error("Enter the Hermes API base URL.");
      }
    }
    if (usingKimiApi && !kimiModel.trim())
      throw new Error("Enter the Kimi API model name.");
    return buildConfig(nextConnection);
  }
  function pendingCredentials(nextConnection = connection) {
    if (aiBinding || nextConnection?.aiConnection) return {};
    return {
      ...nextConnection?.credentials,
      ...(hasCredentialField && apiKey.trim()
        ? { [envKey]: apiKey.trim() }
        : {}),
    };
  }

  async function runTest(nextConnection = connection): Promise<boolean> {
    if (!ready) return false;
    const run = ++generation.current;
    setTestState("running");
    setResult(null);
    setError(null);
    try {
      const config = await preparedConfig(nextConnection);
      const tested = await testAgentSetup({
        companyId,
        adapterType: requestAdapterType,
          providerAdapter: nativeCustomRunner ? "paperclip_runner" : brandType,
        ...(adapterType === "codex_local" && runner !== "auto" ? { runner } : {}),
        adapterConfig: config,
        testCredentials: pendingCredentials(nextConnection),
        aiConnection: runtimeAiBinding ?? nextConnection?.aiConnection,
        environmentId,
      });
      if (run !== generation.current) return false;
      setResult(tested);
      const deferredCli = canDeferMissingCustomCli(tested, customEndpoint);
      setTestState(deferredCli ? "warn" : blocking(tested) ? "fail" : tested.status);
      return (
        (!blocking(tested) || deferredCli) &&
        (!connectionAdapter || customEndpoint ||
          tested.checks.some((check) =>
            check.code.endsWith("hello_probe_passed"),
          ))
      );
    } catch (cause) {
      if (run === generation.current) {
        setError(customEndpoint ? customEndpointFailure(cause) : cause instanceof Error ? cause.message : "Could not test the agent.");
        setTestState("fail");
      }
      return false;
    }
  }
  async function finish(allowDuplicate = false) {
    if (
      savingRef.current ||
      createdAgentId ||
      created ||
      !ready ||
      !name.trim() ||
      testState === "running" ||
      testState === "fail" ||
      (connectionAdapter && !connection)
    )
      return;
    if (nameConflict) {
      setError(`An active agent named "${name.trim()}" already exists. Choose a different name.`);
      return;
    }
    if (selectedRoleProfile && !allowDuplicate) {
      setDuplicateProfileConfirmationOpen(true);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    const staged: Array<{ remove: () => Promise<unknown> }> = [];
    let hired = false;
    try {
      if (connectionAdapter && testState === "idle" && !(await runTest())) return;
      const config = preparedConfig();
      const credentials = pendingCredentials();
      // Untested entered keys must pass a probe before they can be stored.
      if (Object.keys(credentials).length && !(await runTest())) return;
      for (const [key, value] of Object.entries(credentials)) {
        const store = connectionAdapter
          ? storeProviderApiKey
          : storeOrganizationApiKey;
        const secret = await store(companyId, key, value);
        staged.push(secret);
        if (adapterType === "hermes_gateway" && key === "API_SERVER_KEY")
          config.apiKey = secret.binding;
        else
          config.env = {
            ...((config.env as object) ?? {}),
            [key]: secret.binding,
          };
      }
      const existing = agents.data ?? [];
      const leader = existing.find(
        (agent) => agent.role === "ceo" && agent.status !== "terminated",
      );
      const response = await agentsApi.hire(companyId, {
        name: name.trim(),
        appearance: appearanceDraft.appearance,
        role: existing.length ? "general" : "ceo",
        ...(leader ? { reportsTo: leader.id } : {}),
        adapterType: requestAdapterType,
        ...(adapterType === "codex_local" && runner !== "auto" ? { runner } : {}),
        adapterConfig: config,
        defaultEnvironmentId:
          environmentOverride ||
          (forced.forced || managedOnly ? environmentId : null),
        runtimeConfig: { ...buildNewAgentRuntimeConfig({ heartbeatEnabled: false }), ...(aiBinding ? { aiConnection: aiBinding } : {}) },
        budgetMonthlyCents: 0,
        ...(connection?.storedSessionId
          ? { storedSessionId: connection.storedSessionId }
          : {}),
        ...(connection?.applyStoredClaudeLogin
          ? { applyStoredClaudeLogin: true }
          : {}),
        ...(selectedRoleProfile
          ? {
              roleProfileId: selectedRoleProfile.id,
              roleProfileRevisionId: selectedRoleProfile.revision.id,
              ...(allowDuplicate ? { allowDuplicate: true } : {}),
            }
          : {}),
      });
      hired = true;
      setApiKey("");
      setConnection(null);
      setCreated(response.agent);
      appearanceDraft.clear();
      setScreen("saved");
      navigate(
        `/agents/new?${new URLSearchParams({ name: response.agent.name, adapterType, runnerProvider, ...(runner !== "auto" ? { runner } : {}), createdAgentId: response.agent.id })}`,
        { replace: true },
      );
      cache.setQueryData(
        queryKeys.agents.detail(response.agent.id),
        response.agent,
      );
      await Promise.all([
        cache.invalidateQueries({ queryKey: queryKeys.agents.list(companyId) }),
        cache.invalidateQueries({
          queryKey: queryKeys.approvals.list(companyId),
        }),
      ]);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not create the agent.",
      );
    } finally {
      if (!hired) {
        try {
          await Promise.all(staged.map((secret) => secret.remove()));
        } catch {
          setError(
            (original) =>
              `${original ? `${original} ` : ""}Could not remove an unused setup credential. Remove it from Secrets before retrying.`,
          );
        }
      }
      void cache.invalidateQueries({
        queryKey: queryKeys.secrets.myUserSecrets(companyId),
      });
      void cache.invalidateQueries({
        queryKey: queryKeys.secrets.list(companyId),
      });
      savingRef.current = false;
      setSaving(false);
    }
  }
  if (createdAgentId && !created)
    return (
      <p
        role={savedAgent.error ? "alert" : "status"}
        className="text-sm text-muted-foreground"
      >
        {savedAgent.error
          ? "Could not load the created agent. Return to Agents to view it."
          : "Loading your agent…"}
      </p>
    );
  if (!name || !adapterType)
    return (
      <AgentBasicsDialog
        open
        initialAdapter={adapterType}
        onClose={() => navigate("/agents/all")}
          onContinue={(basics) => {
            const { customEndpointDraft, ...params } = basics;
            navigate(`/agents/new?${new URLSearchParams(params)}`, {
              replace: true,
              state: { customEndpointDraft },
            });
          }}
      />
    );
  const steps = [
    ...(connectionAdapter ? ["connect" as const] : []),
    "runtime" as const,
    "saved" as const,
  ];
  const labels = {
    connect: "Connect",
    runtime: "Configure",
    saved: "Confirmation",
  };
  const confirmationEnvironment = created?.defaultEnvironmentId
    ? envs.data?.find((env) => env.id === created.defaultEnvironmentId)
    : environment;
  const createdKimiModel = (
    created?.adapterConfig?.env as Record<string, unknown> | undefined
  )?.KIMI_MODEL_NAME;
  const confirmationModel =
    created?.adapterConfig?.model ||
    (typeof createdKimiModel === "string"
      ? createdKimiModel
      : (createdKimiModel as { value?: string } | undefined)?.value) ||
    model ||
    "Default";
  const environmentLabel =
    adapterType === "cursor_cloud"
      ? "Cursor Cloud"
      : adapterType === "hermes_gateway"
        ? "Hermes Gateway"
        : confirmationEnvironment
          ? environmentDisplayLabel(confirmationEnvironment)
          : "Local machine";
  const setupError =
    adapters.error ??
    adapterInventory.error ??
    envs.error ??
    settings.error ??
    experimental.error ??
    general.error ??
    agents.error ??
    caps.error;
  return (
    <MotionConfig reducedMotion="user">
      <div className="mx-auto flex max-w-5xl flex-col gap-8 py-6">
        <header className="flex items-center gap-4">
          <AgentCharacter appearance={created?.appearance ?? appearanceDraft.appearance} size={256} className="size-48" trackingScope="page"
            state={created || testState === "pass" ? "success" : testState === "running" ? "loading" : "sleepy"}
            muted={!created && testState !== "pass"} />
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight">{name}</h1>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <AdapterMark type={brandType} />
               <span>{nativeCustomRunner ? "Codex" : getAdapterDisplay(brandType).label}</span>
              {isRunner && !isDot && (
                <span>
                  ·{" "}
                  {runnerProvider === "codex"
                    ? "Native app server runner"
                    : "Paperclip Runner"}
                </span>
              )}
            </div>
          </div>
        </header>
        {environmentError && !envs.isPending && (
          <p role="alert" className="text-sm text-destructive">
            {environmentError}
          </p>
        )}
        {setupError && (
          <p role="alert" className="text-sm text-destructive">
            {setupError.message}
          </p>
        )}
        {adapterInventory.data && !available && (
          <p role="alert" className="text-sm text-destructive">
            This adapter is unavailable. Choose an enabled adapter.
          </p>
        )}
        {(managedOnly || forced.forced) &&
          !envs.isPending &&
          !environmentId && (
            <p role="alert" className="text-sm text-destructive">
              No managed environment is available. Configure an environment
              before continuing.
            </p>
          )}
        <div className="flex flex-col gap-8 md:flex-row">
          <nav aria-label="Agent setup steps" className="shrink-0 md:w-44">
            <ol className="flex flex-wrap gap-2 md:flex-col">
              {steps.map((step, index) => (
                <li key={step}>
                  <button
                    type="button"
                    aria-current={step === screen ? "step" : undefined}
                    disabled={
                      busy || Boolean(created) || step === "saved"
                    }
                    onClick={() => step === "connect" && screen !== "connect" ? editConnection() : setScreen(step)}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-md px-3 py-3 text-left text-sm",
                      step === screen
                        ? "bg-accent font-medium"
                        : "text-muted-foreground",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-6 shrink-0 items-center justify-center rounded-full border text-xs",
                        step === screen
                          ? "border-foreground bg-foreground text-background"
                          : "border-border",
                      )}
                    >
                      {index + 1}
                    </span>
                    {labels[step]}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          <div className="min-w-0 flex-1">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={screen} {...stepMotion}>
                {screen === "connect" && connectionAdapter ? (
                  <OnboardingCard className="mx-auto">
                    <div className="mb-8">
                      <OnboardingHeading
                        title="Connect a model"
                        center
                      />
                    </div>
                     {ready ? <AgentProviderConnection
                       key={environmentId ?? "local"}
                      companyId={companyId}
                      adapterType={connectionAdapter}
                      environmentId={environmentId}
                      canLogin={canLogin}
                      localEnvironment={environment?.driver === "local"}
                       advancedConnection={{
                         value: aiBinding,
                         selectionOnly: true,
                         content: (
                          <AiConnectionField
                            companyId={companyId}
                            agentName={name}
                            adapterType={brandType}
                            model={model}
                            environmentId={environmentId ?? undefined}
                            value={aiBinding}
                             preferAdvanced
                             connectedOnly
                             customEndpointDraft={customEndpointDraft}
                            onChange={binding => {
                              if (binding.mode === "router") return;
                              setConnection(null);
                              setRuntimeAiBinding(binding);
                              resetTest();
                            }}
                          />
                        ),
                      }}
                      onBack={() => navigate("/agents/all")}
                      onDraftChanged={() => {
                        setConnection(null);
                        setRuntimeAiBinding(undefined);
                        resetTest();
                      }}
                       testConnection={runTest}
                       initialAdvanced={customEndpoint}
                       testError={
                         error ??
                         (customEndpoint
                           ? (result ? customEndpointCheckFailure(result) : undefined)
                           : (
                             result?.checks.find(
                               (check) => check.level === "error",
                             ) ??
                             result?.checks.find(
                               (check) =>
                                 check.code.includes("hello_probe") &&
                                 check.level === "warn",
                             )
                           )?.message)
                       }
                      onConnected={(next) => {
                        setConnection(next);
                        setRuntimeAiBinding(undefined);
                        setScreen("runtime");
                      }}
                    /> : <p role="status" className="text-sm text-muted-foreground">Loading connection settings…</p>}
                    {adapterType === "codex_local" && <details className="mt-5 space-y-3">
                      <summary className="cursor-pointer text-sm text-muted-foreground">Advanced</summary>
                      <CodexRunnerSelect value={runner} disabled={busy}
                        pending={adapters.isFetching} error={adapters.error?.message} onRetry={() => { void adapters.refetch(); }}
                        defaultRunner={adapters.data?.find(item => item.type === "codex_local")?.defaultRunner}
                        supportedRunners={adapters.data?.find(item => item.type === "codex_local")?.supportedRunners}
                        onChange={value => { setRunner(value); resetTest(); }} />
                    </details>}
                  </OnboardingCard>
                ) : screen === "saved" && created ? (
                  <div className="space-y-6">
                    <div className="space-y-6 rounded-lg border border-border p-6">
                      <h2 className="flex items-center gap-3 text-lg font-semibold">
                        <Check className="size-5" />
                        {created.status === "pending_approval"
                          ? "Agent submitted for approval"
                          : isDot ? "Your Dot agent has been created" : "Your agent is ready"}
                      </h2>
                      <dl className="grid grid-cols-2 gap-4 text-sm">
                        <dt className="text-muted-foreground">Adapter</dt>
                        <dd>{getAdapterDisplay(isDot ? "openai_dot" : adapterType).label}</dd>
                        {showModel && (
                          <>
                            <dt className="text-muted-foreground">Model</dt>
                            <dd className="break-all">
                              {String(confirmationModel)}
                            </dd>
                          </>
                        )}
                        <dt className="text-muted-foreground">Environment</dt>
                        <dd>{environmentLabel}</dd>
                      </dl>
                      <p className="text-sm text-muted-foreground">
                        {created.status === "pending_approval"
                          ? "An organization administrator must approve this agent before it can work."
                          : isDot ? "Pair your Dot and test event delivery in configuration before assigning work." : "Assign a task when you’re ready for this agent to work."}
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-between gap-3">
                      <Button
                        variant="outline"
                        onClick={() => navigate(isDot ? "/agents/all" : `${agentUrl(created)}/runtime`)}
                      >
                        <Settings2 className="size-4" />
                        {isDot ? "Back to Agents" : "Edit configuration"}
                      </Button>
                      <Button
                        disabled={created.status === "pending_approval"}
                        onClick={() => isDot
                          ? navigate(`${agentUrl(created)}/runtime`)
                          : openNewIssue({ assigneeAgentId: created.id, status: "todo" })
                        }
                      >
                        {isDot ? "Pair Dot" : `Assign ${created.name} a Task`}
                        <ArrowRight className="size-4" />
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form
                    className="space-y-8"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void finish();
                    }}
                  >
                    <h2 className="text-xl font-semibold">
                      Configure your agent
                    </h2>
                    <fieldset disabled={busy} className="space-y-8">
                      <section className="space-y-5">
                        {!isFirstAgent && <Field label="Role Profile">
                          <select
                            aria-label="Role Profile"
                            className={controlClass}
                            value={roleProfileId}
                            onChange={(event) => setRoleProfileId(event.target.value)}
                          >
                            <option value="">No Profile</option>
                            {(roleProfiles.data ?? []).filter((profile) => !profile.readOnly).map((profile) => (
                              <option key={profile.id} value={profile.id}>
                                {profile.name}
                              </option>
                            ))}
                          </select>
                          {roleProfiles.error && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                            <span>Could not load Role Profiles.</span>
                            <Button type="button" variant="outline" size="sm" onClick={() => void roleProfiles.refetch()}>Retry Role Profiles</Button>
                          </div>}
                          {selectedRoleProfile && (
                            <div className="space-y-2 rounded-md border border-border bg-card p-3">
                              <p className="text-xs text-muted-foreground">Revision {selectedRoleProfile.revision.number} initial files</p>
                              <ul className="space-y-1 font-mono text-xs">
                                {Object.keys(selectedRoleProfile.revision.managedFiles).sort().map((path) => <li key={path}>{path}</li>)}
                              </ul>
                            </div>
                          )}
                        </Field>}
                        {isDot && <>
                          <p className="text-sm text-muted-foreground">Create this agent, then copy its pairing prompt to your Dot.</p>
                          {experimental.data?.enablePublicMcp !== true && <p className="text-sm text-muted-foreground">Enable Assistant connections (MCP) in Experimental settings before pairing.</p>}
                          <ToggleField label="Allow externally billed provider" hint="Dot does not report token usage or cost. Paperclip cannot enforce a provider spend ceiling; known company and agent budget limits still apply."
                            checked={allowUnmeteredProvider} onChange={value => { setAllowUnmeteredProvider(value); resetTest(); }} />
                        </>}
                         {!connectionAdapter && aiProviderForAdapter(brandType) && (
                           <AiConnectionField companyId={companyId} agentName={name} adapterType={brandType} model={model} environmentId={environmentId ?? undefined} value={aiBinding}
                             preferAdvanced={Boolean(customEndpointDraft)}
                             customEndpointDraft={customEndpointDraft}
                             onChange={binding => { binding.mode !== "router" && setRuntimeAiBinding(binding); resetTest(); }} />
                        )}
                          {(connectionModels ? connectionModels.error : models.error) && <p role="alert" className="text-sm text-destructive">Could not load models. Retry or enter a model ID manually.</p>}
                          {selectedDeploymentNeedsVerification ? (
                            <p role="alert" className="text-sm text-destructive">
                              This deployment is unavailable or needs verification. Reverify it in Connectors.
                            </p>
                          ) : aiBinding?.mode !== "responsible_user" && selectedDeployment ? (
                            <Field label="Verified deployment">
                              <div className="space-y-1 rounded-lg border border-border bg-card px-3 py-2">
                                <p className="text-sm font-medium">
                                  {selectedDeployment?.displayName ?? selectedDeployment?.modelId ?? "Chosen verified deployment"}
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {selectedDeployment
                                    ? `${selectedDeployment.protocol === "responses" ? "Responses" : selectedDeployment.protocol === "messages" ? "Anthropic Messages" : "Chat Completions"} · Model ${selectedDeployment.modelId}`
                                    : "The selected deployment determines the model and protocol."}
                                </p>
                              </div>
                            </Field>
                          ) : null}
                         {((showModel && !usingKimiApi && (!aiBinding || aiBinding.mode === "responsible_user")) ||
                           efforts.length > 0) && (
                            <div className="grid items-start gap-5 sm:grid-cols-2">
                             {showModel && !usingKimiApi && (!aiBinding || aiBinding.mode === "responsible_user") && (
                                <ModelDropdown
                                  presentation={brandType === "codex_local" ? "searchable" : "native"}
                                  models={connectionModels?.models ?? models.data ?? []}
                                loadingModels={connectionModels?.isLoading ?? models.isLoading}
                                onRefreshModels={connectionModels?.refreshModels}
                                refreshingModels={connectionModels?.refreshing}
                                value={model}
                                onChange={(value) => {
                                  setModel(connectionModels?.resolveModel(value) ?? value);
                                  if (
                                    effort &&
                                    !setupEfforts(adapterType, value).includes(
                                      effort,
                                    )
                                  )
                                    setEffort("");
                                  const nextProvider = value.split("/")[0];
                                  if (
                                    multiProvider &&
                                    PROVIDER_ENV_KEYS[nextProvider] &&
                                    nextProvider !== provider
                                  ) {
                                    setProvider(nextProvider);
                                    setApiKey("");
                                    setProviderBinding(null);
                                  }
                                  resetTest();
                                }}
                                open={modelOpen}
                                onOpenChange={setModelOpen}
                                allowDefault={!multiProvider && !connectionModels}
                                required={multiProvider || Boolean(connectionModels)}
                                creatable={!connectionModels || connectionModels.models.length === 0}
                                groupByProvider={multiProvider && !connectionModels}
                                preserveOrder={Boolean(connectionModels) || adapterCuratesModelOrder(brandType)}
                              />
                            )}
                            {efforts.length > 0 && (
                              <Field label="Thinking effort">
                                {brandType === "codex_local" ? <SelectPopover aria-label="Thinking effort" value={effort}
                                  onValueChange={value => { setEffort(value); resetTest(); }}
                                  options={[{ value: "", label: "Auto" }, ...efforts.map(value => ({ value, label: value }))]} /> : <NativeSelect
                                  aria-label="Thinking effort"
                                  value={effort}
                                  onChange={(event) => {
                                    setEffort(event.target.value);
                                    resetTest();
                                  }}
                                >
                                  <option value="">Auto</option>
                                  {efforts.map((value) => (
                                    <option key={value} value={value}>
                                      {value}
                                    </option>
                                  ))}
                                </NativeSelect>}
                              </Field>
                            )}
                          </div>
                        )}
                        {!aiBinding && SETUP_LOGIN_HINTS[adapterType] && (
                          <p className="text-sm text-muted-foreground">
                            {SETUP_LOGIN_HINTS[adapterType]}
                          </p>
                        )}
                        {hasCredentialField && !aiBinding && (
                          <div className="grid gap-5 sm:grid-cols-2">
                            {chooseProvider && (
                              <Field label="API key provider">
                                <select
                                  aria-label="API key provider"
                                  className={controlClass}
                                  value={provider}
                                  onChange={(event) => {
                                    setProvider(event.target.value);
                                    setModel("");
                                    setApiKey("");
                                    setProviderBinding(null);
                                    resetTest();
                                  }}
                                >
                                  {Object.keys(providerKeys).map((key) => (
                                    <option key={key} value={key}>
                                      {key === "openrouter"
                                        ? "OpenRouter"
                                        : key === "openai"
                                          ? "OpenAI"
                                          : key === "anthropic"
                                            ? "Anthropic"
                                            : ({
                                                google: "Google",
                                                xai: "xAI",
                                                groq: "Groq",
                                                opencode: "OpenCode",
                                              }[key] ?? key)}
                                    </option>
                                  ))}
                                </select>
                              </Field>
                            )}
                            <div
                              className={
                                adapterType === "cursor_cloud"
                                  ? "sm:col-span-2"
                                  : undefined
                              }
                            >
                              <Field label={envKey}>
                                <div className="flex items-center gap-3">
                                  <Input
                                    aria-label={envKey}
                                    type="password"
                                    autoComplete="off"
                                    value={apiKey}
                                    onChange={(event) => {
                                      setApiKey(event.target.value);
                                      setProviderBinding(null);
                                      resetTest();
                                    }}
                                    placeholder={
                                      selectedBinding
                                        ? "Using saved key"
                                        : [
                                              "cursor_cloud",
                                              "hermes_gateway",
                                            ].includes(adapterType)
                                          ? "Required"
                                          : "Optional if already configured"
                                    }
                                  />
                                  {adapterType === "cursor_cloud" && (
                                    <a
                                      href="https://cursor.com/dashboard/api?section=user-keys#user-api-keys"
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="shrink-0 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
                                    >
                                      get api key
                                    </a>
                                  )}
                                </div>
                              </Field>
                            </div>
                            {adapterType !== "cursor_cloud" && (
                              <div
                                className={
                                  chooseProvider ? "sm:col-span-2" : undefined
                                }
                              >
                                <Field label="Or use an organization secret">
                                  <SecretPicker
                                    secretId={
                                      selectedBinding &&
                                      typeof selectedBinding === "object" &&
                                      selectedBinding.type === "secret_ref"
                                        ? selectedBinding.secretId
                                        : ""
                                    }
                                    secrets={companySecrets.data ?? []}
                                    disabled={busy}
                                    onSelect={(secretId) => {
                                      setProviderBinding({
                                        type: "secret_ref",
                                        secretId,
                                        version: "latest",
                                      });
                                      setApiKey("");
                                      resetTest();
                                    }}
                                  />
                                </Field>
                              </div>
                            )}
                            <p className="text-xs text-muted-foreground sm:col-span-2">
                              New keys are saved as organization secrets when
                              you finish setup.
                              {multiProvider && ` Use a ${provider}/model ID.`}
                            </p>
                          </div>
                        )}
                        {adapterType === "hermes_gateway" && (
                          <Field label="Hermes API base URL">
                            <Input
                              aria-label="Hermes API base URL"
                              value={gatewayUrl}
                              onChange={(event) => {
                                setGatewayUrl(event.target.value);
                                resetTest();
                              }}
                              placeholder="https://hermes.example.com"
                            />
                          </Field>
                        )}
                        {usingKimiApi && (
                          <div className="grid gap-5 sm:grid-cols-2">
                            <Field label="Kimi API model name">
                              <Input
                                aria-label="Kimi API model name"
                                value={kimiModel}
                                onChange={(event) => {
                                  setKimiModel(event.target.value);
                                  resetTest();
                                }}
                                placeholder="kimi-for-coding"
                              />
                            </Field>
                            <Field label="Kimi API protocol">
                              <select
                                aria-label="Kimi API protocol"
                                className={controlClass}
                                value={kimiProtocol}
                                onChange={(event) => {
                                  setKimiProtocol(event.target.value);
                                  resetTest();
                                }}
                              >
                                {["kimi", "anthropic", "openai"].map(
                                  (value) => (
                                    <option key={value}>{value}</option>
                                  ),
                                )}
                              </select>
                            </Field>
                            <Field
                              label="Kimi API base URL"
                              hint="Optional override for your provider endpoint."
                            >
                              <Input
                                aria-label="Kimi API base URL"
                                value={kimiBaseUrl}
                                onChange={(event) => {
                                  setKimiBaseUrl(event.target.value);
                                  resetTest();
                                }}
                                placeholder="Provider default"
                              />
                            </Field>
                          </div>
                        )}
                        {adapterType === "cursor_cloud" && (
                          <div className="grid gap-5 sm:grid-cols-2">
                            <Field label="GitHub repository">
                              <Input
                                aria-label="GitHub repository"
                                value={repository}
                                onChange={(event) => {
                                  setRepository(event.target.value);
                                  resetTest();
                                }}
                                placeholder="https://github.com/your-org/repo"
                              />
                            </Field>
                            <Field label="Branch">
                              <Input
                                aria-label="Branch"
                                placeholder="Repository default"
                                value={branch}
                                onChange={(event) => {
                                  setBranch(event.target.value);
                                  resetTest();
                                }}
                              />
                            </Field>
                          </div>
                        )}
                        {adapterType === "codex_local" && <details className="space-y-3">
                          <summary className="cursor-pointer text-sm text-muted-foreground">Advanced</summary>
                          <CodexRunnerSelect value={runner} disabled={busy}
                            pending={adapters.isFetching} error={adapters.error?.message} onRetry={() => { void adapters.refetch(); }}
                            defaultRunner={adapters.data?.find(item => item.type === "codex_local")?.defaultRunner}
                            supportedRunners={adapters.data?.find(item => item.type === "codex_local")?.supportedRunners}
                            onChange={value => { setRunner(value); resetTest(); }} />
                        </details>}
                      </section>
                      {!["cursor_cloud", "hermes_gateway"].includes(
                        adapterType,
                      ) && (
                        <section className="space-y-5">
                        {effectiveAiBinding && (
                          <div className="rounded-lg border border-border bg-muted/30 px-4 py-3 text-sm">
                            <div className="font-medium text-foreground">Provider connection</div>
                            <div className="mt-1 text-muted-foreground">
                              {nativeCustomRunner ? "Codex · Paperclip Runner" : getAdapterDisplay(brandType).label}
                              {selectedAiConnection ? ` · ${selectedAiConnection.name}` : " · Selected connection"}
                            </div>
                          </div>
                        )}
                          <h3 className="text-sm font-semibold">Environment</h3>
                          <select
                            aria-label="Environment"
                            className={controlClass}
                            value={environmentOverride}
                            disabled={forced.forced}
                            onChange={(event) => {
                              setEnvironmentOverride(event.target.value);
                              setConnection(null);
                              resetTest();
                              if (connectionAdapter) setScreen("connect");
                            }}
                          >
                            <option value="">
                              Default: {environmentLabel}
                            </option>
                            {(envs.data ?? [])
                              .filter((env) => env.status === "active" && (!managedOnly || env.driver !== "local"))
                              .map((env) => (
                                <option key={env.id} value={env.id}>
                                  {environmentDisplayLabel(env)}
                                </option>
                              ))}
                          </select>
                        </section>
                      )}
                    </fieldset>
                    <RuntimeTestCard
                      variant={isDot ? "prerequisites" : "connection"}
                      state={testState}
                      result={result}
                      error={error}
                      disabled={!ready || busy || Boolean(connectionAdapter && !connection)}
                      onTest={() => void runTest()}
                    />
                    {error && testState !== "fail" && (
                      <p role="alert" className="text-sm text-destructive">
                        {error}
                      </p>
                    )}
                    <div className="flex justify-between border-t border-border py-5">
                      {connectionAdapter ? (
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={busy}
                          onClick={editConnection}
                        >
                          <ArrowLeft className="size-4" />
                          Connection
                        </Button>
                      ) : (
                        <span />
                      )}
                      {connectionAdapter && !connection ? <Button
                        type="button"
                        disabled={!ready || busy}
                        onClick={() => setScreen("connect")}
                      >
                        Connect model
                        <ArrowRight className="size-4" />
                      </Button> : <Button
                        type="submit"
                        disabled={
                          !ready ||
                          busy ||
                           testState === "fail" ||
                           nameConflict ||
                          Boolean(connectionAdapter && !connection)
                        }
                      >
                        {saving ? "Creating…" : "Finish setup"}
                        <Check className="size-4" />
                      </Button>}
                    </div>
                  </form>
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
        <AlertDialog open={duplicateProfileConfirmationOpen} onOpenChange={setDuplicateProfileConfirmationOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Create another agent with this Profile?</AlertDialogTitle>
              <AlertDialogDescription>
                This copies revision {selectedRoleProfile?.revision.number} of {selectedRoleProfile?.name} into a separate agent. Later Profile changes will not change either agent.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={(event) => { event.preventDefault(); setDuplicateProfileConfirmationOpen(false); void finish(true); }}>
                Create duplicate agent
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </MotionConfig>
  );
}
