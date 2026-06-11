/**
 * runLoop - THE public entry point for the feedback loop.
 *
 * Wires default adapters for every LoopPorts port and lets callers override
 * any subset (the audit ports pattern). This is the only file that imports
 * all adapters; the engine itself is pure orchestration over the ports.
 *
 * Provider execution environments (e.g. CodexEnv) are deliberately NOT set up
 * here: callers wrap runLoop with `withProviderExecution` themselves, matching
 * the documented per-invocation resource pattern.
 */

import type { ResolvedLoopRunOptions } from "./engine.js";
import type { LoopOptions, LoopPorts, LoopResult } from "./types.js";
import type { FileSystem } from "@effect/platform";
import { Effect } from "effect";
import { join } from "node:path";
import { generateSessionId } from "../pipeline/state.js";
import { createConsoleReporter } from "./adapters/console-reporter.js";
import { createDomTracerLocate } from "./adapters/dom-tracer-locate.js";
import { createFsPersist } from "./adapters/fs-persist.js";
import { createPipelineCapture } from "./adapters/pipeline-capture.js";
import { runEngine } from "./engine.js";
import { LoopError } from "./types.js";

const systemClock = { now: () => new Date().toISOString() };

const phase2FixStub: LoopPorts["fix"] = () =>
  Effect.fail(
    new LoopError({
      phase: "fix",
      detail:
        "Fix application is not implemented yet (Phase 2). Run with dryRun: true or inject a fix port via runLoop overrides.",
    }),
  );

const phase3ReviewStub: LoopPorts["review"] = () =>
  Effect.fail(
    new LoopError({
      phase: "review",
      detail:
        "Interactive review is not implemented yet (Phase 3). Run with interactive: false or inject a review port via runLoop overrides.",
    }),
  );

/**
 * Default port implementations for a loop run.
 * No disk I/O happens here - adapters create directories lazily.
 */
export function defaultPorts(resolved: ResolvedLoopRunOptions, sessionDir: string): LoopPorts {
  return {
    capture: createPipelineCapture(sessionDir, resolved),
    locate: createDomTracerLocate(),
    fix: phase2FixStub,
    review: phase3ReviewStub,
    persist: createFsPersist(sessionDir, resolved),
    onEvent: createConsoleReporter({ dryRun: resolved.dryRun }),
    clock: systemClock,
  };
}

/**
 * Run the feedback loop for a URL.
 *
 * The loop session directory is computed here as
 * `<outputDir>/loop-<sessionId>`; capture and persist adapters create it
 * lazily on first write.
 */
export function runLoop(
  options: LoopOptions,
  overrides: Partial<LoopPorts> = {},
): Effect.Effect<LoopResult, LoopError, FileSystem.FileSystem> {
  return Effect.suspend(() => {
    const resolved: ResolvedLoopRunOptions = { ...options, dryRun: options.dryRun ?? false };
    const sessionDir = join(resolved.outputDir, `loop-${generateSessionId()}`);
    const ports: LoopPorts = { ...defaultPorts(resolved, sessionDir), ...overrides };
    return runEngine(resolved, sessionDir, ports);
  });
}
