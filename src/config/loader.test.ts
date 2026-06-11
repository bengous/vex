/**
 * Tests for config loading - project root resolution and profile loading.
 */

import type { CodexProfile } from "../providers/codex-cli/schema.js";
import type { VexConfig } from "./schema.js";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { Effect, Exit } from "effect";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_PROFILES } from "../providers/codex-cli/schema.js";
import { runEffect } from "../testing/effect-helpers.js";
import { findProjectRoot, loadCodexProfile } from "./loader.js";

// ═══════════════════════════════════════════════════════════════════════════
// findProjectRoot
// ═══════════════════════════════════════════════════════════════════════════

describe("findProjectRoot", () => {
  let projectDir: string;
  let nestedDir: string;
  let markerlessDir: string;

  beforeAll(() => {
    projectDir = mkdtempSync(join(tmpdir(), "loader-root-"));
    writeFileSync(join(projectDir, "package.json"), "{}");
    nestedDir = join(projectDir, "src", "deeply", "nested");
    mkdirSync(nestedDir, { recursive: true });

    markerlessDir = mkdtempSync(join(tmpdir(), "loader-no-marker-"));
  });

  afterAll(async () => {
    await rm(projectDir, { recursive: true });
    await rm(markerlessDir, { recursive: true });
  });

  it("finds package.json in the start directory itself", async () => {
    const result = await runEffect(findProjectRoot(projectDir));

    expect(result).toBe(projectDir);
  });

  it("walks up the directory tree to find package.json several levels above", async () => {
    const result = await runEffect(findProjectRoot(nestedDir));

    expect(result).toBe(projectDir);
  });

  it("falls back to the start directory when no marker exists anywhere", async () => {
    // tmpdir ancestors (/tmp, /) have no package.json on this system
    const result = await runEffect(findProjectRoot(markerlessDir));

    expect(result).toBe(markerlessDir);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Test Helpers
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Create a VexConfig with user-defined codex profiles.
 */
const createConfig = (profiles: Record<string, CodexProfile>): VexConfig => ({
  outputDir: "test-output",
  providers: { codex: profiles },
});

/**
 * Sample user-defined profile for testing.
 */
const customProfile: CodexProfile = {
  sandbox: "workspace-write",
  approval: "on-failure",
  webSearch: "live",
  mcpServers: {},
};

// ═══════════════════════════════════════════════════════════════════════════
// Built-in Profile Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("loadCodexProfile", () => {
  describe("built-in profiles", () => {
    it('loads built-in "fast" profile', async () => {
      const result = await Effect.runPromise(loadCodexProfile("fast"));

      expect(result).toEqual(BUILTIN_PROFILES.fast);
      expect(result.approval).toBe("never");
      expect(result.sandbox).toBe("workspace-write");
    });

    it('loads built-in "minimal" profile', async () => {
      const result = await Effect.runPromise(loadCodexProfile("minimal"));

      expect(result).toEqual(BUILTIN_PROFILES.minimal);
      expect(result.approval).toBe("on-request");
      expect(result.sandbox).toBe("read-only");
    });

    it('loads built-in "safe" profile', async () => {
      const result = await Effect.runPromise(loadCodexProfile("safe"));

      expect(result).toEqual(BUILTIN_PROFILES.safe);
      expect(result.approval).toBe("untrusted");
      expect(result.webSearch).toBe("cached");
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // User-Defined Profile Tests
  // ═══════════════════════════════════════════════════════════════════════════

  describe("user-defined profiles", () => {
    it("loads user-defined profile from config", async () => {
      const config = createConfig({ custom: customProfile });

      const result = await Effect.runPromise(loadCodexProfile("custom", config));

      expect(result).toEqual(customProfile);
      expect(result.sandbox).toBe("workspace-write");
      expect(result.approval).toBe("on-failure");
      expect(result.webSearch).toBe("live");
    });

    it("loads user profile when no built-in matches", async () => {
      const myProfile: CodexProfile = {
        sandbox: "danger-full-access",
        approval: "untrusted",
        webSearch: "disabled",
        mcpServers: {},
      };
      const config = createConfig({ "my-custom-profile": myProfile });

      const result = await Effect.runPromise(loadCodexProfile("my-custom-profile", config));

      expect(result).toEqual(myProfile);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // Precedence Tests
  // ═══════════════════════════════════════════════════════════════════════════

  describe("precedence", () => {
    it("built-in profile takes precedence over user-defined with same name", async () => {
      // User defines a profile named "fast" with different settings
      const userFast: CodexProfile = {
        sandbox: "read-only", // Different from built-in (workspace-write)
        approval: "untrusted", // Different from built-in (never)
        webSearch: "live", // Different from built-in (disabled)
        mcpServers: {},
      };
      const config = createConfig({ fast: userFast });

      const result = await Effect.runPromise(loadCodexProfile("fast", config));

      // Built-in should win - user profile is silently ignored
      expect(result).toEqual(BUILTIN_PROFILES.fast);
      expect(result.sandbox).toBe("workspace-write");
      expect(result.approval).toBe("never");
      expect(result.webSearch).toBe("disabled");
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // Error Cases
  // ═══════════════════════════════════════════════════════════════════════════

  describe("error cases", () => {
    it("fails for unknown profile when no config provided", async () => {
      const exit = await Effect.runPromiseExit(loadCodexProfile("nonexistent"));

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
        expect(exit.cause.error._tag).toBe("ConfigError");
        expect(exit.cause.error.kind).toBe("preset_not_found");
      }
    });

    it("fails for unknown profile even with config", async () => {
      const config = createConfig({ custom: customProfile });

      const exit = await Effect.runPromiseExit(loadCodexProfile("unknown-profile", config));

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
        expect(exit.cause.error._tag).toBe("ConfigError");
        expect(exit.cause.error.kind).toBe("preset_not_found");
      }
    });

    it("error message lists available profiles (built-in + user)", async () => {
      const config = createConfig({
        "my-profile": customProfile,
        "another-profile": customProfile,
      });

      const exit = await Effect.runPromiseExit(loadCodexProfile("nonexistent", config));

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit) && exit.cause._tag === "Fail") {
        const error = exit.cause.error;

        // availablePresets should include both built-in and user profiles
        expect(error.availablePresets).toBeDefined();
        expect(error.availablePresets).toContain("fast");
        expect(error.availablePresets).toContain("minimal");
        expect(error.availablePresets).toContain("safe");
        expect(error.availablePresets).toContain("my-profile");
        expect(error.availablePresets).toContain("another-profile");

        // Message should be informative
        expect(error.message).toContain("nonexistent");
        expect(error.message).toContain("Available");
      }
    });
  });
});
