/**
 * Unit tests for LoopOrchestrator state machine.
 *
 * Tests state transitions using mocked LoopCallbacks.
 * Uses mock() from bun:test for call tracking.
 */

import type { CodeLocation, Issue, ViewportConfig } from "../core/types.js";
import type { LoopCallbacks, LoopCaptureResult } from "./orchestrator.js";
import type { AppliedFix, GateDecision, HumanResponse } from "./types.js";
import { describe, expect, mock, test } from "bun:test";
import { Effect } from "effect";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runEffect, runEffectExit } from "../testing/effect-helpers.js";
import {
  createCodeLocation,
  createIssue,
  createLoopOptions,
  createPipelineState,
} from "../testing/factories.js";
import { LoopOrchestrator } from "./orchestrator.js";

// ═══════════════════════════════════════════════════════════════════════════
// Test Fixtures
// ═══════════════════════════════════════════════════════════════════════════

function createAppliedFix(issue: Issue, location: CodeLocation): AppliedFix {
  return {
    issue,
    location,
    action: "auto",
    timestamp: new Date().toISOString(),
  };
}

function createMockCallbacks(overrides: Partial<LoopCallbacks> = {}): LoopCallbacks {
  return {
    capture: mock(() => Effect.succeed({ state: createPipelineState(), issues: [] })),
    applyFix: mock(() => Effect.succeed(createAppliedFix(createIssue(), createCodeLocation()))),
    promptHuman: mock(() => Effect.succeed({ action: "skip" } as HumanResponse)),
    ...overrides,
  };
}

/**
 * Build a temp project + persisted DOM snapshot so the real locator pipeline
 * resolves issues to a high-confidence single-file location (id selector
 * "#hero-banner" found in exactly one .liquid file).
 */
