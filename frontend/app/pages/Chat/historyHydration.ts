import type { HistoryLoadResult } from "~/stores/chatStore";

const MAX_FRESH_HISTORY_ATTEMPTS = 2;

type FreshHistoryLoader = {
  load: () => Promise<HistoryLoadResult>;
  isCurrent: () => boolean;
};

/**
 * A real account/scope fence can supersede the first history request while a
 * freshly mounted chat view is still current. Retry that narrow lifecycle
 * race once; route/account cleanup always wins and repeated churn stays
 * bounded.
 */
export async function loadFreshHistoryUntilCurrent({
  load,
  isCurrent,
}: FreshHistoryLoader): Promise<HistoryLoadResult> {
  let result: HistoryLoadResult = { status: "superseded" };
  for (let attempt = 0; attempt < MAX_FRESH_HISTORY_ATTEMPTS; attempt += 1) {
    result = await load();
    if (result.status !== "superseded" || !isCurrent()) return result;
  }
  return result;
}
