import { afterEach, describe, expect, it } from "vitest";
import {
  aiProviderRoutingSchema,
  getAiGatewayInsecureHttpHosts,
  isAiGatewayHttpAllowed,
  parseAiGatewayInsecureHttpHosts,
  setAiGatewayInsecureHttpHosts,
} from "./ai-provider-routing.js";

const gateway = (baseUrl: string) =>
  aiProviderRoutingSchema.safeParse({ kind: "gateway", protocol: "responses", auth: "bearer", baseUrl, models: [] });

describe("AI gateway plain-HTTP allowlist", () => {
  afterEach(() => setAiGatewayInsecureHttpHosts([]));

  it("parses comma-separated hosts case-insensitively and drops blanks", () => {
    expect([...parseAiGatewayInsecureHttpHosts(" GW.test , ,gw2.test:4000 ")]).toEqual(["gw.test", "gw2.test:4000"]);
  });

  it("keeps HTTPS and loopback HTTP valid without an allowlist", () => {
    expect(gateway("https://gateway.example.com/v1").success).toBe(true);
    expect(gateway("http://localhost:4000/v1").success).toBe(true);
  });

  it("rejects non-loopback HTTP by default", () => {
    expect(gateway("http://sit-llmgateway-api.test:4000/v1").success).toBe(false);
  });

  it("accepts allowlisted hosts by hostname or host:port", () => {
    setAiGatewayInsecureHttpHosts("sit-llmgateway-api.test");
    expect(gateway("http://sit-llmgateway-api.test:4000/v1").success).toBe(true);
    setAiGatewayInsecureHttpHosts(["other.test:8080"]);
    expect(isAiGatewayHttpAllowed(new URL("http://other.test:8080/v1"))).toBe(true);
    expect(isAiGatewayHttpAllowed(new URL("http://other.test:9090/v1"))).toBe(false);
    expect(getAiGatewayInsecureHttpHosts()).toEqual(["other.test:8080"]);
  });

  it("still rejects credentials in the URL and keeps local endpoints loopback-only", () => {
    setAiGatewayInsecureHttpHosts("gw.test");
    expect(gateway("http://user:pw@gw.test/v1").success).toBe(false);
    expect(
      aiProviderRoutingSchema.safeParse({ kind: "local", protocol: "chat", auth: "none", baseUrl: "http://gw.test/v1", models: [] }).success,
    ).toBe(false);
  });
});
