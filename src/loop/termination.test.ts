/**
 * Unit tests for the pure loop termination policy.
 *
 * Covers the full verdict × dryRun × fixesApplied matrix plus the
 * abort and zero-issue short-circuits.
 */

import type { IterationOutcome } from "./termination.js";
import type { VerificationVerdict } from "./types.js";
import { describe, expect, test } from "bun:test";
import { createIssue } from "../testing/factories.js";
import { decideNextStep } from "./termination.js";
import { compareIssueSets } from "./verify.js";

function verificationWithVerdict(verdict: VerificationVerdict) {
  const base = createIssue({ id: 1, description: "alpha beta gamma delta epsilon" });
  const other = createIssue({ id: 2, description: "zeta eta theta iota kappa" });
  switch (verdict) {
    case "unchanged":
      return compareIssueSets([base], [base]);
    case "improved":
      return compareIssueSets([base], []);
    case "regressed":
      return compareIssueSets([], [other]);
    case "mixed":
      return compareIssueSets(
        [base, createIssue({ id: 3, description: "lambda mu nu xi omicron" })],
        [other],
      );
  }
}

function outcome(overrides: Partial<IterationOutcome> = {}): IterationOutcome {
  return {
    issueCount: 1,
    fixesApplied: 0,
    verification: undefined,
    aborted: false,
    ...overrides,
  };
}

describe("decideNextStep", () => {
  test("abort wins over everything else", () => {
    const next = decideNextStep(
      outcome({ aborted: true, issueCount: 0, verification: verificationWithVerdict("unchanged") }),
      { dryRun: true },
    );
    expect(next).toEqual({ _tag: "Stop", status: "aborted" });
  });

  test("zero issues stops with completed-resolved", () => {
    const next = decideNextStep(outcome({ issueCount: 0 }), { dryRun: false });
    expect(next).toEqual({ _tag: "Stop", status: "completed-resolved" });
  });

  test("zero issues stops with completed-resolved even when verdict is unchanged", () => {
    const next = decideNextStep(
      outcome({ issueCount: 0, verification: verificationWithVerdict("unchanged") }),
      { dryRun: false },
    );
    expect(next).toEqual({ _tag: "Stop", status: "completed-resolved" });
  });

  test("no verification yet (first iteration) continues", () => {
    const next = decideNextStep(outcome({ verification: undefined }), { dryRun: false });
    expect(next).toEqual({ _tag: "Continue" });
  });

  describe("verdict × dryRun × fixesApplied matrix", () => {
    const matrix: Array<
      [verdict: VerificationVerdict, dryRun: boolean, fixesApplied: number, stops: boolean]
    > = [
      // unchanged: stops unless real fixes were applied
      ["unchanged", false, 0, true],
      ["unchanged", false, 2, false],
      ["unchanged", true, 0, true],
      ["unchanged", true, 2, true], // dry-run fixes are simulated → no-op
      // improved: always continues (issues remain)
      ["improved", false, 0, false],
      ["improved", false, 2, false],
      ["improved", true, 0, false],
      ["improved", true, 2, false],
      // regressed: continues (surfaced via RegressionDetected event, not termination)
      ["regressed", false, 0, false],
      ["regressed", false, 2, false],
      ["regressed", true, 0, false],
      ["regressed", true, 2, false],
      // mixed: always continues
      ["mixed", false, 0, false],
      ["mixed", false, 2, false],
      ["mixed", true, 0, false],
      ["mixed", true, 2, false],
    ];

    test.each(matrix)(
      "verdict=%s dryRun=%p fixesApplied=%i → stops=%p",
      (verdict, dryRun, fixesApplied, stops) => {
        const next = decideNextStep(
          outcome({ verification: verificationWithVerdict(verdict), fixesApplied }),
          { dryRun },
        );
        if (stops) {
          expect(next).toEqual({ _tag: "Stop", status: "completed-no-improvement" });
        } else {
          expect(next).toEqual({ _tag: "Continue" });
        }
      },
    );
  });
});
