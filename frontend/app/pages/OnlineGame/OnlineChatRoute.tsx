import { useEffect, useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router";
import { T2Button } from "~/components/ui/t2-button";
import { request } from "~/lib/api/core";
import { errorUserMessage } from "~/lib/api-error";
import { useAuthStore } from "~/stores/authStore";
import Conversation, { type OnlineRole } from "./OnlineConversation";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function RoleChat({ roleId, cursor }: { roleId: string; cursor: string | null }) {
  const [role, setRole] = useState<OnlineRole | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setError("");
    void request<{ roles: OnlineRole[] }>("/game/v1/roles", { signal }).then(({ roles }) => {
      if (signal.aborted) return;
      const match = roles.find(item => item.role_id === roleId);
      if (match) setRole(match);
      else setError("当前账号无法打开这个角色的会话。");
    }).catch(reason => {
      if (!signal.aborted) setError(errorUserMessage(reason, "暂时无法读取会话。"));
    });
    return () => controller.abort();
  }, [roleId, attempt]);

  return <div className="mx-auto grid w-full max-w-3xl content-start gap-3 overflow-y-auto px-4 py-3">
    <Link to="/chat" className="w-fit text-sm underline">返回聊天</Link>
    {role ? <Conversation key={cursor} role={role} targetCursor={cursor} /> : error
      ? <div role="alert"><p>{error}</p><T2Button variant="ghost" onClick={() => setAttempt(value => value + 1)}>重试</T2Button></div>
      : <p role="status">正在打开会话…</p>}
  </div>;
}

export default function OnlineChatRoute() {
  const { onlineRoleId } = useParams();
  const [params] = useSearchParams();
  const account = useAuthStore(state => state.user?.user_id);
  const id = (onlineRoleId ?? "").toLowerCase();
  if (!uuid.test(id)) return <Navigate replace to="/chat" />;
  const message = params.get("message") ?? "";
  const cursor = /^[1-9]\d*$/.test(message) && Number.isSafeInteger(Number(message)) ? message : null;
  return <RoleChat key={`${account}:${id}`} roleId={id} cursor={cursor} />;
}
