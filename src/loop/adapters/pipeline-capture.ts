/**
 * Default capture adapter: runs the simple-analysis pipeline and fulfills the
 * explicit DOM contract of CaptureOutcome.
 *
 * This is the only loop module that imports from src/pipeline/. The implicit
 * "scan PipelineState.artifacts for a dom-snapshot" coupling lives here, at
 * the boundary, instead of inside the engine.
 */

import type { FullPageScrollFixOptions, PlaceholderMediaOptions } from "../../core/capture.js";
import type { DOMSnapshot } from "../../core/types.js";
import type { LoopPorts } from "../types.js";
import { Effect } from "effect";
import { loadDOMSnapshotFromPath } from "../../core/dom-snapshot-loader.js";
import { simpleAnalysis } from "../../pipeline/presets.js";
import { runPipeline } from "../../pipeline/runtime.js";
import { LoopError } from "../types.js";

export type PipelineCaptureConfig = {
  readonly provider: string;
  readonly model?: string | undefined;
  readonly placeholderMedia?: PlaceholderMediaOptions | undefined;
  readonly fullPageScrollFix?: FullPageScrollFixOptions | undefined;
};

/**
 * Create the default capture port backed by the analysis pipeline.
 * Each capture creates its own sub-session directory under `sessionDir`.
 *
 * A missing or unparseable DOM snapshot is declared degradation
 * (`dom: undefined`), not a failure: the engine emits DomSnapshotUnavailable
 * and locate runs without DOM context.
 */
export function createPipelineCapture(
  sessionDir: string,
  config: PipelineCaptureConfig,
): LoopPorts["capture"] {
  return (spec) =>
    Effect.gen(function* () {
      const pipeline = simpleAnalysis(
        spec.url,
        spec.viewport,
        config.provider,
        config.model,
        undefined,
        config.placeholderMedia,
        config.fullPageScrollFix,
      );

      const state = yield* runPipeline(pipeline, sessionDir).pipe(
        Effect.mapError((e) => new LoopError({ phase: "capture", detail: e.message, cause: e })),
      );

      const domArtifactPath = Object.values(state.artifacts).find(
        (a) => a.type === "dom-snapshot",
      )?.path;

      let dom: DOMSnapshot | undefined;
      if (domArtifactPath !== undefined) {
        const domResult = yield* Effect.tryPromise({
          try: async () => loadDOMSnapshotFromPath(domArtifactPath),
          catch: (e: unknown) =>
            new LoopError({
              phase: "capture",
              detail: `Failed to load DOM snapshot: ${e instanceof Error ? e.message : String(e)}`,
              cause: e,
            }),
        });
        dom = domResult.snapshot ?? undefined;
      }

      return { issues: state.issues, dom, captureDir: state.sessionDir };
    });
}
