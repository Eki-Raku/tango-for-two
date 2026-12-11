import { useEffect, useRef, useState, type FormEvent } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { useAccess } from "~/features/access/AccessProvider";
import { request } from "~/lib/api/core";
import { errorUserMessage } from "~/lib/api-error";
import { checkImageUpload } from "~/lib/image-upload";
import { OnlineContactSettings, type ContactProfile } from "./OnlineContactSettings";
import OnlinePlans from "./OnlinePlans";

const base = "/game/v1";

export type OnlineRole = {
  role_id: string;
  name: string;
  timezone: string;
  background_enabled: boolean;
  archived_at: string | null;
  profile?: ContactProfile & { enhanced_context?: boolean };
};

type Part = { type: "text" | "action"; text: string; delay_seconds: number } | { type: "image"; attachment_id: string };
type ChatAttempt = {
  job_id: string;
  turn_request_id: string;
  state: "queued" | "leased" | "checking_receipt" | "succeeded" | "failed" | "uncertain";
  result: { reason?: string } | null;
  can_regenerate: boolean;
};
type Message = { cursor: number; request_id: string; speaker: "player" | "role"; segments: Part[]; attempt: ChatAttempt | null };
type MessagePage = { messages: Message[]; next_cursor: number; previous_cursor: number | null };
type Fact = { fact_id: string; kind: "chat" | "life"; day: string; revision: number;
  body: { experience?: string; player_confirmed_correction?: string; interest?: string;
    interest_progress?: { number: number; status: "active" | "completed"; result: string; review: string; next_step: string | null } };
  summary: string | null; relationship: string | null };
type Diary = { day: string; body: string };
type Timeline = { facts: Fact[]; diaries: Diary[]; next_fact: string | null; next_diary: string | null };
type Pending = { request_id: string; text: string; attachment_id?: string; review_attachment_id?: string };
type SelectedImage = { id: string; file: File; dimensions: Awaited<ReturnType<typeof checkImageUpload>> };
type UploadPermit = { ready: true } | { ready: false; upload_url: string; headers: Record<string, string> };

function attemptLabel(attempt: ChatAttempt) {
  switch (attempt.state) {
    case "queued":
    case "leased": return "正在生成回复…";
    case "checking_receipt": return "正在核对原请求的结果…";
    case "uncertain": return "未能找回原回复。重新生成可能消耗额度。";
    case "failed":
      if (attempt.result?.reason === "budget_paused") return "当前模型额度不足。";
      if (attempt.result?.reason === "source_changed") return "对话依据已更新，可以用当前记录重新生成。";
      return "这次没有生成回复，可以重新生成。";
    case "succeeded": return "";
  }
}

async function uploadImage(path: string, image: SelectedImage) {
  const { width, height, mimeType } = image.dimensions;
  const resource = `${path}/attachments/${image.id}`;
  const permit = await request<UploadPermit>(resource, {
    method: "POST", body: { media_type: mimeType, size: image.file.size, width, height },
  });
  if (permit.ready) return;
  const response = await fetch(permit.upload_url, { method: "PUT", body: image.file, headers: permit.headers,
    credentials: "omit", redirect: "error" });
  if (!response.ok && response.status !== 409) throw new Error("图片上传失败，请重试");
  await request(resource, { method: "PUT" });
}

