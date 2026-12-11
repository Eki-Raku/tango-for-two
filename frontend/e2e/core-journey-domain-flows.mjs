// Core Journey 关键页面验收场景。
// 自 core-journey-domain.mjs 连续切分；经其再导出，消费者 import 面不变。
import assert from "node:assert/strict";

import { assertCoreJourneyAccessibility, captureCriticalPage } from "./core-journey-a11y.mjs";

export async function verifyCriticalPages(page, {
  origin,
  journeyName,
  roleName,
}) {
  const pages = [
    {
      name: "chat",
      path: "/chat",
      ready: () => page.getByRole("log", { name: `与${roleName}的对话` }),
    },
    {
      name: "schedule",
      path: "/schedule",
      ready: () => page.getByRole("region", { name: "今日日程", exact: true }),
    },
    {
      name: "memory",
      path: "/memory",
      ready: () => page.getByLabel("记忆关系图谱"),
    },
    {
      name: "diary",
      path: "/diary",
      ready: () => page.getByRole("heading", { name: "日记", exact: true }),
    },
    {
      name: "roles",
      path: "/roles",
      ready: () => page.getByRole("heading", { name: "角色", exact: true }),
    },
    {
      name: "settings",
      path: "/settings",
      ready: () => page.getByRole("navigation", { name: "设置目录", exact: true }),
      verify: async () => {
        if (journeyName === "mobile") {
          await page.getByRole("button", { name: "外观", exact: true }).click();
        }
        await page.getByRole("region", { name: "外观", exact: true }).waitFor();
        assert.equal(await page.getByRole("button", { name: "保存 Provider 配置", exact: true }).count(), 0);
      },
    },
    {
      name: "settings-models-link",
      path: "/settings?tab=models",
      ready: () => (journeyName === "mobile"
        ? page.getByRole("button", { name: "设置目录", exact: true })
        : page.getByRole("navigation", { name: "设置目录", exact: true })),
      verify: async () => {
        await page.getByRole("region", { name: "模型与网关", exact: true }).waitFor();
      },
    },
    {
      name: "tasks",
      path: "/tasks",
      ready: () => page.getByRole("heading", { name: "任务", exact: true }),
      verify: async () => {
        await page.getByText(`${roleName}的关系边界调整`, { exact: true }).waitFor({
          timeout: 30_000,
        });
        await page.getByText(`${roleName}的回复未完成`, { exact: true }).waitFor({
          timeout: 30_000,
        });
      },
    },
  ];
  for (const item of pages) {
    let boundaryError = Promise.resolve("");
    function captureBoundaryError(message) {
      if (message.type() !== "error" || !message.text().startsWith("Uncaught error:")) return;
      const error = message.args()[1];
      boundaryError = error?.evaluate(value => {
        if (value?.message?.includes("Maximum update depth exceeded")) return "UPDATE_DEPTH";
        if (value?.message?.includes("Rendered fewer hooks") || value?.message?.includes("Rendered more hooks")) return "HOOK_ORDER";
        if (value?.name === "RangeError" && value.message?.includes("Invalid time")) return "INVALID_TIME";
        if (value?.name === "TypeError") return "TYPE_ERROR";
        return "RENDER_ERROR";
      }).catch(() => "") ?? Promise.resolve("");
    }
    page.on("console", captureBoundaryError);
    try {
      await page.goto(`${origin}${item.path}`, { waitUntil: "domcontentloaded" });
      try {
        await item.prepare?.();
        await item.ready().waitFor({ timeout: 30_000 });
        await item.verify?.();
      } catch (error) {
        error.coreJourneyCode = `CRITICAL_${item.name.toUpperCase()}_READY`;
        throw error;
      }
      try {
        await assertCoreJourneyAccessibility(page, {
          label: `${journeyName}:${item.name}`,
        });
      } catch (error) {
        const boundary = await boundaryError;
        if (boundary) {
          error.coreJourneyCode = `CRITICAL_${item.name.toUpperCase()}_${boundary}`;
          throw error;
        }
        const stack = await page.locator("pre").first().textContent({ timeout: 500 }).catch(() => "");
        const boundaryComponents = Array.from((stack || "").matchAll(/^\s*(?:at|in) ([A-Z][A-Za-z0-9_]+)\b/gm),
          ([, component]) => component).slice(0, 4);
        error.coreJourneyCode = error.coreJourneyCode
          ? [`CRITICAL_${item.name.toUpperCase()}`, error.coreJourneyCode, ...boundaryComponents]
            .join("_").toUpperCase().slice(0, 160)
          : `CRITICAL_${item.name.toUpperCase()}_A11Y`;
        throw error;
      }
      try {
        await captureCriticalPage(page, {
          journey: journeyName,
          pageName: item.name,
        });
      } catch (error) {
        error.coreJourneyCode = `CRITICAL_${item.name.toUpperCase()}_CAPTURE`;
        throw error;
      }
    } finally {
      page.off("console", captureBoundaryError);
    }
  }
}
