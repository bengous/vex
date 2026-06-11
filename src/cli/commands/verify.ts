/**
 * verify command - Compare iterations in a session and show verification.
 *
 * Usage: vex verify <session> [options]
 *
 * Migrated to @effect/cli with Effect Schema validation.
 */

import type { Issue } from "../../core/types.js";
import { Args, Command } from "@effect/cli";
import { Effect, Option, Schema as S } from "effect";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeJson, encodeJson } from "../../core/json.js";
import { IssueArray } from "../../core/schema.js";
import { compareIssueSets } from "../../loop/verify.js";
import { decodePipelineState } from "../../pipeline/schema.js";
import { baselineOption, currentOption, jsonOption } from "../options.js";

// ═══════════════════════════════════════════════════════════════════════════
// Session Argument
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Session directory positional argument.
 */
const sessionArg = Args.directory({ name: "session" });

// ═══════════════════════════════════════════════════════════════════════════
// Helper Functions
// ═══════════════════════════════════════════════════════════════════════════

function loadIterationIssues(sessionDir: string, iteration: number | "latest"): readonly Issue[] {
  const statePath = join(sessionDir, "state.json");
  if (!existsSync(statePath)) {
    throw new Error(`Session state not found: ${statePath}`);
  }

  const state = decodeJson(readFileSync(statePath, "utf-8"));
  const stateObject = asRecord(state);

  if (Array.isArray(stateObject["iterationHistory"])) {
    const iterationHistory = stateObject["iterationHistory"];
    const idx = iteration === "latest" ? iterationHistory.length - 1 : iteration;
    const iterState = asRecord(iterationHistory[idx]);

    if (Array.isArray(iterState["issuesFound"])) {
      return S.decodeUnknownSync(IssueArray)(iterState["issuesFound"]);
    }

    // Legacy loop sessions embedded the full pipeline state per iteration
    const pipelineState = iterState["pipelineState"];
    if (pipelineState !== undefined) {
      return decodePipelineState(pipelineState).issues;
    }

    throw new Error(`Iteration ${iteration} not found`);
  }

  // Otherwise use the main (scan) state
  return decodePipelineState(state).issues;
}

function asRecord(value: unknown): Record<string, unknown> {
  const schema = S.Record({ key: S.String, value: S.Unknown });
  return S.is(schema)(value) ? value : {};
}

// ═══════════════════════════════════════════════════════════════════════════
// Verify Command
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Verify command implementation.
 */
export const verifyCommand = Command.make(
  "verify",
  {
    session: sessionArg,
    baseline: baselineOption,
    current: currentOption,
    json: jsonOption,
  },
  (args) =>
    Effect.sync(() => {
      const sessionDir = args.session;

      if (!existsSync(sessionDir)) {
        console.error(`Session not found: ${sessionDir}`);
        return;
      }

      const baselineIteration = Option.getOrElse(args.baseline, () => 0);
      const currentIteration: number | "latest" = Option.getOrElse(
        args.current,
        () => "latest" as const,
      );

      console.log(`Verifying session ${sessionDir}`);
      console.log(`Baseline: iteration ${baselineIteration}`);
      console.log(`Current: iteration ${currentIteration}`);

      const baseline = loadIterationIssues(sessionDir, baselineIteration);
      const current = loadIterationIssues(sessionDir, currentIteration);

      const result = compareIssueSets(baseline, current);

      if (args.json) {
        console.log(encodeJson(result));
      } else {
        console.log(`\nVerdict: ${result.verdict.toUpperCase()}`);
        console.log(`\nResolved: ${result.resolved.length}`);
        for (const issue of result.resolved) {
          console.log(`  - [${issue.severity}] ${issue.description}`);
        }

        console.log(`\nIntroduced: ${result.introduced.length}`);
        for (const issue of result.introduced) {
          console.log(`  - [${issue.severity}] ${issue.description}`);
        }

        console.log(`\nUnchanged: ${result.unchanged.length}`);

        console.log("\nMetrics:");
        console.log(`  Baseline issues: ${result.metrics.baselineIssueCount}`);
        console.log(`  Current issues: ${result.metrics.currentIssueCount}`);
        console.log(`  Improvement: ${result.metrics.improvementPercent}%`);
      }
    }),
).pipe(Command.withDescription("Compare iterations in a session and show verification"));