export default function Conversation({ role, targetCursor, onContextChange }: {
  role: OnlineRole; targetCursor: string | null; onContextChange?: (enhanced: boolean) => void;
}) {
  const access = useAccess();
  const [messages, setMessages] = useState<Message[]>([]);
  const [attempts, setAttempts] = useState<Record<string, ChatAttempt>>({});
  const [previousCursor, setPreviousCursor] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [timeline, setTimeline] = useState<Timeline>({ facts: [], diaries: [], next_fact: null, next_diary: null });
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [image, setImage] = useState<SelectedImage | null>(null);
  const [checkingImage, setCheckingImage] = useState(false);
  const [reviewImage, setReviewImage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [readError, setReadError] = useState("");
  const [savingContext, setSavingContext] = useState(false);
  const [contextError, setContextError] = useState("");
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [revision, setRevision] = useState<{ fact: Fact; text: string } | null>(null);
  const messageCursor = useRef(0);
  const historyLoaded = useRef(false);
  const resubmission = useRef(new Map<string, { job: string; request: string }>());
  const regenerating = useRef(new Set<string>());
  const historyRequest = useRef<AbortController | null>(null);
  const timelinePageRequest = useRef<AbortController | null>(null);
  const timelineGeneration = useRef(0);
  const revisionBusy = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const imageSelection = useRef(0);
  useEffect(() => () => { imageSelection.current++; }, []);
  const openedMessage = useRef<HTMLLIElement>(null);
  const messageIsLoaded = messages.some(message => String(message.cursor) === targetCursor);
  const path = `${base}/roles/${role.role_id}`;
  const watchedJobs = Object.values(attempts).filter(attempt =>
    ["queued", "leased", "checking_receipt"].includes(attempt.state),
  ).map(attempt => attempt.job_id).join(",");
  const timelineDays = new Map<string, { facts: Fact[]; diary?: Diary }>();
  for (const fact of timeline.facts) {
    const group = timelineDays.get(fact.day) ?? { facts: [] };
    group.facts.push(fact);
    timelineDays.set(fact.day, group);
  }
  for (const diary of timeline.diaries) {
    const group = timelineDays.get(diary.day) ?? { facts: [] };
    timelineDays.set(diary.day, { ...group, diary });
  }

  function applyPage(page: MessagePage, direction: "newer" | "older") {
    setMessages(current => {
      const known = new Set(current.map(message => message.cursor));
      const unseen = page.messages.filter(message => !known.has(message.cursor));
      return direction === "older" ? [...unseen, ...current] : [...current, ...unseen];
    });
    setAttempts(current => {
      const next = { ...current };
      for (const { request_id, attempt } of page.messages) {
        if (attempt && !next[request_id]) next[request_id] = attempt;
      }
      return next;
    });
  }

  async function loadOlder() {
    if (previousCursor === null || historyRequest.current) return;
    const controller = new AbortController();
    historyRequest.current = controller;
    setLoadingOlder(true);
    try {
      const page = await request<MessagePage>(`${path}/messages?before=${previousCursor}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      applyPage(page, "older");
      setPreviousCursor(page.previous_cursor);
      setReadError("");
    } catch (error) {
      if (!controller.signal.aborted) setReadError(errorUserMessage(error, "暂时无法读取更早的消息"));
    } finally {
      if (historyRequest.current === controller) historyRequest.current = null;
      if (!controller.signal.aborted) setLoadingOlder(false);
    }
  }

  async function loadEarlierTimeline(kind: "facts" | "diaries") {
    const cursor = kind === "facts" ? timeline.next_fact : timeline.next_diary;
    if (!cursor || timelinePageRequest.current) return;
    const controller = new AbortController();
    timelinePageRequest.current = controller;
    const generation = timelineGeneration.current;
    setLoadingTimeline(true);
    try {
      const param = kind === "facts" ? "before_fact" : "before_diary";
      const page = await request<Timeline>(`${path}/timeline?${param}=${encodeURIComponent(cursor)}`, { signal: controller.signal });
      if (controller.signal.aborted || generation !== timelineGeneration.current) return;
      setTimeline(current => kind === "facts" ? {
        ...current, facts: [...current.facts, ...page.facts], next_fact: page.next_fact,
      } : {
        ...current, diaries: [...current.diaries, ...page.diaries], next_diary: page.next_diary,
      });
    } catch (error) {
      if (!controller.signal.aborted) setSendError(errorUserMessage(error, "暂时无法读取更早的回顾"));
    } finally {
      if (timelinePageRequest.current === controller) timelinePageRequest.current = null;
      if (!controller.signal.aborted) setLoadingTimeline(false);
    }
  }

  useEffect(() => () => {
    historyRequest.current?.abort();
    timelinePageRequest.current?.abort();
  }, []);

  async function changeContext(enhanced: boolean) {
    setSavingContext(true);
    setContextError("");
    try {
      const result = await request<{ enhanced: boolean }>(`${path}/context`, {
        method: "PUT", body: { enhanced },
      });
      onContextChange?.(result.enhanced);
    } catch (error) {
      setContextError(errorUserMessage(error, "暂时无法保存上下文设置"));
    } finally {
      setSavingContext(false);
    }
  }

  useEffect(() => {
    if (messageIsLoaded) openedMessage.current?.scrollIntoView({ block: "nearest" });
  }, [messageIsLoaded, targetCursor]);

  useEffect(() => {
    let active: AbortController | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let timelineCursor = timelineOpen ? -1 : null;
    let retryDelay = 1000;
    const read = async (signal: AbortSignal) => {
      try {
        if (!historyLoaded.current) {
          const target = Number(targetCursor);
          const anchor = Number.isSafeInteger(target) && target > 0 ? target : null;
          let page = await request<MessagePage>(`${path}/messages${anchor ? `?from=${anchor}` : ""}`, { signal });
          if (anchor && page.messages.length === 0) page = await request<MessagePage>(`${path}/messages`, { signal });
          if (signal.aborted) return;
          messageCursor.current = page.next_cursor;
          historyLoaded.current = true;
          setPreviousCursor(page.previous_cursor);
          applyPage(page, "newer");
        }
        const change = await request<{ cursor: number; timeline: number | null }>(
          `${path}/changes?after=${messageCursor.current}${timelineCursor === null ? "" : `&timeline=${timelineCursor}`}`,
          { signal },
        );
        while (!signal.aborted && messageCursor.current < change.cursor) {
          const page = await request<MessagePage>(
            `${path}/messages?after=${messageCursor.current}`, { signal },
          );
          if (signal.aborted) return;
          if (page.next_cursor <= messageCursor.current) throw new Error("消息记录尚未就绪");
          messageCursor.current = page.next_cursor;
          applyPage(page, "newer");
        }
        if (!signal.aborted && change.timeline !== null && change.timeline !== timelineCursor) {
          const value = await request<Timeline>(`${path}/timeline`, { signal });
          if (signal.aborted) return;
          timelineCursor = change.timeline;
          timelineGeneration.current += 1;
          setTimeline(value);
        }
        if (!signal.aborted) {
          setReadError("");
          retryDelay = 1000;
          void read(signal);
        }
      } catch (reason) {
        if (signal.aborted) return;
        setReadError(errorUserMessage(reason, "消息暂时无法读取，正在重试"));
        retry = setTimeout(() => { void read(signal); }, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 8000);
      }
    };
    const reconnect = () => {
      active?.abort();
      clearTimeout(retry);
      if (document.hidden) return;
      active = new AbortController();
      void read(active.signal);
    };
    document.addEventListener("visibilitychange", reconnect);
    window.addEventListener("online", reconnect);
    reconnect();
    return () => {
      active?.abort();
      clearTimeout(retry);
      document.removeEventListener("visibilitychange", reconnect);
      window.removeEventListener("online", reconnect);
    };
  }, [path, timelineOpen, targetCursor]);

  useEffect(() => {
    if (!watchedJobs) return;
    let active: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async (signal: AbortSignal) => {
      const updates = await Promise.allSettled(watchedJobs.split(",").map(job =>
        request<ChatAttempt>(`${base}/jobs/${job}`, { signal }),
      ));
      if (signal.aborted) return;
      setAttempts(current => {
        const next = { ...current };
        for (const update of updates) {
          if (update.status !== "fulfilled") continue;
          const attempt = update.value;
          if (next[attempt.turn_request_id]?.job_id === attempt.job_id) next[attempt.turn_request_id] = attempt;
        }
        return next;
      });
      timer = setTimeout(() => { void poll(signal); }, 2_000);
    };
    const reconnect = () => {
      active?.abort();
      clearTimeout(timer);
      if (document.hidden) return;
      active = new AbortController();
      void poll(active.signal);
    };
    document.addEventListener("visibilitychange", reconnect);
    window.addEventListener("online", reconnect);
    reconnect();
    return () => {
      active?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", reconnect);
      window.removeEventListener("online", reconnect);
    };
  }, [watchedJobs]);

  function noteQueued(turn: string, job: string) {
    setAttempts(current => current[turn]?.job_id === job ? current : {
      ...current, [turn]: { job_id: job, turn_request_id: turn, state: "queued", result: null, can_regenerate: false },
    });
  }

  async function regenerate(attempt: ChatAttempt) {
    const turn = attempt.turn_request_id;
    if (regenerating.current.has(turn)) return;
    regenerating.current.add(turn);
    setSendError("");
    let command = resubmission.current.get(turn);
    if (!command || command.job !== attempt.job_id) {
      command = { job: attempt.job_id, request: crypto.randomUUID() };
      resubmission.current.set(turn, command);
    }
    try {
      const accepted = await request<{ job_id: string }>(`${base}/jobs/${command.job}/regenerate`, {
        method: "POST", body: { request_id: command.request },
      });
      noteQueued(turn, accepted.job_id);
      resubmission.current.delete(turn);
    } catch (error) {
      const message = errorUserMessage(error, "这次请求尚未确认").replace(/[。.!！]+$/, "");
      setSendError(`${message}。再次点击重新生成会沿用同一请求号。`);
    } finally {
      regenerating.current.delete(turn);
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (sending || checkingImage || (!pending && !draft.trim() && !image)) return;
    const command = pending ?? { request_id: crypto.randomUUID(), text: draft.trim(),
      attachment_id: image?.id, review_attachment_id: reviewImage ?? undefined };
    setPending(command); setSending(true); setSendError("");
    try {
      if (image && command.attachment_id) await uploadImage(path, image);
      const accepted = await request<{ job_id: string }>(`${path}/messages`, { method: "POST", body: command });
      noteQueued(command.request_id, accepted.job_id);
      setDraft(""); setPending(null);
      setImage(null); setReviewImage(null);
      if (fileInput.current) fileInput.current.value = "";
    } catch (reason) {
      setSendError(errorUserMessage(reason, "这条消息尚未确认，重试将沿用同一请求号"));
    } finally { setSending(false); }
  }

  async function saveFact(fact: Fact, correction: string | null) {
    if (revisionBusy.current) return;
    revisionBusy.current = true; setSendError("");
    try {
      await request(`${path}/facts/${fact.fact_id}`, { method: "PUT", body: { revision: fact.revision, correction } });
      setRevision(null);
    } catch (reason) {
      setSendError(errorUserMessage(reason, "无法保存记忆修订，请刷新后重试"));
    } finally { revisionBusy.current = false; }
  }

  return <section className="grid gap-5" aria-label={`与${role.name}对话`}>
    <div><h2 className="text-xl font-semibold">{role.name}</h2>
      <p>{role.archived_at ? "已暂停" : role.background_enabled ? "关闭应用后，角色仍会继续生活" : "自主生活已关闭"}</p>
    </div>
    {import.meta.env.DEV && onContextChange && <>
    <OnlinePlans roleId={role.role_id} />
    {!role.archived_at && access.can("roles.manage") && <OnlineContactSettings path={path} profile={role.profile} />}
    {!role.archived_at && access.can("roles.manage") && <div className="grid gap-1">
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={role.profile?.enhanced_context === true} disabled={savingContext}
          onChange={event => { void changeContext(event.target.checked); }}
          aria-describedby="online-context-description" />
        增强上下文
      </label>
      <p id="online-context-description">按需要读取近期日记等细节，可能使用更多模型额度。</p>
      {contextError && <p role="alert">{contextError}</p>}
    </div>}
    </>}
    {readError && <p role="alert">{readError}</p>}
    {previousCursor !== null && <T2Button type="button" variant="outline" disabled={loadingOlder}
      onClick={() => { void loadOlder(); }}>{loadingOlder ? "正在读取" : "查看更早的消息"}</T2Button>}
    <ol className="grid max-h-96 gap-3 overflow-y-auto p-1" aria-label="聊天记录" aria-live="polite">
      {messages.map(message => <li key={message.cursor}
        ref={String(message.cursor) === targetCursor ? openedMessage : undefined}
        aria-current={String(message.cursor) === targetCursor ? "true" : undefined}
        className={`grid max-w-[90%] gap-1 ${message.speaker === "player" ? "justify-self-end" : "justify-self-start"}`}>
        {message.segments.map((part, index) => part.type === "image"
          ? <T2Button type="button" key={index} variant="outline" disabled={Boolean(pending) || Boolean(role.archived_at) || !access.can("chat.send")}
              onClick={() => {
                imageSelection.current++;
                setCheckingImage(false);
                setImage(null); setReviewImage(part.attachment_id);
                if (fileInput.current) fileInput.current.value = "";
              }}>追问这张图片</T2Button>
          : <p key={index} className={`whitespace-pre-wrap rounded-lg border border-border px-3 py-2 ${part.type === "action" ? "italic" : ""}`}>
              {part.text}
            </p>)}
        {message.speaker === "player" && attempts[message.request_id] && <>
          {attemptLabel(attempts[message.request_id]) && <p role="status">{attemptLabel(attempts[message.request_id])}</p>}
          {attempts[message.request_id].can_regenerate && !role.archived_at && access.can("chat.send") &&
            <T2Button type="button" variant="outline" onClick={() => { void regenerate(attempts[message.request_id]); }}>
              重新生成
            </T2Button>}
        </>}
      </li>)}
    </ol>
    {!role.archived_at && access.can("chat.send") && <form onSubmit={send} className="grid gap-2">
      <label htmlFor="online-message">消息</label>
      <textarea id="online-message" value={draft} disabled={sending || Boolean(pending)}
        onChange={event => setDraft(event.target.value)} maxLength={12000} className="rounded-md border border-border bg-background p-2" />
      <label htmlFor="online-chat-image">图片</label>
      <input id="online-chat-image" ref={fileInput} type="file" accept="image/png,image/jpeg" disabled={Boolean(pending)}
        onChange={async event => {
          const file = event.target.files?.[0];
          const ticket = ++imageSelection.current;
          setReviewImage(null); setSendError(""); setImage(null);
          setCheckingImage(Boolean(file));
          if (!file) return;
          try {
            const dimensions = await checkImageUpload(file, { maxMb: 8 });
            if (!["image/png", "image/jpeg"].includes(dimensions.mimeType)) throw new Error("请选择 PNG 或 JPEG 图片");
            if (ticket === imageSelection.current) setImage({ id: crypto.randomUUID(), file, dimensions });
          } catch (error) {
            if (ticket !== imageSelection.current) return;
            if (fileInput.current) fileInput.current.value = "";
            setSendError(errorUserMessage(error, "图片读取失败"));
          } finally {
            if (ticket === imageSelection.current) setCheckingImage(false);
          }
        }} />
      {reviewImage && <div className="flex items-center gap-2">
        <span>本次追问将重新读取图片</span>
        <T2Button type="button" variant="ghost" disabled={Boolean(pending)} onClick={() => setReviewImage(null)}>取消</T2Button>
      </div>}
      <T2Button type="submit" disabled={sending || checkingImage || (!pending && !draft.trim() && !image)}>
        {sending ? "正在发送" : checkingImage ? "正在检查图片" : pending ? "重试发送" : "发送"}
      </T2Button>
    </form>}
    {sendError && <p role="alert">{sendError}</p>}
    {import.meta.env.DEV && onContextChange && <details onToggle={event => setTimelineOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold">角色经历与回顾</summary>
      <section className="mt-3 grid gap-3" aria-label="角色经历与回顾">
      {!timeline.facts.length && !timeline.diaries.length && <p>还没有可回顾的经历。</p>}
      {[...timelineDays].sort(([left], [right]) => right.localeCompare(left)).map(([day, group]) =>
        <section key={day} className="grid gap-2">
          <h3 className="font-medium"><time dateTime={day}>{day}</time></h3>
          {group.diary && <article className="rounded-lg border border-border p-3">
            <h4 className="font-medium">日记</h4><p className="whitespace-pre-wrap">{group.diary.body}</p>
          </article>}
          {group.facts.map(fact => <div key={fact.fact_id} className="grid gap-2 rounded-lg border border-border p-3">
            <p>{fact.summary || fact.body.player_confirmed_correction || fact.body.experience || "对话记录待整理"}</p>
            {fact.body.interest_progress && <div className="grid gap-1 text-sm">
              <h4 className="font-medium">{fact.body.interest} · {fact.body.interest_progress.status === "completed" ? "已完成" : `第 ${fact.body.interest_progress.number} 阶段`}</h4>
              <p>{fact.body.interest_progress.result}</p>
              <p>复盘 {fact.body.interest_progress.review}</p>
              {fact.body.interest_progress.next_step && <p>下一步 {fact.body.interest_progress.next_step}</p>}
            </div>}
            {fact.relationship && <p>{fact.relationship}</p>}
            {access.can("roles.manage") && !role.archived_at && <div className="flex gap-2">
              <T2Button type="button" variant="outline" onClick={() => setRevision({ fact, text: fact.summary || "" })}>纠正记忆</T2Button>
              <T2Button type="button" variant="ghost" onClick={() => setRevision({ fact, text: "" })}>遗忘记忆</T2Button>
            </div>}
          </div>)}
        </section>)}
      <div className="flex flex-wrap gap-2">
        {timeline.next_fact && <T2Button type="button" variant="outline" disabled={loadingTimeline}
          onClick={() => { void loadEarlierTimeline("facts"); }}>查看更早经历</T2Button>}
        {timeline.next_diary && <T2Button type="button" variant="outline" disabled={loadingTimeline}
          onClick={() => { void loadEarlierTimeline("diaries"); }}>查看更早日记</T2Button>}
      </div>
      {revision && <form className="grid gap-2" onSubmit={event => { event.preventDefault(); void saveFact(revision.fact, revision.text.trim() || null); }}>
        <label htmlFor="online-revision">确认修订</label>
        <textarea id="online-revision" value={revision.text} maxLength={4000} className="rounded-md border border-border bg-background p-2"
          onChange={event => setRevision({ ...revision, text: event.target.value })} />
        <div className="flex gap-2"><T2Button type="submit">{revision.text.trim() ? "保存纠正" : "确认遗忘"}</T2Button>
          <T2Button type="button" variant="ghost" onClick={() => setRevision(null)}>取消</T2Button></div>
      </form>}
      </section>
    </details>}
  </section>;
}
