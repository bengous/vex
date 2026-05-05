import type { AnalysisResult, BoundingBox, ImageArtifact, Issue } from "./types.js";
import { cellRangeToPixels } from "./overlays.js";

export type ReviewIssue = {
  readonly id: number;
  readonly severity: Issue["severity"];
  readonly title: string;
  readonly description: string;
  readonly suggestedFix?: string;
  readonly region: BoundingBox;
  readonly sourceRegion: Issue["region"];
  readonly regionWasClamped: boolean;
  readonly marker: {
    readonly x: number;
    readonly y: number;
  };
  readonly cropPath?: string;
};

export type ReviewModel = {
  readonly image: {
    readonly width: number;
    readonly height: number;
  };
  readonly source: {
    readonly imagePath: string;
    readonly annotatedImagePath?: string;
    readonly url?: string;
    readonly provider: string;
    readonly model: string;
    readonly durationMs: number;
    readonly viewport?: ImageArtifact["metadata"]["viewport"];
  };
  readonly issues: readonly ReviewIssue[];
};

export type BuildReviewModelInput = {
  readonly analysis: AnalysisResult;
  readonly image: ImageArtifact;
  readonly annotatedImagePath?: string;
  readonly cropPaths?: ReadonlyMap<number, string>;
};

function toTitle(description: string): string {
  const trimmed = description.trim();
  const firstSentence = trimmed.match(/^.*?[.!?](?:\s|$)/)?.[0]?.trim();
  return firstSentence !== undefined && firstSentence.length > 0 ? firstSentence : trimmed;
}

