/**
 * loop command - Run iterative improvement loop on a URL.
 *
 * Usage: vex loop <url> [options]
 *
 * Thin wrapper: resolve options, map them to LoopOptions (Phase-1 forcing),
 * and run the loop inside the provider execution environment. All loop
 * wiring lives behind runLoop (src/loop/run.ts).
 */

import type { LoopOptions } from "../../loop/types.js";
import type { LoopCliArgs, ResolvedLoopOptions } from "../resolve.js";
import { Args, Command } from "@effect/cli";
import { Effect } from "effect";
import { Url } from "../../config/schema.js";
import { getAllDeviceIds, listDevices, lookupDevice } from "../../core/devices.js";
import { runLoop } from "../../loop/run.js";
import { LoopError } from "../../loop/types.js";
import { withProviderExecution } from "../../providers/shared/profile-execution.js";
import {
  autoFixOption,
  deviceOption,
  dryRunOption,
  interactiveOption,
  listDevicesOption,
  maxIterationsOption,
  modelOption,
  outputOption,
  placeholderMediaOption,
  presetOption,
  projectOption,
  providerOption,
  providerProfileOption,
} from "../options.js";
import { resolveLoopOptions } from "../resolve.js";

const urlArg = Args.text({ name: "url" }).pipe(Args.withSchema(Url), Args.optional);

function toLoopOptions(resolved: ResolvedLoopOptions): Effect.Effect<LoopOptions, LoopError> {
  const device = lookupDevice(resolved.devices[0]!);
  if (device === undefined) {
    return Effect.fail(
      new LoopError({
        phase: "capture",
        detail: `Unknown device: ${resolved.devices[0]}.
Use explicit device IDs (e.g., iphone-se-2016 or iphone-se-2022).
Valid devices: ${getAllDeviceIds().join(", ")}`,
      }),
    );
  }

  return Effect.succeed({
    url: resolved.urls[0]!,
    maxIterations: resolved.maxIterations,
    interactive: false, // Phase 1: review port not implemented yet
    autoFixThreshold: resolved.autoFix,
    viewports: [device.preset.viewport],
    provider: resolved.provider,
    ...(resolved.model !== undefined ? { model: resolved.model } : {}),
    outputDir: resolved.outputDir,
    projectRoot: resolved.projectRoot,
    dryRun: true, // Phase 1: fix port not implemented yet
    ...(resolved.placeholderMedia !== undefined
      ? { placeholderMedia: resolved.placeholderMedia }
      : {}),
    ...(resolved.fullPageScrollFix !== undefined
      ? { fullPageScrollFix: resolved.fullPageScrollFix }
      : {}),
  });
}

export const loopCommand = Command.make(
  "loop",
  {
    url: urlArg,
    preset: presetOption,
    device: deviceOption,
    provider: providerOption,
    model: modelOption,
    providerProfile: providerProfileOption,
    maxIterations: maxIterationsOption,
    autoFix: autoFixOption,
    project: projectOption,
    dryRun: dryRunOption,
    placeholderMedia: placeholderMediaOption,
    output: outputOption,
    listDevices: listDevicesOption,
    interactive: interactiveOption,
  },
  (args) =>
    Effect.gen(function* () {
      if (args.listDevices) {
        listDevices();
        return;
      }

      const cliArgs: LoopCliArgs = {
        url: args.url,
        preset: args.preset,
        device: args.device,
        provider: args.provider,
        model: args.model,
        providerProfile: args.providerProfile,
        maxIterations: args.maxIterations,
        autoFix: args.autoFix,
        dryRun: args.dryRun,
        placeholderMedia: args.placeholderMedia,
        output: args.output,
        project: args.project,
      };

      const resolved = yield* resolveLoopOptions(cliArgs);
      const loopOptions = yield* toLoopOptions(resolved);

      if (args.interactive) {
        console.log("(--interactive flag ignored until Phase 2)");
      }
      if (!args.dryRun) {
        console.log("(--dry-run=false ignored until Phase 3)");
      }

      yield* withProviderExecution(
        { provider: resolved.provider, profile: resolved.profile },
        runLoop(loopOptions),
      ).pipe(
        Effect.tapError((err) =>
          Effect.sync(() => {
            if (err instanceof LoopError) {
              console.error(`\nLoop failed at ${err.phase}: ${err.message}`);
            } else {
              console.error("\nLoop failed:", err);
            }
          }),
        ),
      );
    }),
).pipe(Command.withDescription("Run iterative improvement loop on a URL"));
