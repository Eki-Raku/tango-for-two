(
    (h.channel != 'proactive' AND NOT EXISTS (
        SELECT 1 FROM proactive_event p
        WHERE p.user_id = h.user_id AND p.character_id = h.role_id AND p.history_id = h.id
    ))
    OR (h.role = 'assistant' AND h.channel = 'proactive' AND h.proactive_event_id IS NULL
        AND h.source_type = 'proactive_contact' AND h.assistant_turn_id LIKE 'proactive:%')
    OR (h.role = 'assistant' AND h.channel IN ('proactive', 'web') AND EXISTS (
        SELECT 1 FROM proactive_event p JOIN chat_chapter c ON c.id = h.chapter_id
        WHERE p.user_id = h.user_id AND p.character_id = h.role_id AND p.history_id = h.id
          AND p.chapter_id = h.chapter_id AND p.lineage_id = c.lineage_id
          AND p.status = 'fired' AND p.invalidated_at IS NULL AND p.content = h.message
          AND (NOT EXISTS (
              SELECT 1 FROM event_pool_event e
              WHERE e.user_id = h.user_id AND e.role_id = h.role_id AND e.timeline_id = h.chapter_id
                AND e.lineage_id = p.lineage_id AND e.invalidated_at IS NULL AND e.proactive_event_id = p.id
          ) OR EXISTS (
              SELECT 1 FROM event_pool_event e
              WHERE e.user_id = h.user_id AND e.role_id = h.role_id AND e.timeline_id = h.chapter_id
                AND e.lineage_id = p.lineage_id AND e.invalidated_at IS NULL AND e.proactive_event_id = p.id
                AND e.status = 'consumed' AND e.history_id = h.id
          ))
    ))
)
