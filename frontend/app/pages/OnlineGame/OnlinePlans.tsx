import { useEffect, useState } from "react";
import { request } from "~/lib/api/core";
import { errorUserMessage } from "~/lib/api-error";

type Entry = { entry_key: string; start_date: string; end_date: string; title: string };
type Block = { start: string; end: string; activity: string };
type Plans = {
  month: string;
  day: string;
  entries: Entry[] | null;
  blocks: Block[] | null;
};

export default function OnlinePlans({ roleId }: { roleId: string }) {
  const [open, setOpen] = useState(false);
  const [plans, setPlans] = useState<Plans | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!open) return;
    const operation = new AbortController();
    setNotice("");
    void request<Plans>(`/game/v1/roles/${roleId}/plans`, { signal: operation.signal })
      .then(value => { if (!operation.signal.aborted) setPlans(value); })
      .catch(error => {
        if (!operation.signal.aborted) setNotice(errorUserMessage(error, "暂时无法读取角色安排"));
      });
    return () => operation.abort();
  }, [open, roleId]);

  return <details onToggle={event => setOpen(event.currentTarget.open)} className="grid gap-2">
    <summary className="cursor-pointer font-semibold">月历与今日日程</summary>
    {notice && <p role="alert">{notice}</p>}
    {!plans && !notice && open && <p role="status">正在读取角色安排</p>}
    {plans && <div className="grid gap-3 py-2">
      <section aria-label="月历">
        <h3 className="font-semibold">{plans.month} 月历</h3>
        {plans.entries == null ? <p>当月月历尚未生成</p> : plans.entries.length === 0
          ? <p>本月暂无计划事项</p>
          : <ul>
            {plans.entries.map(entry => <li key={entry.entry_key}>
              {entry.start_date}{entry.end_date !== entry.start_date && ` 至 ${entry.end_date}`}　{entry.title}
            </li>)}
          </ul>}
      </section>
      <section aria-label="今日日程">
        <h3 className="font-semibold">{plans.day} 日程草稿</h3>
        {plans.blocks == null ? <p>今日日程尚未生成</p> : <ul>
          {plans.blocks.map(block => <li key={block.start}>{block.start}–{block.end}　{block.activity}</li>)}
        </ul>}
      </section>
    </div>}
  </details>;
}
