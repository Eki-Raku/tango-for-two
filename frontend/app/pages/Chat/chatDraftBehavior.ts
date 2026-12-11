type SubmittedDraftOutcomeInput = {
  succeeded: boolean;
  submittedDraft: string;
  storedDraft?: string;
  currentComposerDraft: string;
  hasNewerComposerEdit: boolean;
};

type SubmittedDraftOutcome = {
  draftToRestore: string | null;
  shouldClearStoredDraft: boolean;
};

export function resolveSubmittedDraftOutcome({
  succeeded,
  submittedDraft,
  storedDraft,
  currentComposerDraft,
  hasNewerComposerEdit,
}: SubmittedDraftOutcomeInput): SubmittedDraftOutcome {
  if (succeeded) {
    return {
      draftToRestore: null,
      shouldClearStoredDraft: !hasNewerComposerEdit && storedDraft === submittedDraft,
    };
  }

  return {
    draftToRestore: hasNewerComposerEdit && currentComposerDraft
      ? `${submittedDraft}\n${currentComposerDraft}`
      : submittedDraft,
    shouldClearStoredDraft: false,
  };
}
