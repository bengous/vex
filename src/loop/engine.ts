/**
 * Loop engine - the feedback-loop body over the LoopPorts boundary.
 *
 * Workflow per iteration:
 * 1. CAPTURE  - ports.capture (screenshot + analysis + DOM snapshot)
 * 2. LOCATE   - ports.locate (issues → code locations)
 * 3. GATE     - pure decision matrix (gates.ts)
 * 4. FIX      - ports.fix, or simulated fixes when dryRun
 * 5. REVIEW   - ports.review (only when interactive)
 * 6. VERIFY   - pure issue-set comparison (verify.ts)
 * 7. DECIDE   - pure termination policy (termination.ts)
 *
 * The engine performs no I/O of its own: no console, no filesystem, no
 * pipeline imports. Everything impure goes through ports.
 */

import type { CodeLocation, Issue } from "../core/types.js";
import type {
  AppliedFix,
  GateDecision,
  IterationState,
  LoopOptions,
  LoopPorts,
  LoopResult,
  LoopStatus,
  VerificationResult,
} from "./types.js";
import type { FileSystem } from "@effect/platform";
import { Effect } from "effect";
import { evaluateGates, filterByAction, resolveGateConfig } from "./gates.js";
import { decideNextStep } from "./termination.js";
import { LoopError } from "./types.js";
import { compareIssueSets } from "./verify.js";

/**
 * LoopOptions with engine-level defaults applied.
 */
export type ResolvedLoopRunOptions = LoopOptions & {
  readonly dryRun: boolean;
};

/** Diff marker for fixes synthesized in dry-run mode (no fix port call). */
export const SIMULATED_FIX_DIFF = "[dry-run] simulated fix, no changes applied";

function simulateFix(
  issue: Issue,
  location: CodeLocation,
  action: AppliedFix["action"],
  timestamp: string,
): AppliedFix {
  return { issue, location, action, timestamp, diff: SIMULATED_FIX_DIFF };
}

/**
 * Run the feedback loop over the given ports.
 *
 * `maxIterations` is enforced structurally by the iteration loop; all other
 * termination conditions live in `decideNextStep`.
 */
export function runEngine(
  options: ResolvedLoopRunOptions,
  sessionDir: string,
  ports: LoopPorts,
): Effect.Effect<LoopResult, LoopError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const gateConfig = resolveGateConfig(options.autoFixThreshold, options.gates ?? {});
    const startedAt = ports.clock.now();

    const viewport = options.viewports[0];
    if (viewport === undefined) {
      return yield* new LoopError({ phase: "capture", detail: "No viewport configured" });
    }

    ports.onEvent({ _tag: "LoopStarted", sessionDir, options });

    const iterationHistory: IterationState[] = [];
    let baselineIssues: readonly Issue[] | null = null;
    let status: LoopStatus = "running";
    let initialIssueCount = 0;

    for (let iteration = 0; iteration < options.maxIterations; iteration++) {
      const iterationStartedAt = ports.clock.now();

      const outcome = yield* ports.capture({ url: options.url, viewport, iteration });
      const issues = outcome.issues;
      if (iteration === 0) {
        initialIssueCount = issues.length;
      }

      const fixesApplied: AppliedFix[] = [];
      let deferredForReview: readonly GateDecision[] = [];
      let aborted = false;

      if (issues.length > 0) {
        if (outcome.dom === undefined) {
          ports.onEvent({ _tag: "DomSnapshotUnavailable", iteration });
        }

        const located = yield* ports.locate({
          issues,
          dom: outcome.dom,
          projectRoot: options.projectRoot,
        });

        const decisions = evaluateGates([...located], gateConfig);
        const autoFixes = filterByAction(decisions, "auto-fix");
        const humanReviews = filterByAction(decisions, "human-review");

        // Non-interactive loops never process human-review decisions; surface
        // them instead of dropping them silently.
        deferredForReview = options.interactive ? [] : humanReviews;
        if (deferredForReview.length > 0) {
          ports.onEvent({ _tag: "HumanReviewSkipped", decisions: deferredForReview });
        }

        for (const decision of autoFixes) {
          if (decision.location === undefined) {
            continue;
          }
          const fix = options.dryRun
            ? simulateFix(decision.issue, decision.location, "auto", ports.clock.now())
            : yield* ports.fix({ issue: decision.issue, location: decision.location, decision });
          fixesApplied.push(fix);
        }

        if (options.interactive) {
          for (const decision of humanReviews) {
            const locations =
              located.find((l) => l.issue.id === decision.issue.id)?.locations ?? [];
            const response = yield* ports.review({ issue: decision.issue, locations, decision });

            if (response.action === "abort") {
              aborted = true;
              break;
            }

            if (response.action === "apply" && response.location !== undefined) {
              const fix = options.dryRun
                ? simulateFix(decision.issue, response.location, "manual", ports.clock.now())
                : yield* ports.fix({
                    issue: decision.issue,
                    location: response.location,
                    decision,
                  });
              fixesApplied.push(fix);
            }
          }
        }
      }

      let verification: VerificationResult | undefined;
      if (!aborted && baselineIssues !== null) {
        verification = compareIssueSets(baselineIssues, issues);
        if (verification.verdict === "regressed") {
          ports.onEvent({ _tag: "RegressionDetected", verification });
        }
      }

      const iterationState: IterationState = {
        number: iteration,
        startedAt: iterationStartedAt,
        completedAt: ports.clock.now(),
        captureDir: outcome.captureDir,
        issuesFound: issues,
        fixesApplied,
        ...(deferredForReview.length > 0 ? { deferredForReview } : {}),
        ...(verification !== undefined ? { verification } : {}),
      };
      iterationHistory.push(iterationState);
      ports.onEvent({ _tag: "IterationCompleted", iteration: iterationState });

      const next = decideNextStep(
        {
          issueCount: issues.length,
          fixesApplied: fixesApplied.length,
          verification,
          aborted,
        },
        { dryRun: options.dryRun },
      );
      if (next._tag === "Stop") {
        status = next.status;
        break;
      }

      baselineIssues = issues;
    }

    if (status === "running") {
      status = "completed-max-iterations";
    }

    const finalIssues = iterationHistory.at(-1)?.issuesFound ?? [];
    const finalVerification = iterationHistory.at(-1)?.verification;

    const result: LoopResult = {
      status,
      iterations: iterationHistory.length,
      sessionDir,
      startedAt,
      completedAt: ports.clock.now(),
      initialIssueCount,
      finalIssueCount: finalIssues.length,
      totalFixesApplied: iterationHistory.reduce((sum, i) => sum + i.fixesApplied.length, 0),
      iterationHistory,
      ...(finalVerification !== undefined ? { finalVerification } : {}),
    };

    yield* ports.persist(result);
    ports.onEvent({ _tag: "LoopCompleted", result });
    return result;
  });
}
