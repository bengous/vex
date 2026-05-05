/**
 * Review operation - emits a static human-review artifact for analysis results.
 */

import type { AnalysisResult, ImageArtifact, ReviewArtifact } from "../../core/types.js";
import type { Operation } from "../types.js";
import { Effect } from "effect";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { buildReviewModel, renderReviewHtml } from "../../core/review-artifact.js";
import { OperationError } from "../types.js";

export type ReviewConfig = Record<string, never>;

export type ReviewInput = {
  readonly image: ImageArtifact;
  readonly result: AnalysisResult;
  readonly annotatedImage?: ImageArtifact;
};

export type ReviewOutput = {
  readonly artifacts: {
    readonly review: ReviewArtifact;
  };
};

const REVIEW_HTML_FILENAME = "10-review.html";
const REVIEW_DATA_FILENAME = "10-review-data.json";
const CROPS_DIRNAME = "review-crops";
const CROP_PADDING = 24;

function relativePath(fromDir: string, path: string): string {
  return path.startsWith(`${fromDir}/`) ? path.slice(fromDir.length + 1) : path;
}

function cropBox(
  region: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  },
  image: { readonly width: number; readonly height: number },
): {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
} {
  const left = Math.max(0, Math.floor(region.x - CROP_PADDING));
  const top = Math.max(0, Math.floor(region.y - CROP_PADDING));
  const right = Math.min(image.width, Math.ceil(region.x + region.width + CROP_PADDING));
  const bottom = Math.min(image.height, Math.ceil(region.y + region.height + CROP_PADDING));

  return {
    left,
    top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

export const reviewOperation: Operation<ReviewInput, ReviewOutput, ReviewConfig> = {
  name: "review",
  description: "Generate a static review artifact for analysis results",
  inputSpecs: {
    image: { channel: "artifact", type: "image" },
    result: { channel: "data" },
    annotatedImage: { channel: "artifact", type: "annotated-image", optional: true },
  },
  outputSpecs: {
    review: { channel: "artifact", type: "review" },
  },

  execute: (input, _config, ctx) =>
    Effect.gen(function* () {
      const viewportDir = yield* ctx.getViewportDir().pipe(
        Effect.mapError(
          (e) =>
            new OperationError({
              operation: "review",
              detail: "Failed to get review directory",
              cause: e,
            }),
        ),
      );

      const cropsDir = join(viewportDir, CROPS_DIRNAME);
      yield* Effect.tryPromise({
        try: async () => mkdir(cropsDir, { recursive: true }),
        catch: (e) =>
          new OperationError({
            operation: "review",
            detail: "Failed to create crops directory",
            cause: e,
          }),
      });

      const initialModel = buildReviewModel({
        analysis: input.result,
        image: input.image,
        ...(input.annotatedImage !== undefined
          ? { annotatedImagePath: input.annotatedImage.path }
          : {}),
      });

      const cropEntries = yield* Effect.forEach(initialModel.issues, (issue) =>
        Effect.gen(function* () {
          const filename = `issue-${issue.id}.png`;
          const cropPath = join(cropsDir, filename);
          const box = cropBox(issue.region, initialModel.image);

          yield* Effect.tryPromise({
            try: async () => sharp(input.image.path).extract(box).png().toFile(cropPath),
            catch: (e) =>
              new OperationError({
                operation: "review",
                detail: `Failed to create crop for issue ${issue.id}`,
                cause: e,
              }),
          });

          return [issue.id, `${CROPS_DIRNAME}/${filename}`] as const;
        }),
      );

      const cropPaths = new Map(cropEntries);
      const model = buildReviewModel({
        analysis: input.result,
        image: input.image,
        ...(input.annotatedImage !== undefined
          ? { annotatedImagePath: input.annotatedImage.path }
          : {}),
        cropPaths,
      });

      const dataPath = join(viewportDir, REVIEW_DATA_FILENAME);
      yield* Effect.tryPromise({
        try: async () => Bun.write(dataPath, JSON.stringify(model, null, 2)),
        catch: (e) =>
          new OperationError({
            operation: "review",
            detail: "Failed to save review data",
            cause: e,
          }),
      });

      const html = renderReviewHtml(model, {
        imagePath: relativePath(viewportDir, input.image.path),
        ...(input.annotatedImage !== undefined
          ? { annotatedImagePath: relativePath(viewportDir, input.annotatedImage.path) }
          : {}),
        dataPath: REVIEW_DATA_FILENAME,
      });

      const reviewPath = join(viewportDir, REVIEW_HTML_FILENAME);
      yield* Effect.tryPromise({
        try: async () => Bun.write(reviewPath, html),
        catch: (e) =>
          new OperationError({
            operation: "review",
            detail: "Failed to save review HTML",
            cause: e,
          }),
      });

      const artifact = ctx.createArtifact<ReviewArtifact>({
        type: "review",
        path: reviewPath,
        createdBy: "review",
        metadata: {
          issueCount: model.issues.length,
          cropCount: model.issues.length,
          dataPath,
        },
      });

      return { artifacts: { review: artifact } };
    }),
};
