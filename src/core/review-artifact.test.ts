import type { AnalysisResult, ImageArtifact } from "./types.js";
import { describe, expect, test } from "bun:test";
import { buildReviewModel } from "./review-artifact.js";

function createAnalysis(): AnalysisResult {
  return {
    provider: "codex-cli",
    model: "gpt-5.4",
    durationMs: 1200,
    response: '{"issues":[]}',
    issues: [
      {
        id: 1,
        severity: "high",
        description: "Hero heading is clipped on the right edge. Reduce the mobile size.",
        region: { x: 280, y: 40, width: 120, height: 90 },
        suggestedFix: "Reduce the mobile heading size.",
      },
      {
        id: 2,
        severity: "medium",
        description: "Header controls are crowded.",
        region: "B2",
      },
    ],
  };
}

function createImage(): ImageArtifact {
  return {
    _kind: "artifact",
    id: "image-1",
    type: "image",
    path: "/tmp/screenshot.png",
    createdAt: "2026-05-06T00:00:00.000Z",
    createdBy: "test",
    metadata: {
      width: 320,
      height: 568,
      url: "https://example.com",
      viewport: {
        width: 320,
        height: 568,
        deviceScaleFactor: 2,
        isMobile: true,
      },
    },
  };
}

describe("buildReviewModel", () => {
  test("turns analysis issues into bounded review issues with traceability", () => {
    const model = buildReviewModel({
      analysis: createAnalysis(),
      image: createImage(),
      annotatedImagePath: "/tmp/annotated.png",
    });

    expect(model.source.imagePath).toBe("/tmp/screenshot.png");
    expect(model.source.annotatedImagePath).toBe("/tmp/annotated.png");
    expect(model.source.provider).toBe("codex-cli");
    expect(model.source.model).toBe("gpt-5.4");
    expect(model.image).toEqual({ width: 320, height: 568 });

    expect(model.issues).toHaveLength(2);
    expect(model.issues[0]).toMatchObject({
      id: 1,
      marker: { x: 300, y: 85 },
      region: { x: 280, y: 40, width: 40, height: 90 },
      sourceRegion: { x: 280, y: 40, width: 120, height: 90 },
      regionWasClamped: true,
      title: "Hero heading is clipped on the right edge.",
    });
    expect(model.issues[1]).toMatchObject({
      id: 2,
      marker: { x: 260, y: 300 },
      region: { x: 200, y: 200, width: 120, height: 200 },
      sourceRegion: "B2",
      regionWasClamped: true,
      title: "Header controls are crowded.",
    });
  });
});
