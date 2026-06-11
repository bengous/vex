/**
 * Verification module - compares iterations to detect improvements/regressions.
 *
 * Compares baseline and current pipeline states to determine:
 * - Which issues were resolved
 * - Which issues were introduced
 * - Which issues remain unchanged
 * - Overall improvement verdict
 */

import type { Issue } from "../core/types.js";
import type { PipelineState } from "../pipeline/types.js";
import type {
  LoopError,
  VerificationMetrics,
  VerificationResult,
  VerificationVerdict,
} from "./types.js";
import { Effect } from "effect";

// ═══════════════════════════════════════════════════════════════════════════
// Issue Comparison
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Generate a fingerprint for an issue based on description and region.
 * Used for fuzzy matching between iterations.
 */
function issueFingerprint(issue: Issue): string {
  const descWords = issue.description.toLowerCase().split(/\s+/).slice(0, 5).toSorted().join(" ");
  const regionKey =
    typeof issue.region === "string"
      ? issue.region
      : `${Math.round(issue.region.x / 100)},${Math.round(issue.region.y / 100)}`;
  return `${issue.severity}:${regionKey}:${descWords}`;
}

/**
 * Find similar issues between two sets using fingerprinting.
 */
function findSimilarIssue(issue: Issue, candidates: readonly Issue[]): Issue | null {
  const fingerprint = issueFingerprint(issue);
  for (const candidate of candidates) {
    if (issueFingerprint(candidate) === fingerprint) {
      return candidate;
    }
  }
  return null;
}

// ═══════════════════════════════════════════════════════════════════════════
// Verification Logic
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Calculate verification metrics.
 */
function calculateMetrics(
  baselineIssues: readonly Issue[],
  currentIssues: readonly Issue[],
  resolved: readonly Issue[],
  introduced: readonly Issue[],
  unchanged: readonly Issue[],
): VerificationMetrics {
  const baselineCount = baselineIssues.length;
  const currentCount = currentIssues.length;
  const resolvedCount = resolved.length;
  const introducedCount = introduced.length;
  const unchangedCount = unchanged.length;

  const improvementPercent =
    baselineCount > 0
      ? ((resolvedCount - introducedCount) / baselineCount) * 100
      : currentCount === 0
        ? 100
        : 0;

  return {
    baselineIssueCount: baselineCount,
    currentIssueCount: currentCount,
    resolvedCount,
    introducedCount,
    unchangedCount,
    improvementPercent: Math.round(improvementPercent * 100) / 100,
  };
}

/**
 * Determine overall verdict based on metrics.
 */
function determineVerdict(metrics: VerificationMetrics): VerificationVerdict {
  const { resolvedCount, introducedCount, unchangedCount } = metrics;

  if (introducedCount === 0 && resolvedCount > 0) {
    return "improved";
  }

  if (introducedCount > 0 && resolvedCount === 0) {
    return "regressed";
  }

  if (introducedCount > 0 && resolvedCount > 0) {
    return resolvedCount > introducedCount ? "mixed" : "regressed";
  }

  if (resolvedCount === 0 && introducedCount === 0 && unchangedCount > 0) {
    return "unchanged";
  }

  // No issues in either baseline or current
  return metrics.currentIssueCount === 0 ? "improved" : "unchanged";
}

/**
 * Compare two issue sets using fingerprint matching.
 * Pure core of verification — the loop engine compares captured issue sets
 * directly, without going through PipelineState.
 */
export function compareIssueSets(
  baselineIssues: readonly Issue[],
  currentIssues: readonly Issue[],
): VerificationResult {
  const resolved: Issue[] = [];
  const introduced: Issue[] = [];
  const unchanged: Issue[] = [];

  for (const baseIssue of baselineIssues) {
    const match = findSimilarIssue(baseIssue, currentIssues);
    if (match !== null) {
      unchanged.push(baseIssue);
    } else {
      resolved.push(baseIssue);
    }
  }

  for (const curIssue of currentIssues) {
    const match = findSimilarIssue(curIssue, baselineIssues);
    if (match === null) {
      introduced.push(curIssue);
    }
  }

  const metrics = calculateMetrics(baselineIssues, currentIssues, resolved, introduced, unchanged);
  const verdict = determineVerdict(metrics);

  return {
    resolved,
    introduced,
    unchanged,
    verdict,
    metrics,
  };
}

/**
 * Verify changes between baseline and current pipeline states.
 */
export function verifyChanges(
  baseline: PipelineState,
  current: PipelineState,
): Effect.Effect<VerificationResult, LoopError> {
  return Effect.succeed(compareIssueSets(baseline.issues, current.issues));
}

/**
 * Quick check if current state is better than baseline.
 *
 * Uses fingerprint-based comparison (consistent with verifyChanges):
 * returns true when more issues were resolved than introduced.
 */
export function isImproved(baseline: PipelineState, current: PipelineState): boolean {
  const baselineIssues = baseline.issues;
  const currentIssues = current.issues;

  let resolvedCount = 0;
  for (const issue of baselineIssues) {
    if (findSimilarIssue(issue, currentIssues) === null) {
      resolvedCount++;
    }
  }

  let introducedCount = 0;
  for (const issue of currentIssues) {
    if (findSimilarIssue(issue, baselineIssues) === null) {
      introducedCount++;
    }
  }

  return resolvedCount > introducedCount;
}

/**
 * Check if all issues are resolved.
 */
export function isResolved(state: PipelineState): boolean {
  return state.issues.length === 0;
}
