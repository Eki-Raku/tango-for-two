import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";

import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";

import { SEED_TAG_FLASH_DURATION_MS } from "../constants";
import { addTag, isAddBlocked, removeTag } from "../seedTagsReducer";
import WorkshopIcon from "../components/WorkshopIcon";

type Props = {
  tags: string[];
  onChange: (next: string[]) => void;
  ref?: Ref<{ commit: () => boolean }>;
};

export default function Step3SeedTags({ tags, onChange, ref }: Props) {
  const [draft, setDraft] = useState("");
  const [flashIdx, setFlashIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const blocked = isAddBlocked(tags);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clear any in-flight flash timer when the component unmounts so users
  // advancing to Step 4 within the flash window don't trigger React warnings.
  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
    };
  }, []);

  function commit() {
    if (!draft.trim()) return true;
    const out = addTag(tags, draft);
    if (out.tags !== tags) {
      onChange(out.tags);
      setDraft("");
      setError(null);
      return true;
    } else if (out.flashIndex !== null) {
      // Cancel any in-flight flash so consecutive duplicates don't pile timers.
      if (flashTimerRef.current !== null) {
        clearTimeout(flashTimerRef.current);
      }
      setFlashIdx(out.flashIndex);
      flashTimerRef.current = setTimeout(() => {
        setFlashIdx(null);
        flashTimerRef.current = null;
      }, SEED_TAG_FLASH_DURATION_MS);
      setDraft("");
      return true;
    } else if (out.invalid === "OVER_LIMIT") {
      setError("最多 10 个标签（日记会自动调整）");
    } else if (out.invalid === "TOO_LONG") {
      setError("标签太长，请控制在 12 字以内");
    }
    return false;
  }

  useImperativeHandle(ref, () => ({ commit }));

  return (
    <div className="workshop-seed-tags" aria-label="角色画像标签">
      {tags.map((t, idx) => (
        <span
          key={`${t}-${idx}`}
          className={`workshop-seed-tag${flashIdx === idx ? " workshop-seed-tag-flash" : ""}`}
        >
          {t}
          <T2Button
            type="button"
            variant="ghost"
            size="icon"
            className="workshop-seed-tag-x"
            onClick={() => onChange(removeTag(tags, idx))}
            aria-label={`删除 ${t}`}
          >
            <WorkshopIcon name="x" size={10} />
          </T2Button>
        </span>
      ))}
      <span className={`workshop-seed-tag-input${error ? " is-error" : ""}`}>
        <T2Input
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              commit();
            }
          }}
          onBlur={commit}
          disabled={blocked}
          placeholder={blocked ? "已满" : "新标签"}
          aria-label="添加标签"
        />
        <img
          src="/icons/workshop/plus.svg"
          alt=""
          aria-hidden
          width={10}
          height={10}
          className={blocked ? "opacity-30" : ""}
        />
      </span>
      {error && <span className="text-xs text-muted-foreground">{error}</span>}
    </div>
  );
}
