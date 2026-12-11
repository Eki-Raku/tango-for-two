import { useEffect, useState } from "react";
import { selectCurrentAuthSessionId } from "~/lib/account-scope";
import { userStickerApi } from "~/lib/api/user-stickers";
import { useAuthStore } from "~/stores/authStore";
import type { VisualReference } from "../types";

export function useWorkshopStickerLibrary(backendPath: string, enabled: boolean) {
  const sessionId = useAuthStore(selectCurrentAuthSessionId);
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{ status: "loading" | "ready" | "error"; references: VisualReference[] }>({
    status: "loading", references: [],
  });

  useEffect(() => {
    let active = true;
    if (!enabled || !sessionId) return;
    setResult({ status: "loading", references: [] });
    void userStickerApi.list(backendPath, { expectedSessionId: sessionId }).then(items => {
      if (active) setResult({ status: "ready", references: items.map(item => ({
        url: item.asset_url, title: item.label, mime_type: item.mime_type, accountStickerId: item.id,
      })) });
    }).catch(() => {
      if (active) setResult({ status: "error", references: [] });
    });
    return () => { active = false; };
  }, [backendPath, enabled, revision, sessionId]);

  return { status: enabled ? result.status : undefined, references: enabled ? result.references : [],
    reload: () => setRevision(value => value + 1) };
}
