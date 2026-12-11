import { AlertCircle } from "lucide-react";
import { useId, type ReactNode } from "react";
import type { MemoryCandidate } from "../types";
import { gameButtonVariants, T2Button } from "~/components/ui/t2-button";
import { T2RadioInput } from "~/components/ui/radio-card-group";

import WorkshopIcon from "../components/WorkshopIcon";
import WorkshopHelp from "../components/WorkshopHelp";

type Props = {
  children?: ReactNode;
  selectedCandidates: MemoryCandidate[];
  onLocate: (id: string) => void;
  name: string;
  sourceWork: string;
  selectedCount: number;
  totalCandidates: number;
  canCreate: boolean;
  generateAvatar: boolean;
  onGenerateAvatarChange: (next: boolean) => void;
  allowIntimateRelationship: boolean;
  onAllowIntimateRelationshipChange: (next: boolean) => void;
  busy: boolean;
  onCreate: () => void;
};

function WorkshopChoice({ name, text, selected, onSelect, children, className }: {
  name: string; text: string; selected: boolean; onSelect: () => void; children?: ReactNode; className: string;
}) {
  return <label className={gameButtonVariants({ variant: "ghost", className: `${className}${selected ? " is-selected" : ""} has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--ring)]` })}>
    <T2RadioInput name={name} checked={selected} onChange={onSelect} />
    {children}{text}
  </label>;
}

export default function Step3RightRail({
  children, selectedCandidates, onLocate,
  name,
  sourceWork,
  selectedCount,
  totalCandidates,
  canCreate,
  generateAvatar,
  onGenerateAvatarChange,
  allowIntimateRelationship,
  onAllowIntimateRelationshipChange,
  busy,
  onCreate,
}: Props) {
  const intimacyGroup = useId();
  const avatarGroup = useId();
  return (
    <>
      <div className="workshop-step3-right-scroll" tabIndex={0} aria-label="角色创建设置">
      <div className="workshop-right-rail-block workshop-role-confirmation">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-sm font-semibold">{name || "未命名"}</h3>
          <span className="text-xs text-muted-foreground">{sourceWork || "请返回填写作品"}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          已选 {selectedCount} / {totalCandidates} 条初始记忆
        </p>
        {selectedCount > 0 && <div className="workshop-memory-selection-links" aria-label="已选记忆定位">{selectedCandidates.map(candidate =>
            <T2Button type="button" variant="link" size="sm" key={candidate.id} onClick={() => onLocate(candidate.id)}>{candidate.display_title}</T2Button>)}</div>}
      </div>
      {children}
      <div className="workshop-right-rail-block">
        <div data-guide="role-intimacy" className="workshop-intimate-choice-block">
          <div className="workshop-intimate-choice-head">
            <p className="text-xs font-medium">是否允许形成亲密关系</p>
            <WorkshopHelp label="亲密关系说明">开启后，角色关系会随日常相处发展并永久锁定该授权；暂不开启则保持普通陪伴，之后仍可在角色能力中开启。</WorkshopHelp>
          </div>
          <fieldset className="workshop-intimate-choice" role="radiogroup" aria-label="是否允许形成亲密关系">
            <WorkshopChoice name={intimacyGroup} text="暂不开启" selected={!allowIntimateRelationship} className="workshop-intimate-choice-option"
              onSelect={() => onAllowIntimateRelationshipChange(false)} />
            <WorkshopChoice name={intimacyGroup} text="允许" selected={allowIntimateRelationship} className="workshop-intimate-choice-option"
              onSelect={() => onAllowIntimateRelationshipChange(true)} />
          </fieldset>
          <p
            className="workshop-intimate-choice-alert"
            data-enabled={allowIntimateRelationship ? "true" : "false"}
            role={allowIntimateRelationship ? "note" : undefined}
          >
            <AlertCircle className="workshop-intimate-choice-alert-icon" aria-hidden="true" />
            <span>
              {allowIntimateRelationship
                ? "已选允许：一旦开启允许，创建后将不可关闭，请确认后再创建。"
                : "一旦开启允许，创建后将不可关闭；若希望保持普通陪伴关系请选暂不开启。"}
            </span>
          </p>
        </div>
        <div className="workshop-avatar-choice-head">
          <p className="text-xs font-medium">画像</p>
          <WorkshopHelp label="画像说明">创建后生成画像，也可稍后在角色页添加。</WorkshopHelp>
        </div>
        <fieldset data-guide="role-avatar" className="workshop-avatar-choice" role="radiogroup" aria-label="生成角色画像">
          <WorkshopChoice name={avatarGroup} text="自动生成" selected={generateAvatar} className="workshop-avatar-choice-option"
            onSelect={() => onGenerateAvatarChange(true)}>
            <WorkshopIcon name="sparkles" size={14} />
          </WorkshopChoice>
          <WorkshopChoice name={avatarGroup} text="暂不生成" selected={!generateAvatar} className="workshop-avatar-choice-option"
            onSelect={() => onGenerateAvatarChange(false)} />
        </fieldset>
      </div>
      </div>
      <div className="workshop-right-rail-block workshop-step3-create">
        <T2Button data-guide="role-create" className="mt-1 w-full" disabled={!canCreate || busy} onClick={onCreate}>
          {busy ? "创建中…" : "创建角色"}
          <WorkshopIcon name="chevron-right" size={16} />
        </T2Button>
      </div>
    </>
  );
}
