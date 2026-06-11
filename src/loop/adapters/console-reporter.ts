/**
 * Default onEvent adapter: terminal reporting for loop progress.
 *
 * Absorbs the startup banner, per-iteration logs, regression/deferred-review
 * warnings, and the final summary previously inlined in the CLI command and
 * orchestrator. The engine itself never touches the console.
 */

import type { IterationState, LoopEvent, LoopOptions, LoopResult } from "../types.js";

export type ConsoleReporterConfig = {
  readonly dryRun: boolean;
};

function reportStarted(sessionDir: string, options: LoopOptions): void {
  console.log(`Starting improvement loop for ${options.url}`);
  console.log(`Session: ${sessionDir}`);
  console.log(`Max iterations: ${options.maxIterations}`);
  console.log(`Auto-fix threshold: ${options.autoFixThreshold}`);
  console.log(
    `Provider: ${options.provider}${options.model !== undefined && options.model.length > 0 ? ` (model: ${options.model})` : ""}`,
  );
  const viewport = options.viewports[0];
  if (viewport !== undefined) {
    console.log(`Viewport: ${viewport.width}x${viewport.height}`);
  }
  if (options.placeholderMedia !== undefined) {
    console.log("Placeholder media: enabled");
  }
  if (options.fullPageScrollFix !== undefined) {
    console.log("Full-page scroll fix: enabled");
  }
  console.log("");
  if (options.dryRun === true) {
    console.log("Dry-run mode: fixes are simulated (no code changes)");
  }
  if (!options.interactive) {
    console.log("Interactive mode disabled: human-review decisions are deferred");
  }
}

function reportIteration(state: IterationState, config: ConsoleReporterConfig): void {
  console.log(`\n--- Iteration ${state.number} Complete ---`);
  console.log(`Capture: ${state.captureDir}`);
  console.log(`Issues found: ${state.issuesFound.length}`);
  if (state.fixesApplied.length > 0) {
    console.log(
      `Fixes applied: ${state.fixesApplied.length}${config.dryRun ? " (simulated)" : ""}`,
    );
  }
  if (state.verification !== undefined) {
    console.log(`Verification: ${state.verification.verdict}`);
    console.log(`  Resolved: ${state.verification.resolved.length}`);
    console.log(`  Introduced: ${state.verification.introduced.length}`);
    console.log(`  Unchanged: ${state.verification.unchanged.length}`);
  }
}

function reportCompleted(result: LoopResult, config: ConsoleReporterConfig): void {
  console.log("\n=== Loop Complete ===");
  console.log(`Status: ${result.status}`);
  console.log(`Iterations: ${result.iterations}`);
  console.log(
    `Issues: ${result.initialIssueCount} → ${result.finalIssueCount}${config.dryRun ? " (dry-run)" : ""}`,
  );
  if (result.totalFixesApplied > 0) {
    console.log(`Fixes applied: ${result.totalFixesApplied}${config.dryRun ? " (simulated)" : ""}`);
  }
  if (result.finalVerification !== undefined) {
    console.log(`Final verdict: ${result.finalVerification.verdict}`);
  }
  console.log(`Session: ${result.sessionDir}`);
}

/**
 * Create the default console reporter for loop events.
 */
export function createConsoleReporter(config: ConsoleReporterConfig): (event: LoopEvent) => void {
  return (event) => {
    switch (event._tag) {
      case "LoopStarted":
        reportStarted(event.sessionDir, event.options);
        break;
      case "IterationCompleted":
        reportIteration(event.iteration, config);
        break;
      case "HumanReviewSkipped":
        console.warn(
          `Deferred ${event.decisions.length} human-review decision(s): loop is non-interactive`,
        );
        break;
      case "RegressionDetected":
        console.warn(`Regression detected: ${event.verification.introduced.length} new issues`);
        break;
      case "DomSnapshotUnavailable":
        console.warn(`DOM snapshot unavailable in iteration ${event.iteration}: locate degraded`);
        break;
      case "LoopCompleted":
        reportCompleted(event.result, config);
        break;
    }
  };
}
