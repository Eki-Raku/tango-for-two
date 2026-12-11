import { useState } from "react";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";

export function RoleProfileTags({ tags, disabled, onChange }: {
  tags: string[];
  disabled: boolean;
  onChange: (tags: string[]) => void;
}) {
  const [value, setValue] = useState("");
  const tag = value.trim();
  const tooLong = Array.from(tag).length > 80;
  const canAdd = !disabled && Boolean(tag) && !tooLong && !tags.includes(tag) && tags.length < 10;

  function add() {
    if (!canAdd) return;
    onChange([...tags, tag]);
    setValue("");
  }

  return <div className="mt-4 space-y-2">
    <label htmlFor="role-profile-tag" className="text-sm font-medium">画像标签</label>
    <div className="flex flex-wrap gap-2">
      {tags.map((item, index) => <span key={index} className="inline-flex max-w-full items-center gap-1 break-all text-sm">
        {item}
        {!disabled && <T2Button size="sm" variant="ghost" aria-label={`移除标签 ${item}`}
          onClick={() => onChange(tags.filter((_, position) => position !== index))}>×</T2Button>}
      </span>)}
    </div>
    {!disabled && <div className="flex gap-2">
      <T2Input id="role-profile-tag" value={value} placeholder="添加标签" aria-invalid={tooLong || undefined}
        onChange={event => setValue(event.target.value)} onKeyDown={event => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          add();
        }} />
      <T2Button variant="outline" disabled={!canAdd} onClick={add}>添加</T2Button>
    </div>}
    {!disabled && <p className={tooLong ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
      最多 10 项，每项最多 80 个字符
    </p>}
  </div>;
}
