/**
 * Feedback loop types for vex.
 *
 * Orchestrates iterative improvement cycles:
 * capture → analyze → locate → fix → verify → repeat
 *
 * The loop boundary is the `LoopPorts` contract: `runLoop` (loop/run.ts)
 * wires default adapters for every port, and callers override any subset.
 */

import type { FullPageScrollFixOptions, PlaceholderMediaOptions } from "../core/capture.js";
import type { CodeLocation, DOMSnapshot, Issue, ViewportConfig } from "../core/types.js";
import type { FileSystem } from "@effect/platform";
import type { Effect } from "effect";
import { Data } from "effect";

// ═══════════════════════════════════════════════════════════════════════════
// Error Types
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Loop execution failed.
 * Extends Data.TaggedError for proper Effect-TS integration:
 * - Structural equality via Equal.equals()
 * - Is an Error instance with stack trace
 * - Works with Effect.catchTag()
 */
export class LoopError extends Data.TaggedError("LoopError")<{
  readonly phase: "capture" | "analyze" | "locate" | "fix" | "review" | "verify" | "persist";
  readonly detail: string;
  readonly cause?: unknown;
}> {
  override get message(): string {
    return `[loop:${this.phase}] ${this.detail}`;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Loop Configuration
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Auto-fix threshold settings.
 */
export type AutoFixThreshold = "high" | "medium" | "none";

/**
 * Loop execution options.
 */
export type LoopOptions = {
  /** Target URL to analyze */
  readonly url: string;

  /** Maximum iterations before stopping */
  readonly maxIterations: number;

  /** Pause for human review between iterations */
  readonly interactive: boolean;

  /** Auto-fix issues at or above this confidence */
  readonly autoFixThreshold: AutoFixThreshold;

  /** Viewport configurations to test */
  readonly viewports: readonly ViewportConfig[];

  /** VLM provider to use */
  readonly provider: string;

  /** Model override */
  readonly model?: string;

  /** Base directory for loop sessions (a `loop-<id>` session dir is created inside) */
  readonly outputDir: string;

  /** Project root for code search (required - no default) */
  readonly projectRoot: string;

  /** Run without applying any code changes */
  readonly dryRun?: boolean;

  /** Gate decision-matrix overrides (defaults derive from autoFixThreshold) */
  readonly gates?: Partial<GateConfig>;

  /** Replace media with placeholders during capture */
  readonly placeholderMedia?: PlaceholderMediaOptions;

  /** Fix full-page captures for apps scrolling inside an internal container */
  readonly fullPageScrollFix?: FullPageScrollFixOptions;
};

/** Default loop options */
export const DEFAULT_LOOP_OPTIONS: Partial<LoopOptions> = {
  maxIterations: 5,
  interactive: true,
  autoFixThreshold: "high",
  dryRun: false,
};

// ═══════════════════════════════════════════════════════════════════════════
// Verification Types
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Verification verdict after comparing iterations.
 */
export type VerificationVerdict = "improved" | "regressed" | "unchanged" | "mixed";

/**
 * Result of verifying changes between iterations.
 */
export type VerificationResult = {
  /** Issues that were resolved */
  readonly resolved: readonly Issue[];

  /** New issues introduced */
  readonly introduced: readonly Issue[];

  /** Issues that remain unchanged */
  readonly unchanged: readonly Issue[];

  /** Pixel difference percentage */
  readonly pixelDiffPercent?: number;

  /** Overall verdict */
  readonly verdict: VerificationVerdict;

  /** Detailed comparison metrics */
  readonly metrics: VerificationMetrics;
};

/**
 * Detailed metrics for verification.
 */
export type VerificationMetrics = {
  readonly baselineIssueCount: number;
  readonly currentIssueCount: number;
  readonly resolvedCount: number;
  readonly introducedCount: number;
  readonly unchangedCount: number;
  readonly improvementPercent: number;
};

// ═══════════════════════════════════════════════════════════════════════════
// Gate Types (Human-in-the-Loop)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Actions that can be taken for an issue.
 */
export type GateAction = "auto-fix" | "human-review" | "skip" | "abort";

/**
 * Decision made by the gate for an issue.
 */
export type GateDecision = {
  readonly action: GateAction;
  readonly issue: Issue;
  readonly location?: CodeLocation;
  readonly reasoning: string;
};

/**
 * Human response to a review request.
 */
export type HumanResponse = {
  readonly action: "apply" | "skip" | "modify" | "abort";
  readonly location?: CodeLocation;
  readonly modification?: string;
  readonly feedback?: string;
};

/**
 * Gate configuration.
 */
export type GateConfig = {
  /** Confidence threshold for auto-fix */
  readonly autoFixConfidence: AutoFixThreshold;

  /** Severity threshold for human review */
  readonly humanReviewSeverity: Issue["severity"];

  /** Allow multi-file changes without review */
  readonly allowMultiFileAutoFix: boolean;

  /** Maximum auto-fixes per iteration */
  readonly maxAutoFixesPerIteration: number;
};

/** Default gate configuration */
export const DEFAULT_GATE_CONFIG: GateConfig = {
  autoFixConfidence: "high",
  humanReviewSeverity: "high",
  allowMultiFileAutoFix: false,
  maxAutoFixesPerIteration: 3,
};

// ═══════════════════════════════════════════════════════════════════════════
// Loop Ports (the boundary contract)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Clock abstraction for deterministic timestamps in tests.
 * Structurally compatible with the audit ports Clock.
 */
export type LoopClock = {
  readonly now: () => string;
};

/**
 * Input to the capture port for one iteration.
 */
export type CaptureSpec = {
  readonly url: string;
  readonly viewport: ViewportConfig;
  readonly iteration: number;
};

/**
 * Result of a capture+analyze cycle.
 *
 * The DOM contract is explicit: `dom: undefined` declares degraded locate
 * capability and triggers a DomSnapshotUnavailable event — there is no
 * artifact scanning in the engine.
 */
export type CaptureOutcome = {
  readonly issues: readonly Issue[];
  readonly dom: DOMSnapshot | undefined;
  readonly captureDir: string;
};

/**
 * Input to the locate port.
 */
export type LocateRequest = {
  readonly issues: readonly Issue[];
  readonly dom: DOMSnapshot | undefined;
  readonly projectRoot: string;
};

/**
 * An issue paired with its candidate code locations.
 */
export type Located = {
  readonly issue: Issue;
  readonly locations: readonly CodeLocation[];
};

/**
 * Input to the fix port (only called when dryRun is false).
 */
export type FixRequest = {
  readonly issue: Issue;
  readonly location: CodeLocation;
  readonly decision: GateDecision;
};

/**
 * Input to the review port (only called when interactive is true).
 */
export type ReviewRequest = {
  readonly issue: Issue;
  readonly locations: readonly CodeLocation[];
  readonly decision: GateDecision;
};

/**
 * Observability events emitted by the engine (sync, fire-and-forget).
 */
export type LoopEvent =
  | { readonly _tag: "LoopStarted"; readonly sessionDir: string; readonly options: LoopOptions }
  | { readonly _tag: "IterationCompleted"; readonly iteration: IterationState }
  | { readonly _tag: "HumanReviewSkipped"; readonly decisions: readonly GateDecision[] }
  | { readonly _tag: "RegressionDetected"; readonly verification: VerificationResult }
  | { readonly _tag: "DomSnapshotUnavailable"; readonly iteration: number }
  | { readonly _tag: "LoopCompleted"; readonly result: LoopResult };

/**
 * The loop ↔ pipeline ↔ locator boundary.
 *
 * `runLoop` provides default adapters for every port; tests and embedders
 * override any subset. Per-invocation resources are passed directly
 * (no Effect Layer) per the project's scoped-resource convention.
 */
export type LoopPorts = {
  readonly capture: (
    spec: CaptureSpec,
  ) => Effect.Effect<CaptureOutcome, LoopError, FileSystem.FileSystem>;
  readonly locate: (req: LocateRequest) => Effect.Effect<readonly Located[], LoopError>;
  readonly fix: (req: FixRequest) => Effect.Effect<AppliedFix, LoopError>;
  readonly review: (req: ReviewRequest) => Effect.Effect<HumanResponse, LoopError>;
  readonly persist: (result: LoopResult) => Effect.Effect<void, LoopError, FileSystem.FileSystem>;
  readonly onEvent: (event: LoopEvent) => void;
  readonly clock: LoopClock;
};

// ═══════════════════════════════════════════════════════════════════════════
// Loop State & Results
// ═══════════════════════════════════════════════════════════════════════════

/**
 * State of a single loop iteration.
 */
export type IterationState = {
  readonly number: number;
  readonly startedAt: string;
  readonly completedAt?: string;
  /** Directory holding this iteration's capture/analysis artifacts */
  readonly captureDir: string;
  readonly issuesFound: readonly Issue[];
  readonly fixesApplied: readonly AppliedFix[];
  /** Human-review decisions left unprocessed because the loop is non-interactive */
  readonly deferredForReview?: readonly GateDecision[];
  readonly verification?: VerificationResult;
};

/**
 * Record of an applied fix.
 */
export type AppliedFix = {
  readonly issue: Issue;
  readonly location: CodeLocation;
  readonly action: "auto" | "manual";
  readonly timestamp: string;
  readonly diff?: string;
};

/**
 * Loop execution status.
 */
export type LoopStatus =
  | "running"
  | "paused-for-review"
  | "completed-resolved"
  | "completed-max-iterations"
  | "completed-no-improvement"
  | "failed"
  | "aborted";

/**
 * Final loop result.
 */
export type LoopResult = {
  readonly status: LoopStatus;
  readonly iterations: number;
  readonly sessionDir: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly initialIssueCount: number;
  readonly finalIssueCount: number;
  readonly totalFixesApplied: number;
  readonly iterationHistory: readonly IterationState[];
  readonly finalVerification?: VerificationResult;
};

// ═══════════════════════════════════════════════════════════════════════════
// Metrics Types
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Per-iteration metrics for tracking progress.
 */
export type IterationMetrics = {
  readonly iteration: number;
  readonly issueCount: number;
  readonly fixesApplied: number;
  readonly captureDurationMs: number;
  readonly analysisDurationMs: number;
  readonly locatorDurationMs: number;
  readonly totalDurationMs: number;
};

/**
 * Aggregate metrics across all iterations.
 */
export type LoopMetrics = {
  readonly totalIterations: number;
  readonly totalDurationMs: number;
  readonly issueResolutionRate: number;
  readonly averageIterationDurationMs: number;
  readonly iterationMetrics: readonly IterationMetrics[];
  readonly bySeverity: Record<Issue["severity"], { initial: number; final: number }>;
};
