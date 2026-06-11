/**
 * Default persist adapter: writes iterations.json (compact summary) and
 * state.json (full loop state) into the loop session directory.
 *
 * Persistence is a real port that can fail the loop (fail-fast), not a
 * fire-and-forget event handler. The directory is created lazily here so
 * runLoop itself performs no disk I/O.
 */

import type { LoopResult } from "../types.js";
import type { LoopPorts } from "../types.js";
import { FileSystem } from "@effect/platform";
import { Effect } from "effect";
import { join } from "node:path";
import { LoopError } from "../types.js";

export type FsPersistConfig = {
  readonly url: string;
  readonly dryRun: boolean;
  readonly interactive: boolean;
};

/**
 * Rollout phase implied by the options: 1 = dry-run only, 2 = real fixes,
 * 3 = interactive review.
 */
function derivePhase(config: FsPersistConfig): 1 | 2 | 3 {
  if (config.interactive) {
    return 3;
  }
  return config.dryRun ? 1 : 2;
}

function buildIterationsFile(result: LoopResult, config: FsPersistConfig, sessionDir: string) {
  return {
    sessionId: sessionDir.split("/").pop(),
    url: config.url,
    startedAt: result.startedAt,
    completedAt: result.completedAt,
    status: result.status,
    phase: derivePhase(config),
    dryRun: config.dryRun,
    summary: {
      initialIssueCount: result.initialIssueCount,
      finalIssueCount: result.finalIssueCount,
      totalIterations: result.iterations,
      totalFixesApplied: result.totalFixesApplied,
    },
    iterations: result.iterationHistory.map((iter) => ({
      number: iter.number,
      startedAt: iter.startedAt,
      completedAt: iter.completedAt,
      captureDir: iter.captureDir,
      issueCount: iter.issuesFound.length,
      fixCount: iter.fixesApplied.length,
      verification:
        iter.verification !== undefined
          ? {
              verdict: iter.verification.verdict,
              resolved: iter.verification.resolved.length,
              introduced: iter.verification.introduced.length,
              unchanged: iter.verification.unchanged.length,
            }
          : undefined,
    })),
  };
}

function buildStateFile(result: LoopResult, config: FsPersistConfig) {
  return {
    type: "vex-loop",
    phase: derivePhase(config),
    url: config.url,
    startedAt: result.startedAt,
    completedAt: result.completedAt,
    status: result.status,
    iterationHistory: result.iterationHistory,
  };
}

/**
 * Create the default persist port writing into `sessionDir`.
 */
export function createFsPersist(sessionDir: string, config: FsPersistConfig): LoopPorts["persist"] {
  return (result) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      yield* fs.makeDirectory(sessionDir, { recursive: true });
      yield* fs.writeFileString(
        join(sessionDir, "iterations.json"),
        JSON.stringify(buildIterationsFile(result, config, sessionDir), null, 2),
      );
      yield* fs.writeFileString(
        join(sessionDir, "state.json"),
        JSON.stringify(buildStateFile(result, config), null, 2),
      );
    }).pipe(
      Effect.mapError(
        (e) =>
          new LoopError({
            phase: "persist",
            detail: `Failed to persist loop session: ${e.message}`,
            cause: e,
          }),
      ),
    );
}
