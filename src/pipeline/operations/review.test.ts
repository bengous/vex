import type { AnalysisResult } from "../../core/types.js";
import { beforeAll, describe, expect, test } from "bun:test";
import { Exit } from "effect";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { runEffectExit } from "../../testing/effect-helpers.js";
import {
  createMockContext,
  createMockImageArtifact,
} from "../../testing/mocks/pipeline-context.js";
import { reviewOperation } from "./review.js";

describe("reviewOperation", () => {
  let testDir: string;
  let imagePath: string;
  let annotatedImagePath: string;

  beforeAll(async () => {
    testDir = mkdtempSync(join(tmpdir(), "review-operation-"));
    imagePath = join(testDir, "input.png");
    annotatedImagePath = join(testDir, "annotated.png");

    await sharp({
      create: {
        width: 320,
        height: 568,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toFile(imagePath);

    await sharp(imagePath).toFile(annotatedImagePath);
  });

  function createAnalysis(): AnalysisResult {
    return {
      provider: "codex-cli",
      model: "gpt-5.4",
      durationMs: 250,
      response: '{"issues":[]}',
      issues: [
        {
          id: 1,
          severity: "high",
          description: "Hero text is clipped on the right edge.",
          region: { x: 260, y: 100, width: 120, height: 80 },
          suggestedFix: "Reduce mobile heading size.",
        },
      ],
    };
  }

  test("writes a static review artifact with bounded issues, raw data, and crops", async () => {
    const ctx = createMockContext({ sessionDir: testDir });

    const exit = await runEffectExit(
      reviewOperation.execute(
        {
          image: createMockImageArtifact({ path: imagePath, width: 320, height: 568 }),
          annotatedImage: createMockImageArtifact({
            path: annotatedImagePath,
            width: 320,
            height: 568,
          }),
          result: createAnalysis(),
        },
        {},
        ctx,
      ),
    );

    expect(Exit.isSuccess(exit)).toBe(true);
    if (Exit.isSuccess(exit)) {
      const artifact = exit.value.artifacts.review;
      expect(artifact.type).toBe("review");
      expect(artifact.metadata.issueCount).toBe(1);
      expect(existsSync(artifact.path)).toBe(true);

      const html = readFileSync(artifact.path, "utf8");
      expect(html).toContain("Hero text is clipped");
      expect(html).toContain("issue-1");
      expect(html).toContain("10-review-data.json");
      expect(html).toContain("review-crops/issue-1.png");

      const dataPath = join(testDir, "10-review-data.json");
      expect(existsSync(dataPath)).toBe(true);
      const data = JSON.parse(readFileSync(dataPath, "utf8"));
      expect(data.issues[0].region).toEqual({ x: 260, y: 100, width: 60, height: 80 });
      expect(data.issues[0].regionWasClamped).toBe(true);
      expect(data.issues[0].cropPath).toBe("review-crops/issue-1.png");

      const cropPath = join(testDir, "review-crops/issue-1.png");
      expect(existsSync(cropPath)).toBe(true);
      const cropMeta = await sharp(cropPath).metadata();
      expect(cropMeta.width).toBeGreaterThan(0);
      expect(cropMeta.height).toBeGreaterThan(0);
    }
  });
});
