/**
 * Boundary tests for runLoop + LoopPorts.
 *
 * Covers the paths that were untestable with the old orchestrator callbacks:
 * the real fix-port path, dry-run fix synthesis, review skipping/aborting,
 * the explicit DOM contract, persist fail-fast, and the real dom-tracer
 * locate adapter against a temp project.
 */

import type { DOMSnapshot, Issue } from "../core/types.js";
import { describe, expect, test } from "bun:test";
import { Effect, Exit } from "effect";
import assert from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runEffect, runEffectExit } from "../testing/effect-helpers.js";
import {
  createCaptureOutcome,
  createCodeLocation,
  createIssue,
  createLoopOptions,
} from "../testing/factories.js";
import { createLoopPorts } from "../testing/mocks/loop-ports.js";
import { createDomTracerLocate } from "./adapters/dom-tracer-locate.js";
import { SIMULATED_FIX_DIFF } from "./engine.js";
import { runLoop } from "./run.js";
import { LoopError } from "./types.js";

function distinctIssue(id: number): Issue {
  return createIssue({ id, description: `Distinct issue number ${id} with words w${id}a w${id}b` });
}

describe("runLoop boundary", () => {
  test("real fix port resolves issues → completed-resolved (dryRun: false)", async () => {
    const { ports, recorded } = createLoopPorts({
      captures: [
        createCaptureOutcome({ issues: [distinctIssue(1)] }),
        createCaptureOutcome({ issues: [] }),
      ],
      locations: [createCodeLocation({ confidence: "high", file: "single.liquid" })],
    });

    const result = await runEffect(
      runLoop(
        createLoopOptions({
          maxIterations: 5,
          interactive: false,
          autoFixThreshold: "high",
          dryRun: false,
        }),
        ports,
      ),
    );

    expect(result.status).toBe("completed-resolved");
    expect(result.iterations).toBe(2);
    expect(recorded.fixes).toHaveLength(1);
    const appliedFix = result.iterationHistory[0]?.fixesApplied[0];
    expect(appliedFix?.location.file).toBe("single.liquid");
    expect(appliedFix?.diff).toBeUndefined();
  });

  test("dry-run + unchanged verdict → completed-no-improvement, fix port never called", async () => {
    const issue = createIssue({ id: 1, description: "Persistent overlap on the hero banner" });
    const { ports, recorded } = createLoopPorts({
      captures: [
        createCaptureOutcome({ issues: [issue] }),
        createCaptureOutcome({ issues: [issue] }),
      ],
      locations: [createCodeLocation({ confidence: "high", file: "single.liquid" })],
    });

    const result = await runEffect(
      runLoop(
        createLoopOptions({
          maxIterations: 5,
          interactive: false,
          autoFixThreshold: "high",
          dryRun: true,
        }),
        ports,
      ),
    );

    expect(result.status).toBe("completed-no-improvement");
    expect(result.iterations).toBe(2);
    expect(recorded.fixes).toHaveLength(0);

    const simulated = result.iterationHistory[0]?.fixesApplied[0];
    expect(simulated?.diff).toBe(SIMULATED_FIX_DIFF);
    expect(simulated?.action).toBe("auto");
  });

  test("non-interactive + medium-confidence locations → HumanReviewSkipped, review never called", async () => {
    const { ports, recorded } = createLoopPorts({
      captures: [createCaptureOutcome({ issues: [createIssue({ id: 1, severity: "high" })] })],
      locations: [createCodeLocation({ confidence: "medium", file: "single.liquid" })],
    });

    await runEffect(
      runLoop(
        createLoopOptions({ maxIterations: 1, interactive: false, autoFixThreshold: "high" }),
        ports,
      ),
    );

    const skipped = recorded.events.filter((e) => e._tag === "HumanReviewSkipped");
    expect(skipped).toHaveLength(1);
    expect(recorded.reviews).toHaveLength(0);
    expect(recorded.fixes).toHaveLength(0);
  });

  test("interactive + scripted abort response → status aborted", async () => {
    const { ports, recorded } = createLoopPorts({
      captures: [createCaptureOutcome({ issues: [createIssue({ id: 1, severity: "high" })] })],
      locations: [createCodeLocation({ confidence: "medium", file: "single.liquid" })],
      reviewResponses: [{ action: "abort" }],
    });

    const result = await runEffect(
      runLoop(
        createLoopOptions({ maxIterations: 5, interactive: true, autoFixThreshold: "high" }),
        ports,
      ),
    );

    expect(result.status).toBe("aborted");
    expect(result.iterations).toBe(1);
    expect(recorded.reviews).toHaveLength(1);
    // Abort skips verification for the final iteration
    expect(result.iterationHistory[0]?.verification).toBeUndefined();
  });

  test("dom: undefined → DomSnapshotUnavailable event, locate still called", async () => {
    const { ports, recorded } = createLoopPorts({
      captures: [createCaptureOutcome({ issues: [distinctIssue(1)], dom: undefined })],
    });

    await runEffect(runLoop(createLoopOptions({ maxIterations: 1, interactive: false }), ports));

    const events = recorded.events.filter((e) => e._tag === "DomSnapshotUnavailable");
    expect(events).toHaveLength(1);
    assert(events[0]?._tag === "DomSnapshotUnavailable");
    expect(events[0].iteration).toBe(0);
    expect(recorded.locates).toHaveLength(1);
    expect(recorded.locates[0]?.dom).toBeUndefined();
  });

  test("dom present → no DomSnapshotUnavailable event, locate receives the snapshot", async () => {
    const dom = createDomSnapshot();
    const { ports, recorded } = createLoopPorts({
      captures: [createCaptureOutcome({ issues: [distinctIssue(1)], dom })],
    });

    await runEffect(runLoop(createLoopOptions({ maxIterations: 1, interactive: false }), ports));

    expect(recorded.events.filter((e) => e._tag === "DomSnapshotUnavailable")).toHaveLength(0);
    expect(recorded.locates[0]?.dom).toBe(dom);
  });

  test("persist failure fails the loop with LoopError phase 'persist' (fail-fast)", async () => {
    const { ports, recorded } = createLoopPorts(
      {},
      {
        persist: () => Effect.fail(new LoopError({ phase: "persist", detail: "disk full" })),
      },
    );

    const exit = await runEffectExit(runLoop(createLoopOptions({ maxIterations: 1 }), ports));

    assert(Exit.isFailure(exit));
    assert(exit.cause._tag === "Fail");
    const error = exit.cause.error;
    assert(error instanceof LoopError);
    expect(error.phase).toBe("persist");
    // Fail-fast: completion is never reported when persistence fails
    expect(recorded.events.filter((e) => e._tag === "LoopCompleted")).toHaveLength(0);
  });

  test("max iterations exhausted → completed-max-iterations", async () => {
    const { ports } = createLoopPorts({
      captures: [
        createCaptureOutcome({ issues: [distinctIssue(1)] }),
        createCaptureOutcome({ issues: [distinctIssue(2)] }),
        createCaptureOutcome({ issues: [distinctIssue(3)] }),
      ],
    });

    const result = await runEffect(
      runLoop(createLoopOptions({ maxIterations: 3, interactive: false }), ports),
    );

    expect(result.status).toBe("completed-max-iterations");
    expect(result.iterations).toBe(3);
  });

  describe("dom-tracer locate adapter integration", () => {
    test("real adapter resolves a locatable issue to a single-file high-confidence fix", async () => {
      const fixture = setupLocatableFixture();
      try {
        const { ports, recorded } = createLoopPorts(
          {
            captures: [
              createCaptureOutcome({
                issues: [createIssue({ id: 1, region: { x: 0, y: 0, width: 200, height: 200 } })],
                dom: fixture.dom,
              }),
            ],
          },
          { locate: createDomTracerLocate() },
        );

        const result = await runEffect(
          runLoop(
            createLoopOptions({
              maxIterations: 1,
              interactive: false,
              autoFixThreshold: "high",
              dryRun: false,
              projectRoot: fixture.projectRoot,
            }),
            ports,
          ),
        );

        expect(result.totalFixesApplied).toBe(1);
        expect(recorded.fixes).toHaveLength(1);
        expect(recorded.fixes[0]?.location.file).toEndWith("hero.liquid");
        expect(recorded.fixes[0]?.location.confidence).toBe("high");
      } finally {
        fixture.cleanup();
      }
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Fixtures
// ═══════════════════════════════════════════════════════════════════════════

function createDomSnapshot(): DOMSnapshot {
  return {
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
}

/**
 * Temp project where the DOM tracer resolves the "#hero-banner" element to a
 * high-confidence single-file location (one .liquid file).
 */
function setupLocatableFixture(): {
  projectRoot: string;
  dom: DOMSnapshot;
  cleanup: () => void;
} {
  const dir = mkdtempSync(join(tmpdir(), "loop-boundary-test-"));
  const projectRoot = join(dir, "project");
  mkdirSync(projectRoot);
  writeFileSync(
    join(projectRoot, "hero.liquid"),
    '<div id="hero-banner" class="hero">Hero</div>\n',
  );

  return {
    projectRoot,
    dom: createDomSnapshot(),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}
