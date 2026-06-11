/**
 * CLI override resolution logic.
 *
 * Merges CLI arguments with preset values following the override rule:
 * CLI flag > preset value > default > error (if required)
 */

import type {
  DeviceSpec,
  FrameConfig,
  FoldOcclusionMode,
  FoldOcclusionSpec,
  FrameName,
  FrameStyle,
  FullPageScrollFixSpec,
  LoopPreset,
  PlaceholderMediaSpec,
  ProviderSpec,
  ScanPreset,
  VexConfig,
} from "../config/schema.js";
import type { FoldOcclusionOptions, SafariFrameOptions } from "../core/types.js";
import type { FileSystem } from "@effect/platform";
import { Effect, Option } from "effect";
import {
  ConfigError,
  getLoopPreset,
  getScanPreset,
  loadCodexProfile,
  loadConfigOptional,
} from "../config/loader.js";
import { getAllDeviceIds, lookupDevice } from "../core/devices.js";
import { BUILTIN_PROFILES } from "../providers/codex-cli/schema.js";
import { ProfileNotFoundError } from "../providers/shared/errors.js";
import { getProviderMetadata } from "../providers/shared/registry.js";

// ═══════════════════════════════════════════════════════════════════════════
// Resolved Options Types
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Fully resolved placeholder media options.
 *
 * Type hierarchy:
 * - PlaceholderMediaSpec (schema) = boolean | PlaceholderMediaConfig
 * - PlaceholderMediaConfig (schema) = { svgMinSize?, preserve? }
 * - ResolvedPlaceholderMedia (CLI) = { enabled: true, svgMinSize, preserve } | undefined
 * - PlaceholderMediaOptions (core) = { enabled: boolean, svgMinSize, preserve }
 *
 * ResolvedPlaceholderMedia is a subtype of core PlaceholderMediaOptions,
 * allowing direct pass-through to capture operations.
 */
export type ResolvedPlaceholderMedia = {
  readonly enabled: true;
  readonly svgMinSize: number;
  readonly preserve: readonly string[];
};

/**
 * Fully resolved full-page scroll fix options.
 *
 * Type hierarchy:
 * - FullPageScrollFixSpec (schema) = boolean | FullPageScrollFixConfig
 * - FullPageScrollFixConfig (schema) = { selectors?, settleMs?, preserveHorizontalOverflow? }
 * - ResolvedFullPageScrollFix (CLI) = { enabled: true, selectors, settleMs, preserveHorizontalOverflow } | undefined
 */
export type ResolvedFullPageScrollFix = {
  readonly enabled: true;
  readonly selectors: readonly string[];
  readonly settleMs: number;
  readonly preserveHorizontalOverflow: boolean;
};

export type ResolvedFoldOcclusion = FoldOcclusionOptions;

export type ResolvedScanMode = "analyze" | "capture-only";

/**
 * Fully resolved scan options ready for pipeline execution.
 */
export type ResolvedScanOptions = {
  readonly urls: readonly string[];
  readonly devices: readonly string[];
  readonly provider: string;
  readonly model: string | undefined;
  readonly reasoning: string | undefined;
  readonly profile: string;
  readonly mode: ResolvedScanMode;
  readonly full: boolean;
  readonly frame: SafariFrameOptions | undefined;
  readonly placeholderMedia: ResolvedPlaceholderMedia | undefined;
  readonly fullPageScrollFix: ResolvedFullPageScrollFix | undefined;
  readonly foldOcclusion: ResolvedFoldOcclusion | undefined;
  readonly outputDir: string;
};

/**
 * Fully resolved loop options ready for orchestrator execution.
 */
export type ResolvedLoopOptions = {
  readonly urls: readonly string[];
  readonly devices: readonly string[];
  readonly provider: string;
  readonly model: string | undefined;
  readonly profile: string;
  readonly maxIterations: number;
  readonly autoFix: "high" | "medium" | "none";
  readonly dryRun: boolean;
  readonly placeholderMedia: ResolvedPlaceholderMedia | undefined;
  readonly fullPageScrollFix: ResolvedFullPageScrollFix | undefined;
  readonly outputDir: string;
  readonly projectRoot: string;
};

/**
 * Preset fields shared between ScanPreset and LoopPreset.
 */
export type CommonPresetFields = {
  readonly urls?: readonly string[] | undefined;
  readonly devices?: DeviceSpec | undefined;
  readonly provider?: ProviderSpec | undefined;
  readonly placeholderMedia?: PlaceholderMediaSpec | undefined;
  readonly fullPageScrollFix?: FullPageScrollFixSpec | undefined;
  readonly foldOcclusion?: FoldOcclusionSpec | undefined;
};

