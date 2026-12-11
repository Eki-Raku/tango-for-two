import assert from "node:assert/strict";
import { chmod } from "node:fs/promises";
import { join } from "node:path";

import AxeBuilder from "@axe-core/playwright";

import {
  ARTIFACT_DIR,
  ensureArtifactDirectory,
} from "./core-journey-fixture.mjs";

function safeArtifactName(value) {
  return String(value || "page")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "page";
}

/** @param {ConstructorParameters<typeof AxeBuilder>[0]["page"]} page
 * @param {{ label?: string, requireMain?: boolean, axeExclude?: string[] }} [options]
 */
export async function assertCoreJourneyAccessibility(page, {
  label,
  requireMain = true,
  axeExclude = [],
} = {}) {
  const report = await page.evaluate(({ requireMainLandmark }) => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return (
        style.display !== "none"
        && style.visibility !== "hidden"
        && style.opacity !== "0"
        && rect.width > 0
        && rect.height > 0
      );
    };
    const accessibleName = (element) => {
      const ariaLabel = element.getAttribute("aria-label");
      if (ariaLabel?.trim()) return ariaLabel.trim();
      const labelledBy = element.getAttribute("aria-labelledby");
      if (labelledBy) {
        const value = labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent || "")
          .join(" ")
          .trim();
        if (value) return value;
      }
      const title = element.getAttribute("title");
      if (title?.trim()) return title.trim();
      if (
        element instanceof HTMLInputElement
        || element instanceof HTMLTextAreaElement
        || element instanceof HTMLSelectElement
      ) {
        const labels = Array.from(element.labels || [])
          .map((label) => (
            label.getAttribute("aria-label")
            || label.getAttribute("title")
            || label.textContent
            || ""
          ))
          .join(" ")
          .trim();
        if (labels) return labels;
        const placeholder = element.getAttribute("placeholder");
        if (placeholder?.trim()) return placeholder.trim();
      }
      return (element.textContent || "").trim();
    };

    const issues = [];
    if (!document.documentElement.lang.trim()) issues.push("html-lang-missing");
    if (requireMainLandmark && !document.querySelector("main")) {
      issues.push("main-landmark-missing");
    }

    const ids = new Map();
    for (const element of document.querySelectorAll("[id]")) {
      const id = element.id.trim();
      if (!id) continue;
      ids.set(id, (ids.get(id) || 0) + 1);
    }
    const duplicateIdCount = Array.from(ids.values())
      .filter((count) => count > 1)
      .length;
    if (duplicateIdCount) issues.push(`duplicate-id:${duplicateIdCount}`);

    const interactiveSelector = [
      "button",
      "a[href]",
      "input",
      "select",
      "textarea",
      "[role='button']",
      "[role='link']",
      "[role='checkbox']",
      "[role='switch']",
      "[role='tab']",
    ].join(",");
    const unnamedInteractives = Array.from(
      document.querySelectorAll(interactiveSelector),
    ).filter((element) => visible(element) && !accessibleName(element));
    const unnamedInteractiveCount = unnamedInteractives.length;
    if (unnamedInteractiveCount) {
      issues.push(`unnamed-interactive:${unnamedInteractiveCount}`);
    }

    const missingAltCount = Array.from(document.querySelectorAll("img"))
      .filter((image) => visible(image) && !image.hasAttribute("alt"))
      .length;
    if (missingAltCount) issues.push(`image-alt-missing:${missingAltCount}`);

    const viewportOverflow = Math.max(
      document.documentElement.scrollWidth,
      document.body?.scrollWidth || 0,
    ) - window.innerWidth;
    if (viewportOverflow > 2) {
      issues.push(`horizontal-overflow:${Math.ceil(viewportOverflow)}`);
    }

    return {
      issue_codes: issues,
      visible_interactive_count: Array.from(
        document.querySelectorAll(interactiveSelector),
      ).filter(visible).length,
      image_count: Array.from(document.querySelectorAll("img"))
        .filter(visible).length,
      viewport_width: window.innerWidth,
      unnamed_interactive_descriptors: unnamedInteractives.slice(0, 3).map((element) => [
        element.tagName.toLowerCase(),
        element.getAttribute("role") || "native",
        element.getAttribute("data-slot") || "no-slot",
        element.getAttribute("data-variant") || "no-variant",
        element.getAttribute("type") || "no-type",
      ].join("-")),
    };
  }, { requireMainLandmark: requireMain });

  if (report.issue_codes.length > 0) {
    const coreJourneyCode = `SMOKE_${report.issue_codes[0]}_${report.unnamed_interactive_descriptors[0] || ""}`
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "_")
      .slice(0, 150);
    throw Object.assign(new Error(
      `${label || "page"} accessibility/overflow smoke failed: ${report.issue_codes.join(", ")}`,
    ), { coreJourneyCode });
  }
  let axeBuilder = new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]);
  for (const selector of axeExclude) axeBuilder = axeBuilder.exclude(selector);
  const axe = await axeBuilder.analyze();
  const axeViolationCodes = axe.violations.map(
    (violation) => {
      const firstTarget = violation.nodes[0]?.target
        ?.map((part) => String(part).slice(0, 120))
        .join(" > ");
      return `${violation.id}:${violation.nodes.length}${firstTarget ? `:${firstTarget}` : ""}`;
    },
  );
  if (axeViolationCodes.length > 0) {
    const firstTarget = axe.violations[0]?.nodes[0]?.target?.[0] || "UNKNOWN_TARGET";
    const coreJourneyCode = `AXE_${axe.violations[0]?.id || "UNKNOWN"}_${axe.violations[0]?.nodes.length || 0}_${firstTarget}`
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "_")
      .slice(0, 150);
    throw Object.assign(new Error(
      `${label || "page"} WCAG scan failed: ${axeViolationCodes.join(", ")}`,
    ), { coreJourneyCode });
  }
  return {
    ...report,
    axe_violation_codes: axeViolationCodes,
  };
}

/** @param {import("playwright").Page} page
 * @param {{ journey: string, pageName: string, locator?: import("playwright").Locator, maskSensitive?: boolean }} options
 */
export async function captureCriticalPage(page, {
  journey,
  pageName,
  locator,
  maskSensitive = true,
}) {
  await ensureArtifactDirectory();
  const filename = `${safeArtifactName(journey)}-${safeArtifactName(pageName)}.png`;
  const target = join(ARTIFACT_DIR, filename);
  const targetSurface = locator || page;
  await targetSurface.screenshot({
    path: target,
    ...(locator ? {} : { fullPage: false }),
    animations: "disabled",
    ...(maskSensitive ? {
      mask: [
        page.locator("input"),
        page.locator("textarea"),
        page.locator("[data-sensitive='true']"),
      ],
    } : {}),
  });
  await chmod(target, 0o600);
  return filename;
}