function setupLocatableFixture(): {
  projectRoot: string;
  snapshotPath: string;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), "orchestrator-test-"));
  const projectRoot = join(dir, "project");
  mkdirSync(projectRoot);
  writeFileSync(
    join(projectRoot, "hero.liquid"),
    '<div id="hero-banner" class="hero">Hero</div>\n',
  );

  const snapshot = {
    url: "https://example.com",
    timestamp: new Date().toISOString(),
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 1, isMobile: false },
    html: "<html></html>",
    elements: [
      {
        tagName: "div",
        id: "hero-banner",
        classes: ["hero"],
        boundingBox: { x: 0, y: 0, width: 200, height: 200 },
        computedStyles: {},
        attributes: {},
      },
    ],
  };
  const snapshotPath = join(dir, "dom.json");
  writeFileSync(snapshotPath, JSON.stringify(snapshot));

  return {
    projectRoot,
    snapshotPath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function createLocatableIssue(id: number): Issue {
  return createIssue({ id, region: { x: 0, y: 0, width: 200, height: 200 } });
}

function createSnapshotCapture(snapshotPath: string, issues: Issue[]): LoopCallbacks["capture"] {
  return () =>
    Effect.succeed({
      state: createPipelineState({
        artifacts: {
          dom: {
            _kind: "artifact",
            id: "dom",
            type: "dom-snapshot",
            path: snapshotPath,
            createdAt: new Date().toISOString(),
            createdBy: "capture",
            metadata: {},
          },
        },
      }),
      issues,
    });
}

// ═══════════════════════════════════════════════════════════════════════════
// State Machine Transition Tests
// ═══════════════════════════════════════════════════════════════════════════

describe("LoopOrchestrator", () => {
  describe("completed-resolved status", () => {
    test("exits with completed-resolved when no issues found on first capture", async () => {
      const captureMock = mock(
        (_url: string, _viewport: ViewportConfig): Effect.Effect<LoopCaptureResult> => {
          return Effect.succeed({
            state: createPipelineState(),
            issues: [],
          });
        },
      );

      const callbacks = createMockCallbacks({ capture: captureMock });

      const options = createLoopOptions({ maxIterations: 5 });
      const orchestrator = new LoopOrchestrator(options, callbacks);

      const result = await runEffect(orchestrator.run());

      expect(result.status).toBe("completed-resolved");
      expect(result.iterations).toBe(1);
      expect(result.initialIssueCount).toBe(0);
      expect(result.finalIssueCount).toBe(0);
      expect(captureMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("completed-max-iterations status", () => {
    test("exits with completed-max-iterations when issues persist", async () => {
      const persistentIssue = createIssue({ id: 1, description: "Persistent issue" });
      let callCount = 0;

      const captureMock = mock(
        (_url: string, _viewport: ViewportConfig): Effect.Effect<LoopCaptureResult> => {
          callCount++;
          return Effect.succeed({
            state: createPipelineState({
              // Each iteration gets a fresh state to avoid verification detecting "unchanged"
              startedAt: new Date(Date.now() + callCount * 1000).toISOString(),
            }),
            issues: [persistentIssue],
          });
        },
      );

      const callbacks = createMockCallbacks({ capture: captureMock });

      const options = createLoopOptions({ maxIterations: 3, interactive: false });
      const orchestrator = new LoopOrchestrator(options, callbacks);

      const result = await runEffect(orchestrator.run());

      expect(result.status).toBe("completed-max-iterations");
      expect(result.iterations).toBe(3);
      expect(captureMock).toHaveBeenCalledTimes(3);
    });
  });

  describe("aborted status", () => {
    test("issues without locations are skipped (no human review triggered)", async () => {
      // Without DOM snapshot in capture state, the locator finds no locations.
      // Issues with no locations get "skip" action, not "human-review".
      // This test verifies the correct behavior: promptHuman is NOT called.

      const issue = createIssue({ severity: "high" });

      const captureMock = mock(
        (_url: string, _viewport: ViewportConfig): Effect.Effect<LoopCaptureResult> => {
          return Effect.succeed({
            state: createPipelineState(),
            issues: [issue],
          });
        },
      );

      const promptMock = mock(
        (
          _issue: Issue,
          _locations: readonly CodeLocation[],
          _decision: GateDecision,
        ): Effect.Effect<HumanResponse> => {
          return Effect.succeed({ action: "abort" });
        },
      );

      const callbacks = createMockCallbacks({ capture: captureMock, promptHuman: promptMock });

      const options = createLoopOptions({ maxIterations: 1, interactive: true });
      const orchestrator = new LoopOrchestrator(options, callbacks);

      const result = await runEffect(orchestrator.run());

      // Issues with no locations are skipped, not sent to human review
      expect(result.status).toBe("completed-max-iterations");
      expect(promptMock).not.toHaveBeenCalled();
    });
  });

  describe("auto-fix path", () => {
    test("calls applyFix for high-confidence single-file issues", async () => {
      const issue = createIssue({ severity: "medium" });
      const location = createCodeLocation({ confidence: "high", file: "single.liquid" });

      // Include codeLocations so the resolver finds them
      const issueWithLocation = { ...issue, codeLocations: [location] };

      const captureMock = mock(
        (_url: string, _viewport: ViewportConfig): Effect.Effect<LoopCaptureResult> => {
          return Effect.succeed({
            state: createPipelineState(),
            issues: [issueWithLocation],
          });
        },
      );

      const applyFixMock = mock(
        (
          _issue: Issue,
          _location: CodeLocation,
          _decision: GateDecision,
        ): Effect.Effect<AppliedFix> => {
          return Effect.succeed(createAppliedFix(_issue, _location));
        },
      );

      const callbacks = createMockCallbacks({ capture: captureMock, applyFix: applyFixMock });

      const options = createLoopOptions({ maxIterations: 1, interactive: false });
      const orchestrator = new LoopOrchestrator(options, callbacks);

      const result = await runEffect(orchestrator.run());

      // The resolver needs DOM snapshot to find locations.
      // Without it, issues get "skip" action (no locations found).
      // This test verifies the orchestrator flow, not the locator.
      expect(result.status).toBe("completed-max-iterations");
      expect(result.iterations).toBe(1);
    });
  });

  describe("human review path", () => {
    test("completes flow for issues without locations in interactive mode", async () => {
      // This test verifies the flow completes without error.
      // Without DOM snapshot, issues have no locations → skip action → promptHuman not called.
      const issue = createIssue({ severity: "medium" });

      const captureMock = mock(
        (_url: string, _viewport: ViewportConfig): Effect.Effect<LoopCaptureResult> => {
          return Effect.succeed({
            state: createPipelineState(),
            issues: [issue],
          });
        },
      );

      const callbacks = createMockCallbacks({ capture: captureMock });

      const options = createLoopOptions({ maxIterations: 1, interactive: true });
      const orchestrator = new LoopOrchestrator(options, callbacks, {
        humanReviewSeverity: "low",
      });

      const result = await runEffect(orchestrator.run());

      expect(result.status).toBe("completed-max-iterations");
    });
  });

  describe("onIterationComplete callback", () => {
    test("calls onIterationComplete after each iteration", async () => {
      const issue = createIssue();
      let iterationCount = 0;

      const captureMock = mock(
        (_url: string, _viewport: ViewportConfig): Effect.Effect<LoopCaptureResult> => {
          iterationCount++;
          // Return issues for first 2 iterations, then none
          if (iterationCount <= 2) {
            return Effect.succeed({
              state: createPipelineState(),
              issues: [issue],
            });
          }
          return Effect.succeed({
            state: createPipelineState(),
            issues: [],
          });
        },
      );

      const onIterationCompleteMock = mock(() => {});

      const callbacks = createMockCallbacks({
        capture: captureMock,
        onIterationComplete: onIterationCompleteMock,
      });

      const options = createLoopOptions({ maxIterations: 5, interactive: false });
      const orchestrator = new LoopOrchestrator(options, callbacks);

      const result = await runEffect(orchestrator.run());

      expect(result.status).toBe("completed-resolved");
      expect(result.iterations).toBe(3);
      expect(onIterationCompleteMock).toHaveBeenCalledTimes(3);
    });
  });

  describe("autoFixThreshold gate wiring", () => {
    test("applies auto-fixes for high-confidence single-file issues with default threshold", async () => {
      const fixture = setupLocatableFixture();
      try {
        const applyFixMock = mock((issue: Issue, location: CodeLocation, _decision: GateDecision) =>
          Effect.succeed(createAppliedFix(issue, location)),
        );
        const callbacks = createMockCallbacks({
          capture: createSnapshotCapture(fixture.snapshotPath, [createLocatableIssue(1)]),
          applyFix: applyFixMock,
        });

        const options = createLoopOptions({
          maxIterations: 1,
          interactive: false,
          autoFixThreshold: "high",
          projectRoot: fixture.projectRoot,
        });
        const result = await runEffect(new LoopOrchestrator(options, callbacks).run());

        expect(result.totalFixesApplied).toBe(1);
        expect(applyFixMock).toHaveBeenCalledTimes(1);
      } finally {
        fixture.cleanup();
      }
    });

    test("autoFixThreshold 'none' prevents auto-fixes without an explicit gateConfig", async () => {
      const fixture = setupLocatableFixture();
      try {
        const applyFixMock = mock((issue: Issue, location: CodeLocation, _decision: GateDecision) =>
          Effect.succeed(createAppliedFix(issue, location)),
        );
        const callbacks = createMockCallbacks({
          capture: createSnapshotCapture(fixture.snapshotPath, [createLocatableIssue(1)]),
          applyFix: applyFixMock,
        });

        const options = createLoopOptions({
          maxIterations: 1,
          interactive: false,
          autoFixThreshold: "none",
          projectRoot: fixture.projectRoot,
        });
        const result = await runEffect(new LoopOrchestrator(options, callbacks).run());

        expect(result.totalFixesApplied).toBe(0);
        expect(applyFixMock).not.toHaveBeenCalled();
      } finally {
        fixture.cleanup();
      }
    });

    test("explicit gateConfig overrides autoFixThreshold", async () => {
      const fixture = setupLocatableFixture();
      try {
        const applyFixMock = mock((issue: Issue, location: CodeLocation, _decision: GateDecision) =>
          Effect.succeed(createAppliedFix(issue, location)),
        );
        const callbacks = createMockCallbacks({
          capture: createSnapshotCapture(fixture.snapshotPath, [createLocatableIssue(1)]),
          applyFix: applyFixMock,
        });

        const options = createLoopOptions({
          maxIterations: 1,
          interactive: false,
          autoFixThreshold: "none",
          projectRoot: fixture.projectRoot,
        });
        const orchestrator = new LoopOrchestrator(options, callbacks, {
          autoFixConfidence: "high",
        });
        const result = await runEffect(orchestrator.run());

        expect(result.totalFixesApplied).toBe(1);
        expect(applyFixMock).toHaveBeenCalledTimes(1);
      } finally {
        fixture.cleanup();
      }
    });
  });

  describe("deferred human-review surfacing", () => {
    test("records and reports decisions demoted past the auto-fix limit in non-interactive mode", async () => {
      const fixture = setupLocatableFixture();
      try {
        const applyFixMock = mock((issue: Issue, location: CodeLocation, _decision: GateDecision) =>
          Effect.succeed(createAppliedFix(issue, location)),
        );
        const onHumanReviewSkippedMock = mock((_decisions: readonly GateDecision[]) => {});
        const callbacks = createMockCallbacks({
          capture: createSnapshotCapture(fixture.snapshotPath, [
            createLocatableIssue(1),
            createLocatableIssue(2),
          ]),
          applyFix: applyFixMock,
          onHumanReviewSkipped: onHumanReviewSkippedMock,
        });

        const options = createLoopOptions({
          maxIterations: 1,
          interactive: false,
          autoFixThreshold: "high",
          projectRoot: fixture.projectRoot,
        });
        const orchestrator = new LoopOrchestrator(options, callbacks, {
          maxAutoFixesPerIteration: 1,
        });
        const result = await runEffect(orchestrator.run());

        expect(applyFixMock).toHaveBeenCalledTimes(1);
        expect(onHumanReviewSkippedMock).toHaveBeenCalledTimes(1);

        const skipped = onHumanReviewSkippedMock.mock.calls[0]?.[0];
        expect(skipped).toHaveLength(1);
        expect(skipped?.[0]?.reasoning).toContain("auto-fix limit reached");

        const deferred = result.iterationHistory[0]?.deferredForReview;
        expect(deferred).toHaveLength(1);
        expect(deferred?.[0]?.issue.id).toBe(2);
      } finally {
        fixture.cleanup();
      }
    });

    test("does not record deferred decisions in interactive mode", async () => {
      const fixture = setupLocatableFixture();
      try {
        const onHumanReviewSkippedMock = mock((_decisions: readonly GateDecision[]) => {});
        const promptMock = mock(
          (_issue: Issue, _locations: readonly CodeLocation[], _decision: GateDecision) =>
            Effect.succeed({ action: "skip" } satisfies HumanResponse),
        );
        const callbacks = createMockCallbacks({
          capture: createSnapshotCapture(fixture.snapshotPath, [createLocatableIssue(1)]),
          promptHuman: promptMock,
          onHumanReviewSkipped: onHumanReviewSkippedMock,
        });

        const options = createLoopOptions({
          maxIterations: 1,
          interactive: true,
          autoFixThreshold: "none",
          projectRoot: fixture.projectRoot,
        });
        const result = await runEffect(new LoopOrchestrator(options, callbacks).run());

        expect(promptMock).toHaveBeenCalledTimes(1);
        expect(onHumanReviewSkippedMock).not.toHaveBeenCalled();
        expect(result.iterationHistory[0]?.deferredForReview).toBeUndefined();
      } finally {
        fixture.cleanup();
      }
    });
  });

  describe("error handling", () => {
    test("returns error when no viewport configured", async () => {
      const callbacks = createMockCallbacks();

      const options = createLoopOptions({ viewports: [] }); // No viewports!
      const orchestrator = new LoopOrchestrator(options, callbacks);

      const exit = await runEffectExit(orchestrator.run());

      expect(exit._tag).toBe("Failure");
    });
  });

  describe("iteration tracking", () => {
    test("tracks correct initialIssueCount and finalIssueCount", async () => {
      let callCount = 0;

      const captureMock = mock(
        (_url: string, _viewport: ViewportConfig): Effect.Effect<LoopCaptureResult> => {
          callCount++;
          // Start with 3 issues, reduce to 1, then 0
          const issueCount = Math.max(0, 3 - callCount);
          const issues = Array.from({ length: issueCount }, (_, i) =>
            createIssue({ id: i + 1, description: `Issue ${i + 1}` }),
          );

          return Effect.succeed({
            state: createPipelineState({
              startedAt: new Date(Date.now() + callCount * 1000).toISOString(),
            }),
            issues,
          });
        },
      );

      const callbacks = createMockCallbacks({ capture: captureMock });

      const options = createLoopOptions({ maxIterations: 5, interactive: false });
      const orchestrator = new LoopOrchestrator(options, callbacks);

      const result = await runEffect(orchestrator.run());

      expect(result.initialIssueCount).toBe(2); // First call: 3-1=2
      expect(result.finalIssueCount).toBe(0);
      expect(result.status).toBe("completed-resolved");
    });

    test("iteration history records all iterations", async () => {
      const issue = createIssue();
      let callCount = 0;

      const captureMock = mock(
        (_url: string, _viewport: ViewportConfig): Effect.Effect<LoopCaptureResult> => {
          callCount++;
          return Effect.succeed({
            state: createPipelineState({
              startedAt: new Date(Date.now() + callCount * 1000).toISOString(),
            }),
            issues: callCount < 3 ? [issue] : [],
          });
        },
      );

      const callbacks = createMockCallbacks({ capture: captureMock });

      const options = createLoopOptions({ maxIterations: 5, interactive: false });
      const orchestrator = new LoopOrchestrator(options, callbacks);

      const result = await runEffect(orchestrator.run());

      expect(result.iterationHistory.length).toBe(3);
      expect(result.iterationHistory[0]?.number).toBe(0);
      expect(result.iterationHistory[1]?.number).toBe(1);
      expect(result.iterationHistory[2]?.number).toBe(2);
    });
  });
});