/**
 * Resolved options shared between scan and loop.
 */
export type ResolvedCommonOptions = {
  readonly urls: readonly string[];
  readonly devices: readonly string[];
  readonly provider: string;
  readonly model: string | undefined;
  readonly reasoning: string | undefined;
  readonly profile: string;
  readonly placeholderMedia: ResolvedPlaceholderMedia | undefined;
  readonly fullPageScrollFix: ResolvedFullPageScrollFix | undefined;
  readonly foldOcclusion: ResolvedFoldOcclusion | undefined;
  readonly outputDir: string;
};

// ═══════════════════════════════════════════════════════════════════════════
// CLI Args Types (from @effect/cli parsing)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * CLI args shared between scan and loop commands.
 */
export type CommonCliArgs = {
  readonly url: Option.Option<string>;
  readonly preset: Option.Option<string>;
  readonly device: Option.Option<string>;
  readonly provider: Option.Option<string>;
  readonly model: Option.Option<string>;
  readonly providerProfile: Option.Option<string>;
  readonly placeholderMedia: boolean;
  readonly output: Option.Option<string>;
};

/**
 * Raw CLI args for scan command.
 */
export type ScanCliArgs = {
  readonly reasoning: Option.Option<string>;
  readonly full: boolean;
  readonly frame: Option.Option<FrameName>;
  readonly frameStyle: Option.Option<FrameStyle>;
  readonly foldOcclusion: Option.Option<FoldOcclusionMode>;
} & CommonCliArgs;

/**
 * Raw CLI args for loop command.
 */
export type LoopCliArgs = {
  readonly maxIterations: Option.Option<number>;
  readonly autoFix: Option.Option<string>;
  readonly dryRun: boolean;
  readonly project: string;
} & CommonCliArgs;

// ═══════════════════════════════════════════════════════════════════════════
// Defaults
// ═══════════════════════════════════════════════════════════════════════════

const DEFAULTS = {
  devices: ["desktop-1920"] as readonly string[],
  provider: "ollama",
  profile: "minimal",
  mode: "analyze" as ResolvedScanMode,
  full: false,
  maxIterations: 5,
  autoFix: "high" as const,
  dryRun: false,
  placeholderMedia: {
    svgMinSize: 100,
    preserve: [] as readonly string[],
  },
  fullPageScrollFix: {
    selectors: ["#page-scroll-container"] as readonly string[],
    settleMs: 500,
    preserveHorizontalOverflow: false,
  },
  foldOcclusion: {
    mode: "auto" as const,
    minHeight: 24,
  },
};

/**
 * Normalize placeholder media spec to resolved format.
 *
 * - false / undefined → undefined (disabled)
 * - true → defaults
 * - object → merge with defaults
 */
function normalizePlaceholderMedia(
  cliEnabled: boolean,
  presetSpec: PlaceholderMediaSpec | undefined,
): ResolvedPlaceholderMedia | undefined {
  // CLI flag takes precedence
  if (cliEnabled) {
    // CLI is just a boolean, use defaults
    return { enabled: true, ...DEFAULTS.placeholderMedia };
  }

  // Preset not set
  if (presetSpec === undefined || presetSpec === false) {
    return undefined;
  }

  // Preset is true (use defaults)
  if (presetSpec === true) {
    return { enabled: true, ...DEFAULTS.placeholderMedia };
  }

  // Preset is object, merge with defaults
  return {
    enabled: true,
    svgMinSize: presetSpec.svgMinSize ?? DEFAULTS.placeholderMedia.svgMinSize,
    preserve: presetSpec.preserve ?? DEFAULTS.placeholderMedia.preserve,
  };
}

/**
 * Normalize full-page scroll fix spec to resolved format.
 *
 * - false / undefined → undefined (disabled)
 * - true → defaults
 * - object → merge with defaults
 */
function normalizeFullPageScrollFix(
  presetSpec: FullPageScrollFixSpec | undefined,
): ResolvedFullPageScrollFix | undefined {
  if (presetSpec === undefined || presetSpec === false) {
    return undefined;
  }

  if (presetSpec === true) {
    return { enabled: true, ...DEFAULTS.fullPageScrollFix };
  }

  return {
    enabled: true,
    selectors: presetSpec.selectors ?? DEFAULTS.fullPageScrollFix.selectors,
    settleMs: presetSpec.settleMs ?? DEFAULTS.fullPageScrollFix.settleMs,
    preserveHorizontalOverflow:
      presetSpec.preserveHorizontalOverflow ??
      DEFAULTS.fullPageScrollFix.preserveHorizontalOverflow,
  };
}