function regionToBoundingBox(region: Issue["region"]): BoundingBox {
  if (typeof region === "string") {
    return cellRangeToPixels(region);
  }

  return region;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function clampRegion(region: BoundingBox, image: { width: number; height: number }): BoundingBox {
  const maxX = Math.max(0, image.width - 1);
  const maxY = Math.max(0, image.height - 1);
  const x = clampNumber(region.x, 0, maxX);
  const y = clampNumber(region.y, 0, maxY);
  const right = clampNumber(region.x + region.width, 0, image.width);
  const bottom = clampNumber(region.y + region.height, 0, image.height);

  return {
    x,
    y,
    width: Math.min(Math.max(1, right - x), image.width - x),
    height: Math.min(Math.max(1, bottom - y), image.height - y),
  };
}

function sameRegion(a: BoundingBox, b: BoundingBox): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function markerFor(region: BoundingBox): { readonly x: number; readonly y: number } {
  return {
    x: Math.round(region.x + region.width / 2),
    y: Math.round(region.y + region.height / 2),
  };
}

export function buildReviewModel(input: BuildReviewModelInput): ReviewModel {
  const image = {
    width: input.image.metadata.width,
    height: input.image.metadata.height,
  };

  return {
    image,
    source: {
      imagePath: input.image.path,
      ...(input.annotatedImagePath !== undefined
        ? { annotatedImagePath: input.annotatedImagePath }
        : {}),
      ...(input.image.metadata.url !== undefined ? { url: input.image.metadata.url } : {}),
      provider: input.analysis.provider,
      model: input.analysis.model,
      durationMs: input.analysis.durationMs,
      ...(input.image.metadata.viewport !== undefined
        ? { viewport: input.image.metadata.viewport }
        : {}),
    },
    issues: input.analysis.issues.map((issue) => {
      const sourceBox = regionToBoundingBox(issue.region);
      const region = clampRegion(sourceBox, image);
      const cropPath = input.cropPaths?.get(issue.id);
      return {
        id: issue.id,
        severity: issue.severity,
        title: toTitle(issue.description),
        description: issue.description,
        ...(issue.suggestedFix !== undefined ? { suggestedFix: issue.suggestedFix } : {}),
        region,
        sourceRegion: issue.region,
        regionWasClamped: !sameRegion(sourceBox, region),
        marker: markerFor(region),
        ...(cropPath !== undefined ? { cropPath } : {}),
      };
    }),
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function severityLabel(severity: ReviewIssue["severity"]): string {
  switch (severity) {
    case "high":
      return "High";
    case "medium":
      return "Medium";
    case "low":
      return "Low";
  }
}

export function renderReviewHtml(
  model: ReviewModel,
  paths: {
    readonly imagePath: string;
    readonly annotatedImagePath?: string;
    readonly dataPath: string;
  },
): string {
  const issueItems = model.issues
    .map((issue) => {
      const crop = issue.cropPath;
      return `<article class="issue issue-${issue.severity}" id="issue-${issue.id}">
  <header>
    <span class="marker">${issue.id}</span>
    <div>
      <h2>${escapeHtml(issue.title)}</h2>
      <p class="meta">${severityLabel(issue.severity)} · x:${issue.region.x}, y:${issue.region.y}, w:${issue.region.width}, h:${issue.region.height}${issue.regionWasClamped ? " · bounded" : ""}</p>
    </div>
  </header>
  ${crop !== undefined ? `<a href="${escapeHtml(crop)}"><img src="${escapeHtml(crop)}" alt="Crop for issue ${issue.id}" /></a>` : ""}
  <p>${escapeHtml(issue.description)}</p>
  ${issue.suggestedFix !== undefined ? `<p><strong>Suggested fix:</strong> ${escapeHtml(issue.suggestedFix)}</p>` : ""}
</article>`;
    })
    .join("\n");

  const markers = model.issues
    .map(
      (issue) =>
        `<a href="#issue-${issue.id}" aria-label="Issue ${issue.id}">
  <rect class="region region-${issue.severity}" x="${issue.region.x}" y="${issue.region.y}" width="${issue.region.width}" height="${issue.region.height}" />
  <circle class="pin pin-${issue.severity}" cx="${issue.marker.x}" cy="${issue.marker.y}" r="15" />
  <text class="pin-label" x="${issue.marker.x}" y="${issue.marker.y + 5}" text-anchor="middle">${issue.id}</text>
</a>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Vex Review</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; background: #f6f4ef; color: #151515; font: 14px/1.45 system-ui, sans-serif; }
    main { width: min(1280px, calc(100% - 32px)); margin: 0 auto; padding: 24px 0; }
    .layout { display: grid; grid-template-columns: minmax(320px, max-content) minmax(280px, 1fr); gap: 20px; align-items: start; }
    .canvas { position: sticky; top: 16px; width: ${model.image.width}px; max-width: 100%; }
    .shot { display: block; width: 100%; height: auto; border: 1px solid #cfc8bc; background: white; }
    .overlay { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
    .overlay a { pointer-events: auto; }
    .pin { stroke: #fff; stroke-width: 3; filter: drop-shadow(0 0 1px #111) drop-shadow(0 0 2px #111); }
    .pin-label { fill: #fff; font-size: 14px; font-weight: 800; font-family: system-ui, sans-serif; pointer-events: none; }
    .region { fill: transparent; stroke-width: 3; }
    .pin-high, .region-high { fill: #dc2626; stroke: #dc2626; }
    .pin-medium, .region-medium { fill: #d97706; stroke: #d97706; }
    .pin-low, .region-low { fill: #2563eb; stroke: #2563eb; }
    .region-high { fill: rgba(220, 38, 38, 0.12); }
    .region-medium { fill: rgba(217, 119, 6, 0.12); }
    .region-low { fill: rgba(37, 99, 235, 0.12); }
    .panel { display: grid; gap: 12px; }
    .issue { background: #fffdf9; border: 1px solid #d8d1c6; padding: 12px; }
    .issue header { display: flex; gap: 10px; align-items: start; }
    .issue h2 { margin: 0; font-size: 16px; }
    .issue p { margin: 8px 0 0; }
    .issue img { display: block; width: 100%; max-width: 360px; margin-top: 10px; border: 1px solid #d8d1c6; background: white; }
    .marker { display: grid; place-items: center; min-width: 28px; height: 28px; border-radius: 999px; background: #111; color: #fff; font-weight: 800; }
    .meta { color: #625f59; font-size: 12px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    @media (max-width: 860px) {
      .layout { grid-template-columns: 1fr; }
      .canvas { position: relative; top: auto; }
    }
  </style>
</head>
<body>
  <main>
    <h1>Vex Review</h1>
    <p>${model.issues.length} issue${model.issues.length === 1 ? "" : "s"} · ${escapeHtml(model.source.provider)}/${escapeHtml(model.source.model)} · <a href="${escapeHtml(paths.dataPath)}">raw review data</a>${model.source.url !== undefined ? ` · <a href="${escapeHtml(model.source.url)}">source URL</a>` : ""}</p>
    <div class="layout">
      <section class="canvas" aria-label="Annotated screenshot overview">
        <img class="shot" src="${escapeHtml(paths.imagePath)}" alt="Screenshot under review" />
        <svg class="overlay" viewBox="0 0 ${model.image.width} ${model.image.height}" aria-hidden="true">
          ${markers}
        </svg>
        ${paths.annotatedImagePath !== undefined ? `<p><a href="${escapeHtml(paths.annotatedImagePath)}">Legacy annotated PNG</a></p>` : ""}
      </section>
      <section class="panel" aria-label="Issue list">
        ${issueItems}
      </section>
    </div>
  </main>
</body>
</html>`;
}
