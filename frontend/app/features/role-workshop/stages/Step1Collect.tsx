import { isRoleNameTooLong, ROLE_NAME_TOO_LONG } from "~/lib/role-name";
import { T2Label } from "~/components/ui/t2-label";
import { T2Button } from "~/components/ui/t2-button";
import { T2Input } from "~/components/ui/t2-input";

import ImmersionToggle from "../components/ImmersionToggle";
import WorkshopIcon from "../components/WorkshopIcon";
import { STEP1_HEADING } from "../constants";
import type { WorkshopRoleInput } from "../types";

type Props = {
  initialName: string;
  initialSourceWork: string;
  initialImmersion: boolean;
  onDraftChange: (input: WorkshopRoleInput) => void;
  onSubmit: (input: WorkshopRoleInput & { skipSearch?: boolean }) => void;
  busy: boolean;
  searchBlocked: boolean;
};

export default function Step1Collect({
  initialName,
  initialSourceWork,
  initialImmersion,
  onDraftChange,
  onSubmit,
  busy,
  searchBlocked,
}: Props) {
  const name = initialName;
  const sourceWork = initialSourceWork;
  const immersion = initialImmersion;
  const nameTooLong = isRoleNameTooLong(name);
  const input = { name: name.trim(), sourceWork: sourceWork.trim(), immersion };
  const canSubmit = !nameTooLong && input.name.length > 0 && input.sourceWork.length > 0 && !busy;

  return (
    <section className="workshop-step1">
      <div className="workshop-step1-card">
        <h1 className="sr-only">{STEP1_HEADING}</h1>
        <div data-guide="role-identity" className="grid gap-5">
        <T2Label className="flex flex-col gap-1 text-sm">
          <span>角色名 *</span>
          <T2Input
            value={name}
            disabled={busy}
            onChange={(e) => onDraftChange({ name: e.target.value, sourceWork, immersion })}
            placeholder="输入角色名字"
            aria-invalid={nameTooLong || undefined}
            aria-describedby={nameTooLong ? "workshop-name-error" : undefined}
          />
          {nameTooLong ? <span id="workshop-name-error" className="text-xs text-destructive" role="alert">{ROLE_NAME_TOO_LONG}</span> : null}
        </T2Label>
        <T2Label className="flex flex-col gap-1 text-sm">
          <span>来自哪部作品 *</span>
          <T2Input
            value={sourceWork}
            disabled={busy}
            onChange={(e) => onDraftChange({ name, sourceWork: e.target.value, immersion })}
            placeholder="输入作品名称"
            maxLength={120}
          />
          <span className="text-xs text-muted-foreground">暂仅支持已有作品中的角色</span>
        </T2Label>
        </div>
        <div data-guide="role-mode"><ImmersionToggle
          disabled={busy}
          on={immersion}
          onChange={(next) => onDraftChange({ name, sourceWork, immersion: next })}
        /></div>
        <T2Button
          data-guide="role-generate"
          variant="game"
          disabled={!canSubmit}
          onClick={() => onSubmit(input)}
          className="mt-2"
        >
          生成角色设定
          <WorkshopIcon name="chevron-right" size={16} />
        </T2Button>
        {searchBlocked && input.sourceWork ? (
          <T2Button
            type="button"
            variant="ghost"
            disabled={!canSubmit}
            onClick={() => onSubmit({ ...input, skipSearch: true })}
          >
            跳过检索继续
          </T2Button>
        ) : null}
      </div>
    </section>
  );
}