function normalizeFrame(
  cliFrame: Option.Option<"safari-ios">,
  cliFrameStyle: Option.Option<"singleshot">,
  presetFrame: FrameConfig | undefined,
): SafariFrameOptions | undefined {
  const name = Option.isSome(cliFrame) ? cliFrame.value : presetFrame?.name;
  if (name === undefined) {
    return undefined;
  }

  const style = Option.isSome(cliFrameStyle)
    ? cliFrameStyle.value
    : (presetFrame?.style ?? "singleshot");

  return { name, style };
}

function normalizeFoldOcclusion(
  cliMode: Option.Option<FoldOcclusionMode>,
  presetSpec: FoldOcclusionSpec | undefined,
): ResolvedFoldOcclusion | undefined {
  if (Option.isSome(cliMode)) {
    return {
      enabled: true,
      mode: cliMode.value,
      minHeight: DEFAULTS.foldOcclusion.minHeight,
    };
  }

  if (presetSpec === undefined || presetSpec === false) {
    return undefined;
  }

  if (presetSpec === true) {
    return { enabled: true, ...DEFAULTS.foldOcclusion };
  }

  if (typeof presetSpec === "string") {
    return {
      enabled: true,
      mode: presetSpec,
      minHeight: DEFAULTS.foldOcclusion.minHeight,
    };
  }

  return {
    enabled: true,
    mode: presetSpec.mode ?? DEFAULTS.foldOcclusion.mode,
    minHeight: presetSpec.minHeight ?? DEFAULTS.foldOcclusion.minHeight,
    ...(presetSpec.sampleScrolls !== undefined ? { sampleScrolls: presetSpec.sampleScrolls } : {}),
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// Profile Resolution
// ═══════════════════════════════════════════════════════════════════════════

/** Maps provider names to their profile prefix */
const PROVIDER_TO_PROFILE_PREFIX: Record<string, string> = {
  "codex-cli": "codex",
  "claude-cli": "claude",
  "gemini-cli": "gemini",
  ollama: "ollama",
};

/**
 * Parse "provider:profile" string into tuple.
 */
function parseProviderProfile(
  input: string,
): Effect.Effect<[provider: string, profile: string], ConfigError> {
  const idx = input.indexOf(":");
  if (idx === -1) {
    return Effect.fail(
      new ConfigError({
        kind: "invalid_schema",
        message: `Invalid profile format '${input}'. Expected 'provider:profile' (e.g., codex:fast).`,
      }),
    );
  }
  return Effect.succeed([input.slice(0, idx), input.slice(idx + 1)]);
}

// ═══════════════════════════════════════════════════════════════════════════
// Helper Functions
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Normalize device spec to array.
 */
function normalizeDevices(spec: DeviceSpec | undefined): readonly string[] | undefined {
  if (spec === undefined) {
    return undefined;
  }
  if (typeof spec === "string") {
    return [spec];
  }
  return spec;
}

function hasReasoning(args: CommonCliArgs): args is ScanCliArgs {
  return "reasoning" in args;
}

function isAutoFixThreshold(value: string): value is ResolvedLoopOptions["autoFix"] {
  return value === "high" || value === "medium" || value === "none";
}

/**
 * Validate that resolved device IDs exist in runtime registry.
 * This catches config/schema drift and enforces explicit device IDs only.
 */
function validateResolvedDevices(devices: readonly string[]): Effect.Effect<void, ConfigError> {
  const unknown = devices.filter((device) => lookupDevice(device) === undefined);
  if (unknown.length === 0) {
    return Effect.void;
  }

  const valid = getAllDeviceIds().join(", ");
  return Effect.fail(
    new ConfigError({
      kind: "invalid_schema",
      message: `Unknown device preset(s): ${unknown.join(", ")}.
Use explicit device IDs (e.g., iphone-se-2016 or iphone-se-2022).
Valid devices: ${valid}`,
    }),
  );
}

/**
 * Extract provider name and model from ProviderSpec.
 */
function extractProviderInfo(spec: ProviderSpec | undefined): {
  provider?: string;
  model?: string;
  reasoning?: string;
} {
  if (spec === undefined) {
    return {};
  }
  return {
    provider: spec.name,
    ...(spec.model !== undefined ? { model: spec.model } : {}),
    ...("reasoning" in spec && spec.reasoning !== undefined ? { reasoning: spec.reasoning } : {}),
  };
}

/**
 * Get output directory from multiple sources.
 * Priority: CLI --output > VEX_OUTPUT_DIR env > config outputDir
 */
function resolveOutputDir(
  cliOutput: Option.Option<string>,
  config: VexConfig | undefined,
): Effect.Effect<string, ConfigError> {
  if (Option.isSome(cliOutput)) {
    return Effect.succeed(cliOutput.value);
  }

  const envDir = process.env["VEX_OUTPUT_DIR"];
  if (envDir !== undefined && envDir.length > 0) {
    return Effect.succeed(envDir);
  }

  if (config?.outputDir !== undefined && config.outputDir.length > 0) {
    return Effect.succeed(config.outputDir);
  }

  return Effect.fail(
    new ConfigError({
      kind: "missing_required",
      message: `Output directory required.
Use --output flag, set VEX_OUTPUT_DIR env var, or create vex.config.ts`,
    }),
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// Common Resolution
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Resolve options shared between scan and loop commands.
 *
 * Callers load config and preset themselves (type-specific), then delegate
 * URL, device, provider, model, profile, placeholder, scrollfix, and
 * output resolution to this function.
 */
export function resolveCommonOptions(
  cliArgs: CommonCliArgs,
  preset?: CommonPresetFields,
  config?: VexConfig,
  presetName?: string,
): Effect.Effect<ResolvedCommonOptions, ConfigError | ProfileNotFoundError> {
  return Effect.gen(function* () {
    // Resolve URLs: CLI > preset > error
    let urls: readonly string[];
    if (Option.isSome(cliArgs.url)) {
      urls = [cliArgs.url.value];
    } else if (preset?.urls !== undefined && preset.urls.length > 0) {
      urls = preset.urls;
    } else {
      const presetInfo =
        presetName !== undefined && presetName.length > 0
          ? ` Preset '${presetName}' has no 'urls' field.`
          : "";
      return yield* new ConfigError({
        kind: "missing_required",
        message: `URL required.${presetInfo}
Either provide a URL argument or add 'urls' field to the preset.`,
      });
    }

    // Resolve devices: CLI > preset > default
    const presetProviderInfo = extractProviderInfo(preset?.provider);
    const presetDevices = normalizeDevices(preset?.devices);
    const devices = Option.isSome(cliArgs.device)
      ? [cliArgs.device.value]
      : (presetDevices ?? DEFAULTS.devices);
    yield* validateResolvedDevices(devices);

    // Resolve provider: CLI > preset > default
    const provider = Option.isSome(cliArgs.provider)
      ? cliArgs.provider.value
      : (presetProviderInfo.provider ?? DEFAULTS.provider);

    // The preset provider block (model/reasoning/profile) is a unit: if the CLI
    // overrides the provider, the preset's provider-specific fields don't apply.
    const presetProviderApplies =
      presetProviderInfo.provider === undefined || presetProviderInfo.provider === provider;
    const applicablePreset = presetProviderApplies ? presetProviderInfo : {};

    // Resolve model: CLI > preset > undefined
    const model = Option.isSome(cliArgs.model) ? cliArgs.model.value : applicablePreset.model;

    // Resolve reasoning: CLI > preset > undefined (scan-only, absent for loop)
    const cliReasoning = hasReasoning(cliArgs) ? cliArgs.reasoning : undefined;
    const reasoning =
      cliReasoning !== undefined && Option.isSome(cliReasoning)
        ? cliReasoning.value
        : applicablePreset.reasoning;

    // Resolve profile: CLI > preset.provider.profile > 'minimal'
    let profile = DEFAULTS.profile;
    if (
      presetProviderApplies &&
      preset?.provider !== undefined &&
      typeof preset.provider === "object" &&
      "profile" in preset.provider
    ) {
      profile = preset.provider.profile ?? profile;
    }

    // CLI override with validation
    if (Option.isSome(cliArgs.providerProfile)) {
      const [profileProvider, profileName] = yield* parseProviderProfile(
        cliArgs.providerProfile.value,
      );
      const expectedPrefix = PROVIDER_TO_PROFILE_PREFIX[provider];

      if (expectedPrefix === undefined || profileProvider !== expectedPrefix) {
        return yield* new ConfigError({
          kind: "invalid_schema",
          message: `Profile '${profileProvider}:${profileName}' doesn't match provider '${provider}'.
Expected: ${expectedPrefix ?? "unknown"}:${profileName}`,
        });
      }
      profile = profileName;

      // Validate profile exists for codex-cli
      if (provider === "codex-cli") {
        yield* loadCodexProfile(profile, config).pipe(
          Effect.mapError(() => {
            const builtinNames = Object.keys(BUILTIN_PROFILES);
            const userNames = Object.keys(config?.providers?.codex ?? {});
            return new ProfileNotFoundError({
              profileName: profile,
              availableProfiles: [...builtinNames, ...userNames],
            });
          }),
        );
      }
    }

    // Validate model against knownModels
    if (model !== undefined && model.length > 0) {
      const providerMeta = getProviderMetadata(provider);
      if (
        providerMeta?.knownModels !== undefined &&
        providerMeta.knownModels.length > 0 &&
        !providerMeta.knownModels.includes(model)
      ) {
        return yield* new ConfigError({
          kind: "invalid_schema",
          message: `Model '${model}' not in known models for '${provider}'.
Known: ${providerMeta.knownModels.join(", ")}`,
        });
      }
    }

    const placeholderMedia = normalizePlaceholderMedia(
      cliArgs.placeholderMedia,
      preset?.placeholderMedia,
    );
    const fullPageScrollFix = normalizeFullPageScrollFix(preset?.fullPageScrollFix);
    const foldOcclusion = hasReasoning(cliArgs)
      ? normalizeFoldOcclusion(cliArgs.foldOcclusion, preset?.foldOcclusion)
      : undefined;
    const outputDir = yield* resolveOutputDir(cliArgs.output, config);

    return {
      urls,
      devices,
      provider,
      model,
      reasoning,
      profile,
      placeholderMedia,
      fullPageScrollFix,
      foldOcclusion,
      outputDir,
    };
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// Scan Resolution
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Resolve scan options from CLI args and optional preset.
 */
export function resolveScanOptions(
  cliArgs: ScanCliArgs,
  projectRoot?: string,
): Effect.Effect<ResolvedScanOptions, ConfigError | ProfileNotFoundError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const config = yield* loadConfigOptional(projectRoot);

    let preset: ScanPreset | undefined;
    if (Option.isSome(cliArgs.preset)) {
      if (config === undefined) {
        return yield* new ConfigError({
          kind: "not_found",
          message: `Cannot use --preset: no vex.config.ts found.
Create a config file or remove the --preset flag.`,
        });
      }
      preset = yield* getScanPreset(config, cliArgs.preset.value);
    }

    const common = yield* resolveCommonOptions(
      cliArgs,
      preset,
      config,
      Option.getOrUndefined(cliArgs.preset),
    );

    const mode = preset?.mode ?? DEFAULTS.mode;
    const full = cliArgs.full || (preset?.full ?? DEFAULTS.full);
    const frame = normalizeFrame(cliArgs.frame, cliArgs.frameStyle, preset?.frame);

    return {
      ...common,
      mode,
      full,
      frame,
    };
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// Loop Resolution
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Resolve loop options from CLI args and optional preset.
 */
export function resolveLoopOptions(
  cliArgs: LoopCliArgs,
  projectRoot?: string,
): Effect.Effect<ResolvedLoopOptions, ConfigError | ProfileNotFoundError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const config = yield* loadConfigOptional(projectRoot);

    let preset: LoopPreset | undefined;
    if (Option.isSome(cliArgs.preset)) {
      if (config === undefined) {
        return yield* new ConfigError({
          kind: "not_found",
          message: `Cannot use --preset: no vex.config.ts found.
Create a config file or remove the --preset flag.`,
        });
      }
      preset = yield* getLoopPreset(config, cliArgs.preset.value);
    }

    const {
      reasoning: _reasoning,
      foldOcclusion: _foldOcclusion,
      ...commonBase
    } = yield* resolveCommonOptions(cliArgs, preset, config, Option.getOrUndefined(cliArgs.preset));

    const maxIterations = Option.isSome(cliArgs.maxIterations)
      ? cliArgs.maxIterations.value
      : (preset?.maxIterations ?? DEFAULTS.maxIterations);

    const autoFixCandidate = Option.isSome(cliArgs.autoFix)
      ? cliArgs.autoFix.value
      : (preset?.autoFix ?? DEFAULTS.autoFix);
    if (!isAutoFixThreshold(autoFixCandidate)) {
      return yield* new ConfigError({
        kind: "invalid_schema",
        message: `Invalid auto-fix threshold '${autoFixCandidate}'. Expected high, medium, or none.`,
      });
    }
    const autoFix = autoFixCandidate;

    const dryRun = cliArgs.dryRun || (preset?.dryRun ?? DEFAULTS.dryRun);

    return {
      ...commonBase,
      maxIterations,
      autoFix,
      dryRun,
      projectRoot: cliArgs.project,
    };
  });
}
