/**
 * Engine state-machine tests through runLoop with fully mocked ports.
 *
 * Replaces the old LoopOrchestrator tests: same transition coverage, but the
 * pipeline/locator boundary is exercised through the explicit LoopPorts
 * contract instead of ad-hoc callbacks.
 */

import { describe, expect, test } from "bun:test";
import assert from "node:assert";
import { runEffect, runEffectExit } from "../testing/effect-helpers.js";
import {
  createCaptureOutcome,
  createCodeLocation,
  createIssue,
  createLoopOptions,
} from "../testing/factories.js";
import { createLoopPorts } from "../testing/mocks/loop-ports.js";
import { runLoop } from "./run.js";

/** Issues with distinct fingerprints so verification never reports "unchanged". */
function distinctIssue(id: number) {
  return createIssue({ id, description: `Distinct issue number ${id} with words w${id}a w${id}b` });
}

describe("runLoop engine", () => {
  describe("completed-resolved status", () => {
    test("exits with completed-resolved when no issues found on first capture", async () => {
      const { ports, recorded } = createLoopPorts();

      const result = await runEffect(runLoop(createLoopOptions({ maxIterations: 5 }), ports));

      expect(result.status).toBe("completed-resolved");
      expect(result.iterations).toBe(1);
      expect(result.initialIssueCount).toBe(0);
      expect(result.finalIssueCount).toBe(0);
      expect(recorded.captures).toHaveLength(1);
      expect(recorded.locates).toHaveLength(0);
      expect(recorded.persisted).toHaveLength(1);
    });
  });

  describe("session directory", () => {
    test("computes sessionDir under outputDir with loop- prefix", async () => {
      const { ports } = createLoopPorts();

      const result = await runEffect(
        runLoop(createLoopOptions({ outputDir: "/tmp/vex-out" }), ports),
      );

      expect(result.sessionDir).toStartWith("/tmp/vex-out/loop-");
    });
  });

  describe("iteration tracking", () => {
    test("tracks initialIssueCount and finalIssueCount across iterations", async () => {
      const { ports } = createLoopPorts({
        captures: [
          createCaptureOutcome({ issues: [distinctIssue(1), distinctIssue(2)] }),
          createCaptureOutcome({ issues: [distinctIssue(1)] }),
          createCaptureOutcome({ issues: [] }),
        ],
      });

      const result = await runEffect(
        runLoop(createLoopOptions({ maxIterations: 5, interactive: false }), ports),
      );

      expect(result.status).toBe("completed-resolved");
      expect(result.iterations).toBe(3);
      expect(result.initialIssueCount).toBe(2);
      expect(result.finalIssueCount).toBe(0);
      expect(result.finalVerification?.verdict).toBe("improved");
    });

    test("iteration history records all iterations with capture dirs", async () => {
      const { ports } = createLoopPorts({
        captures: [
          createCaptureOutcome({ issues: [distinctIssue(1)], captureDir: "/tmp/s/cap-0" }),
          createCaptureOutcome({ issues: [distinctIssue(2)], captureDir: "/tmp/s/cap-1" }),
          createCaptureOutcome({ issues: [], captureDir: "/tmp/s/cap-2" }),
        ],
      });

      const result = await runEffect(
        runLoop(createLoopOptions({ maxIterations: 5, interactive: false }), ports),
      );

      expect(result.iterationHistory).toHaveLength(3);
      expect(result.iterationHistory.map((i) => i.number)).toEqual([0, 1, 2]);
      expect(result.iterationHistory.map((i) => i.captureDir)).toEqual([
        "/tmp/s/cap-0",
        "/tmp/s/cap-1",
        "/tmp/s/cap-2",
      ]);
    });

    test("emits IterationCompleted for every iteration", async () => {
      const { ports, recorded } = createLoopPorts({
        captures: [
          createCaptureOutcome({ issues: [distinctIssue(1)] }),
          createCaptureOutcome({ issues: [distinctIssue(2)] }),
          createCaptureOutcome({ issues: [] }),
        ],
      });

      const result = await runEffect(
        runLoop(createLoopOptions({ maxIterations: 5, interactive: false }), ports),
      );

      expect(result.iterations).toBe(3);
      const iterationEvents = recorded.events.filter((e) => e._tag === "IterationCompleted");
      expect(iterationEvents).toHaveLength(3);
      expect(recorded.events.at(0)?._tag).toBe("LoopStarted");
      expect(recorded.events.at(-1)?._tag).toBe("LoopCompleted");
    });
  });

  describe("gate wiring", () => {
    test("applies fixes for high-confidence single-file issues with default threshold", async () => {
      const { ports, recorded } = createLoopPorts({
        captures: [createCaptureOutcome({ issues: [distinctIssue(1)] })],
        locations: [createCodeLocation({ confidence: "high", file: "single.liquid" })],
      });

      const result = await runEffect(
        runLoop(
          createLoopOptions({
            maxIterations: 1,
            interactive: false,
            autoFixThreshold: "high",
            dryRun: false,
          }),
          ports,
        ),
      );

      expect(result.totalFixesApplied).toBe(1);
      expect(recorded.fixes).toHaveLength(1);
      expect(recorded.fixes[0]?.location.file).toBe("single.liquid");
    });

    test("autoFixThreshold 'none' prevents auto-fixes", async () => {
      const { ports, recorded } = createLoopPorts({
        captures: [createCaptureOutcome({ issues: [distinctIssue(1)] })],
        locations: [createCodeLocation({ confidence: "high", file: "single.liquid" })],
      });

      const result = await runEffect(
        runLoop(
          createLoopOptions({
            maxIterations: 1,
            interactive: false,
            autoFixThreshold: "none",
            dryRun: false,
          }),
          ports,
        ),
      );

      expect(result.totalFixesApplied).toBe(0);
      expect(recorded.fixes).toHaveLength(0);
    });

    test("options.gates overrides autoFixThreshold", async () => {
      const { ports, recorded } = createLoopPorts({
        captures: [createCaptureOutcome({ issues: [distinctIssue(1)] })],
        locations: [createCodeLocation({ confidence: "high", file: "single.liquid" })],
      });

      const result = await runEffect(
        runLoop(
          createLoopOptions({
            maxIterations: 1,
            interactive: false,
            autoFixThreshold: "none",
            dryRun: false,
            gates: { autoFixConfidence: "high" },
          }),
          ports,
        ),
      );

      expect(result.totalFixesApplied).toBe(1);
      expect(recorded.fixes).toHaveLength(1);
    });

    test("issues without locations are skipped, not sent to review", async () => {
      const { ports, recorded } = createLoopPorts({
        captures: [createCaptureOutcome({ issues: [distinctIssue(1)] })],
      });

      const result = await runEffect(
        runLoop(createLoopOptions({ maxIterations: 1, interactive: true }), ports),
      );

      expect(result.status).toBe("completed-max-iterations");
      expect(recorded.reviews).toHaveLength(0);
      expect(recorded.fixes).toHaveLength(0);
    });
  });

  describe("deferred human-review surfacing", () => {
    test("records decisions demoted past the auto-fix limit in non-interactive mode", async () => {
      const { ports, recorded } = createLoopPorts({
        captures: [createCaptureOutcome({ issues: [distinctIssue(1), distinctIssue(2)] })],
        locations: [createCodeLocation({ confidence: "high", file: "single.liquid" })],
      });

      const result = await runEffect(
        runLoop(
          createLoopOptions({
            maxIterations: 1,
            interactive: false,
            autoFixThreshold: "high",
            dryRun: false,
            gates: { maxAutoFixesPerIteration: 1 },
          }),
          ports,
        ),
      );

      expect(recorded.fixes).toHaveLength(1);

      const skippedEvents = recorded.events.filter((e) => e._tag === "HumanReviewSkipped");
      expect(skippedEvents).toHaveLength(1);
      assert(skippedEvents[0]?._tag === "HumanReviewSkipped");
      expect(skippedEvents[0].decisions).toHaveLength(1);
      expect(skippedEvents[0].decisions[0]?.reasoning).toContain("auto-fix limit reached");

      const deferred = result.iterationHistory[0]?.deferredForReview;
      expect(deferred).toHaveLength(1);
      expect(deferred?.[0]?.issue.id).toBe(2);
    });

    test("does not record deferred decisions in interactive mode", async () => {
      const { ports, recorded } = createLoopPorts({
        captures: [createCaptureOutcome({ issues: [distinctIssue(1)] })],
        locations: [createCodeLocation({ confidence: "high", file: "single.liquid" })],
        reviewResponses: [{ action: "skip" }],
      });

      const result = await runEffect(
        runLoop(
          createLoopOptions({
            maxIterations: 1,
            interactive: true,
            autoFixThreshold: "none",
          }),
          ports,
        ),
      );

      expect(recorded.reviews).toHaveLength(1);
      expect(recorded.events.filter((e) => e._tag === "HumanReviewSkipped")).toHaveLength(0);
      expect(result.iterationHistory[0]?.deferredForReview).toBeUndefined();
    });
  });

  describe("error handling", () => {
    test("fails when no viewport configured", async () => {
      const { ports } = createLoopPorts();

      const exit = await runEffectExit(runLoop(createLoopOptions({ viewports: [] }), ports));

      expect(exit._tag).toBe("Failure");
    });
  });
});
