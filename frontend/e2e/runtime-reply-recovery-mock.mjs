// 持久失败发生但 SSE 终态丢失的离线后端场景。
export async function handleReplyRecoveryMock({ path, req, res, state, sendJson, readBody, roleId, chapterId, lineageId }) {
  if (req.method !== "POST") return false;
  if (path === "/api/chat/active-reply") {
    sendJson(res, 200, {
      phase: state.replyInput && !state.replyFailure ? "pending" : "idle",
      job_id: state.replyInput && !state.replyFailure ? 904 : null,
      role_id: roleId, chapter_id: chapterId, lineage_id: lineageId,
      source_message_ids: state.replyInput ? [101] : [],
      input_revision: 1, part_count: 0, published_parts: 0,
    });
    return true;
  }
  if (path === "/api/chat/send" && state.replyMode === "accepted") {
    const body = await readBody(req);
    state.sendCalls += 1;
    state.replyInput = body.user_input;
    sendJson(res, 200, { phase: "queued", job_id: 904, user_message_id: 101,
      role_id: roleId, chapter_id: chapterId, lineage_id: lineageId,
      source_message_ids: [101], selected_message_ids: [101], skipped_message_ids: [],
      generation_due_at: Date.now() / 1000, burst_key: "offline-recovery" });
    return true;
  }
  if (path === "/api/chat/history" && state.replyInput) {
    const body = await readBody(req);
    const rows = [
      { id: 100, chapter_id: chapterId, role: "assistant", message: "当前世界线的起始消息", timestamp: Date.now() },
      { id: 101, chapter_id: chapterId, role: "user", message: state.replyInput,
        timestamp: Date.now(), job_id: 904, delivery_state: state.replyFailure ? "failed" : "sent",
        ...(state.replyFailure ? { reply_error_code: "LLM-3009" } : {}) },
    ];
    sendJson(res, 200, rows.filter(row => body.after_id == null || row.id > body.after_id));
    return true;
  }
  return false;
}
