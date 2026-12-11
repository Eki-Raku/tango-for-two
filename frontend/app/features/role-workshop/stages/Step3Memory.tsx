import { useEffect, useMemo, useRef, useState } from "react";

import { STEP3_HEADING } from "../constants";
import type { MemoryCandidate, VisualReference } from "../types";

import Step3MemoryWall from "./Step3MemoryWall";
import Step3RightRail from "./Step3RightRail";
import Step3SeedTags from "./Step3SeedTags";
import Step3StickerPicker from "./Step3StickerPicker";

type Props = {
  generationBusy?: boolean;
  generationError?: string;
  generationNotice?: string;
  lastGeneratedId?: string;
  onGenerate: () => void;
  onCancelGenerate: () => void;
  warnings?: string[];
  name: string;
  sourceWork: string;
  candidates: MemoryCandidate[];
  selectedIds: string[];
  onMove: (id: string) => void;
  onCandidateEdit: (id: string, patch: Pick<MemoryCandidate, "display_title" | "content">) => void;
  onCandidateAdd: (memory: Pick<MemoryCandidate, "display_title" | "content">) => void;
  onCandidateDelete: (id: string) => void;
  seedTags: string[];
  onSeedTagsChange: (next: string[]) => void;
  stickerReferences: VisualReference[];
  stickerLibraryStatus?: "loading" | "ready" | "error";
  onReloadStickerLibrary?: () => void;
  selectedStickerUrls: string[];
  backendPath?: string;
  onStickerSelectionChange: (next: string[]) => void;
  generateAvatar: boolean;
  onGenerateAvatarChange: (next: boolean) => void;
  allowIntimateRelationship: boolean;
  onAllowIntimateRelationshipChange: (next: boolean) => void;
  busy: boolean;
  onCreate: () => void;
};

export default function Step3Memory({
  generationBusy, generationError, generationNotice, lastGeneratedId, onGenerate, onCancelGenerate,
  name,
  sourceWork,
  candidates,
  selectedIds,
  onMove,
  onCandidateEdit,
  onCandidateAdd,
  onCandidateDelete,
  seedTags,
  onSeedTagsChange,
  stickerReferences,
  stickerLibraryStatus,
  onReloadStickerLibrary,
  selectedStickerUrls,
  backendPath,
  onStickerSelectionChange,
  generateAvatar,
  onGenerateAvatarChange,
  allowIntimateRelationship,
  onAllowIntimateRelationshipChange,
  busy,
  onCreate,
}: Props) {
  const tagsRef = useRef<{ commit: () => boolean }>(null);
  const sectionRef = useRef<HTMLElement>(null);
  useEffect(() => { sectionRef.current?.closest<HTMLElement>(".workshop-shell")?.scrollTo({ top: 0 }); }, []);
  const [locateRequest, setLocateRequest] = useState({ id: "", ticket: 0 });
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  return (
    <section ref={sectionRef} className="workshop-step3 px-4">
      {generationNotice && <p role="status" className="mb-2 text-sm text-muted-foreground">{generationNotice}</p>}
      <div className="workshop-step3-left">
        <header className="workshop-step3-left-header">
          <h2 className="sr-only">{STEP3_HEADING}</h2>
          <p className="text-xs text-muted-foreground">点选纳入初始记忆，留空也可创建</p>
        </header>
        <Step3MemoryWall
          generationBusy={generationBusy}
          generationError={generationError}
          lastGeneratedId={lastGeneratedId}
          onGenerate={onGenerate}
          onCancelGenerate={onCancelGenerate}
          locateId={locateRequest.id}
          locateTicket={locateRequest.ticket}
          candidates={candidates}
          selectedIds={selectedSet}
          onToggle={(candidate) => onMove(candidate.id)}
          onEdit={onCandidateEdit}
          onAdd={onCandidateAdd}
          onDelete={onCandidateDelete}
        />
      </div>
      <div className="workshop-step3-right">
        <Step3RightRail
          name={name}
          sourceWork={sourceWork}
          selectedCount={selectedIds.length}
          selectedCandidates={candidates.filter(candidate => selectedSet.has(candidate.id))}
          onLocate={(id) => setLocateRequest(current => ({ id, ticket: current.ticket + 1 }))}
          totalCandidates={candidates.length}
          canCreate={seedTags.length <= 10 && (!stickerLibraryStatus || selectedStickerUrls.every(url => stickerReferences.some(reference => reference.url === url)))}
          generateAvatar={generateAvatar}
          onGenerateAvatarChange={onGenerateAvatarChange}
          allowIntimateRelationship={allowIntimateRelationship}
          onAllowIntimateRelationshipChange={onAllowIntimateRelationshipChange}
          busy={busy}
          onCreate={() => { if (tagsRef.current?.commit()) onCreate(); }}
        >
          <Step3SeedTags ref={tagsRef} tags={seedTags} onChange={onSeedTagsChange} />
          {(stickerReferences.length > 0 || selectedStickerUrls.length > 0 || stickerLibraryStatus === "error") && <Step3StickerPicker references={stickerReferences} selectedUrls={selectedStickerUrls}
            status={stickerLibraryStatus} onReload={onReloadStickerLibrary}
            backendPath={backendPath} onChange={onStickerSelectionChange} />}
        </Step3RightRail>
      </div>
    </section>
  );
}
