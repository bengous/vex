/**
 * Tests for the CLI provider factory.
 *
 * Uses a fake provider backed by `bash -c 'echo $CODEX_HOME'` to observe the
 * environment the factory passes to the subprocess.
 */

import type { CliProviderConfig } from "./cli-factory.js";
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { runEffect } from "../../testing/effect-helpers.js";
import { CodexEnv } from "../codex-cli/environment.js";
import { createCliProviderLayer } from "./cli-factory.js";
import { VisionProvider } from "./service.js";

const echoCodexHomeConfig: CliProviderConfig = {
  name: "echo-test",
  displayName: "Echo Test",
  command: "bash",
  timeoutMs: 5000,
  // oxlint-disable-next-line no-template-curly-in-string -- bash parameter expansion, not a JS template
  buildArgs: () => ["-c", 'echo "CODEX_HOME=${CODEX_HOME:-unset}"'],
};

function analyzeWithLayer() {
  const layer = createCliProviderLayer(echoCodexHomeConfig);
  const program = Effect.gen(function* () {
    const provider = yield* VisionProvider;
    return yield* provider.analyze([], "prompt", {});
  });
  // @effect-diagnostics-next-line strictEffectProvide:off
  return program.pipe(Effect.provide(layer));
}

describe("createCliProviderLayer environment", () => {
  test("passes no CODEX_HOME when CodexEnv is absent", async () => {
    const result = await runEffect(analyzeWithLayer());

    expect(result.response).toBe("CODEX_HOME=unset");
  });

  test("passes CODEX_HOME from CodexEnv when provided", async () => {
    const fakeEnv = {
      codexHome: "/tmp/fake-codex-home",
      profile: {
        sandbox: "read-only",
        approval: "never",
        webSearch: "disabled",
        mcpServers: {},
      },
    } as const;

    const result = await runEffect(
      analyzeWithLayer().pipe(Effect.provideService(CodexEnv, fakeEnv)),
    );

    expect(result.response).toBe("CODEX_HOME=/tmp/fake-codex-home");
  });
});
