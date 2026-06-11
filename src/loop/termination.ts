/**
 * Pure termination policy for the feedback loop.
 *
 * Decides after each iteration whether the loop continues or stops and with
 * which status. Max-iterations exhaustion is enforced structurally by the
 * engine and is intentionally not part of this decision.
 */

import type { LoopStatus, VerificationResult } from "./types.js";

/**
 * Facts about a completed iteration relevant to termination.
 */
export type IterationOutcome = {
  readonly issueCount: number;
  readonly fixesApplied: number;
  readonly verification: VerificationResult | undefined;
  readonly aborted: boolean;
};

export type NextStep =
  | { readonly _tag: "Continue" }
  | { readonly _tag: "Stop"; readonly status: LoopStatus };

/**
 * Decide whether the loop continues after an iteration.
 *
 * Rules (in order):
 * 1. Human abort always stops.
 * 2. Zero issues means the page is resolved.
 * 3. An "unchanged" verdict stops when nothing could have changed the page:
 *    no fixes were applied, or fixes were only simulated (dry-run).
 */
export function decideNextStep(
  outcome: IterationOutcome,
  options: { readonly dryRun: boolean },
): NextStep {
  if (outcome.aborted) {
    return { _tag: "Stop", status: "aborted" };
  }

  if (outcome.issueCount === 0) {
    return { _tag: "Stop", status: "completed-resolved" };
  }

  if (
    outcome.verification?.verdict === "unchanged" &&
    (outcome.fixesApplied === 0 || options.dryRun)
  ) {
    return { _tag: "Stop", status: "completed-no-improvement" };
  }

  return { _tag: "Continue" };
}
