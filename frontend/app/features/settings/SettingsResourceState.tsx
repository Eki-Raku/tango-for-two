import { SceneReady } from "~/components/transition/SceneCut";
import { T2Button } from "~/components/ui/t2-button";

export function ResourceState({ error, retry }: { error: string; retry: () => void }) {
  return <div className="settings-loading"><SceneReady state={error ? "error" : "pending"} /><p role="status">{error || "读取中…"}</p>{error && <T2Button variant="outline" onClick={retry}>重试</T2Button>}</div>;
}
export function DependencyRetry({ resource }: { resource: { error: string; loading: boolean; reload: () => void } }) {
  if (!resource.error) return null;
  return <T2Button variant="ghost" disabled={resource.loading} onClick={resource.reload}>重新读取选项</T2Button>;
}
