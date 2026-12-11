import { useState, type FormEvent } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { request } from "~/lib/api/core";
import { errorUserMessage } from "~/lib/api-error";

export type ContactProfile = {
  contact_enabled?: boolean;
  contact_frequency?: "standard" | "balanced" | "low";
  quiet_hours_enabled?: boolean;
  quiet_start?: string;
  quiet_end?: string;
};

export function OnlineContactSettings({ path, profile }: { path: string; profile?: ContactProfile }) {
  const [quiet, setQuiet] = useState(profile?.quiet_hours_enabled !== false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setFeedback(null);
    try {
      await request(`${path}/contact`, { method: "PUT", body: {
        contact_enabled: form.has("contact_enabled"), contact_frequency: form.get("contact_frequency"),
        quiet_hours_enabled: quiet, quiet_start: form.get("quiet_start") || "23:00",
        quiet_end: form.get("quiet_end") || "07:00",
      } });
      setFeedback({ message: "主动联系偏好已保存", error: false });
    } catch (error) {
      setFeedback({ message: errorUserMessage(error, "暂时无法保存主动联系偏好"), error: true });
    } finally {
      setSaving(false);
    }
  }

  return <details>
    <summary className="cursor-pointer font-semibold">主动联系偏好</summary>
    <form onSubmit={save} className="mt-3 grid gap-2">
      <label className="flex items-center gap-2">
        <input name="contact_enabled" type="checkbox" defaultChecked={profile?.contact_enabled === true} />允许这个角色主动联系
      </label>
      <label className="grid gap-1">联系频率
        <select name="contact_frequency" defaultValue={profile?.contact_frequency ?? "standard"}
          className="rounded-md border border-border bg-background p-2">
          <option value="standard">顺其自然</option>
          <option value="balanced">每天最多两次</option>
          <option value="low">每天最多一次</option>
        </select>
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={quiet} onChange={event => setQuiet(event.target.checked)} />免打扰
      </label>
      <div className="flex flex-wrap gap-2">
        <label className="grid gap-1">当地开始时间
          <input name="quiet_start" type="time" readOnly={!quiet} required defaultValue={profile?.quiet_start ?? "23:00"}
            className="rounded-md border border-border bg-background p-2" />
        </label>
        <label className="grid gap-1">当地结束时间
          <input name="quiet_end" type="time" readOnly={!quiet} required defaultValue={profile?.quiet_end ?? "07:00"}
            className="rounded-md border border-border bg-background p-2" />
        </label>
      </div>
      <T2Button type="submit" disabled={saving}>{saving ? "正在保存" : "保存偏好"}</T2Button>
      {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.message}</p>}
    </form>
  </details>;
}
