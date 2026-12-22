// The composer area of ConversationThread: the read-only notice, or the draft sync notice plus the message form (moved
// out of it unchanged in WP 2.11 to keep that file under the line ceiling). State and effects stay in the thread; this
// only renders what it is given.
import type { RichBody, SbarIssue } from "@chartwarden/types";
import { Button, Glyph } from "@chartwarden/ui";
import type {
  FormEvent,
  JSX,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  RefObject,
} from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AttachButton, AttachmentChips, CameraButton } from "./attachment-composer";
import { voiceNoteNeedsText } from "./attachment-utils";
import type { ClinicalLinkCandidateSource, DraftClinicalLink } from "./clinical-link-kinds";
import {
  ClinicalLinkPicker,
  ClinicalLinkTray,
  triggerIndex,
  useClinicalLinkPicker,
} from "./clinical-link-picker";
import { ComposerFooter } from "./composer-footer";
import { DraftSyncNotice } from "./draft-conflict-prompt";
import { MedicationQuestionButton } from "./medication-question-button";
import { MentionMenu, mentionOptionId } from "./mention-menu";
import { activeMentionQuery, reconcileReferences } from "./mention-utils";
import type { ChannelSummary, MessageReferenceInput } from "./messaging-types";
import { channelLabel } from "./messaging-utils";
import {
  NEEDS_RESPONSE_PICKER_ID,
  type NeedsResponse,
  NeedsResponseControl,
  needsRecipient,
} from "./needs-response-control";
import { NonMemberMentionPrompt } from "./non-member-mention-prompt";
import { PollCreateButton } from "./poll-create-button";
import { RoleSendButton } from "./role-send-button";
import { SbarFormDialog } from "./sbar-form-dialog";
import { sbarAllowedInChannel, sbarOfferedInChannel } from "./sbar-utils";
import { ScheduleSendButton } from "./schedule-send-button";
import { TemplatePicker } from "./template-picker";
import { UrgentMessageButton } from "./urgent-message-button";
import type { AttachmentUploads } from "./use-attachment-upload";
import type { useMentionPicker } from "./use-mention-picker";
import type { SbarCompose } from "./use-sbar-compose";
import { useSbarFlag, useSbarPolicy } from "./use-sbar-policy";
import type { ServerDraftSync } from "./use-server-draft";
import { VoiceRecorderButton } from "./voice-recorder";

type MentionPicker = ReturnType<typeof useMentionPicker>;

interface FloatingMenuPosition {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
}

function ComposerActionMenu({ children }: { children: ReactNode }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<FloatingMenuPosition>({
    top: 0,
    left: 0,
    width: 0,
    maxHeight: 0,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const placePanel = (): void => {
      const trigger = triggerRef.current;
      const panel = panelRef.current;
      if (!trigger || !panel) return;
      const rect = trigger.getBoundingClientRect();
      const gap = 12;
      const width = Math.min(420, Math.max(240, window.innerWidth - gap * 2));
      const maxHeight = Math.min(480, window.innerHeight * 0.7, window.innerHeight - gap * 2);
      const panelHeight = Math.min(panel.scrollHeight, maxHeight);
      const above = rect.top - gap;
      const below = window.innerHeight - rect.bottom - gap;
      const placeAbove = above >= Math.min(panelHeight, 200) || above >= below;
      const left = Math.min(
        Math.max(gap, rect.left),
        Math.max(gap, window.innerWidth - width - gap),
      );
      const top = placeAbove
        ? Math.max(gap, rect.top - Math.min(panelHeight, above) - 8)
        : Math.min(window.innerHeight - panelHeight - gap, rect.bottom + 8);
      setPosition({
        top,
        left,
        width,
        maxHeight: Math.min(maxHeight, Math.max(160, Math.max(above, below) - gap)),
      });
    };
    placePanel();
    window.addEventListener("resize", placePanel);
    window.addEventListener("scroll", placePanel, true);
    const focusFirstAction = window.requestAnimationFrame(() => {
      // A pointer user may already be moving through the menu. Do not steal focus after that interaction.
      if (document.activeElement !== triggerRef.current) return;
      panelRef.current
        ?.querySelector<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]',
        )
        ?.focus();
    });
    return () => {
      window.cancelAnimationFrame(focusFirstAction);
      window.removeEventListener("resize", placePanel);
      window.removeEventListener("scroll", placePanel, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (
        target instanceof Node &&
        !panelRef.current?.contains(target) &&
        !triggerRef.current?.contains(target) &&
        !(target instanceof Element && target.closest(".wx-nested-composer-overlay")) &&
        !(target instanceof Element && target.closest(".wx-modal-scrim"))
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(".wx-nested-composer-overlay")) {
        return;
      }
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="wx-composer-more"
        aria-label="More message actions"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Glyph name="plus" size={15} /> <span>More</span>
      </button>
      {open
        ? createPortal(
            <div
              ref={panelRef}
              className="wx-composer-actions-panel"
              role="dialog"
              aria-label="More message actions"
              style={{
                position: "fixed",
                top: position.top,
                left: position.left,
                width: position.width,
                maxHeight: position.maxHeight,
                visibility: position.width === 0 ? "hidden" : "visible",
              }}
            >
              {children}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export interface ThreadComposerProps {
  channel: ChannelSummary;
  composerHidden: boolean;
  loadError: string | null;
  serverDraft: ServerDraftSync;
  textareaRef: RefObject<HTMLTextAreaElement>;
  attachButtonRef: RefObject<HTMLButtonElement>;
  composingRef: { current: boolean };
  draft: string;
  setDraft: (draft: string) => void;
  draftReferences: MessageReferenceInput[];
  setDraftReferences: (references: MessageReferenceInput[]) => void;
  /** WP 3.3: the SBAR form's state, the server's field errors for it, and how to send a finished SBAR body. */
  sbar: SbarCompose;
  sbarIssues: readonly SbarIssue[];
  onSendSbar: (body: RichBody) => void;
  /** WP 3.2: links chosen for this draft, and how to change them. */
  draftLinks: readonly DraftClinicalLink[];
  addDraftLink: (link: DraftClinicalLink) => void;
  removeDraftLink: (link: DraftClinicalLink) => void;
  /** Overrides the default candidate source (the owning modules' patient-scoped list routes). */
  linkCandidateSource?: ClinicalLinkCandidateSource;
  uploads: AttachmentUploads;
  sending: boolean;
  /** G2: the "Needs a response" control's state (owned by the thread because the sender reads it). */
  needsResponse: NeedsResponse;
  send: (event?: FormEvent) => Promise<void>;
  sendError: string | null;
  clearSendError: () => void;
  sendHint: string | null;
  onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
  onInsertSavedReply: (text: string) => void;
  /** WP 2.10: a poll was posted; the thread reloads so it shows without waiting for the next poll. */
  onPollCreated: () => void;
  mentionQuery: MentionPicker["query"];
  setMentionQuery: MentionPicker["setQuery"];
  pendingAdd: MentionPicker["pendingAdd"];
  mentionAdding: MentionPicker["adding"];
  mentionAddFailed: MentionPicker["addFailed"];
  canAddMention: MentionPicker["canAdd"];
  mentionMenu: MentionPicker["menu"];
  addToConversation: MentionPicker["addToConversation"];
  dismissMentionAdd: MentionPicker["dismissMentionAdd"];
}

export function ThreadComposer({
  channel,
  composerHidden,
  loadError,
  serverDraft,
  textareaRef,
  attachButtonRef,
  composingRef,
  draft,
  setDraft,
  draftReferences,
  setDraftReferences,
  sbar,
  sbarIssues,
  onSendSbar,
  draftLinks,
  addDraftLink,
  removeDraftLink,
  linkCandidateSource,
  uploads,
  sending,
  needsResponse,
  send,
  sendError,
  clearSendError,
  sendHint,
  onKeyDown,
  onInsertSavedReply,
  onPollCreated,
  mentionQuery,
  setMentionQuery,
  pendingAdd,
  mentionAdding,
  mentionAddFailed,
  canAddMention,
  mentionMenu,
  addToConversation,
  dismissMentionAdd,
}: ThreadComposerProps): JSX.Element {
  // WP 3.3: SBAR is offered when the flag is on, the channel kind allows it and the policy loads (the policy may also
  // require a care-team conversation). Anything else hides the item.
  const sbarFlag = useSbarFlag();
  const policyState = useSbarPolicy(sbarFlag && sbarAllowedInChannel(channel.kind));
  const sbarPolicy = policyState.status === "ready" ? policyState.policy : null;
  const sbarOffered =
    sbarPolicy !== null && sbarOfferedInChannel(channel.kind, sbarPolicy.requirePatientChannel);
  // "saved" is claimed only once the server confirmed exactly what the composer holds now.
  const sbarNote =
    serverDraft.saveFailed || serverDraft.saveGaveUp
      ? "SBAR draft (not saved)"
      : serverDraft.sbarSaved
        ? "SBAR draft saved"
        : "SBAR draft";
  const pickerToggleRef = useRef<HTMLButtonElement>(null);
  const closeSbar = (discard: boolean): void => {
    if (discard) sbar.finish();
    else sbar.hide();
    pickerToggleRef.current?.focus();
  };
  // Links need a patient scope: only a care-team conversation has one.
  const linkPicker = useClinicalLinkPicker(
    channel.kind === "care_team" ? channel.subjectId : null,
    linkCandidateSource,
  );
  // Where the `#`/`+` was typed, so closing the picker puts the caret back there instead of at the end.
  const triggerAtRef = useRef<number | null>(null);
  const pickerOpen = linkPicker.open;
  // The swallowed `#`/`+`, and whether a record was chosen: closing the picker without a choice gives the symbol back.
  const triggerCharRef = useRef<string | null>(null);
  const linkChosenRef = useRef(false);
  const pendingCaretRef = useRef<number | null>(null);
  const latestDraft = useRef({ draft, draftReferences });
  latestDraft.current = { draft, draftReferences };
  // A channel switch needs no reset here: ConversationThread is keyed by channel, so the picker remounts closed.
  useEffect(() => {
    if (pickerOpen) return;
    const at = triggerAtRef.current;
    const char = triggerCharRef.current;
    if (at !== null && char !== null && !linkChosenRef.current) {
      const { draft: current, draftReferences: refs } = latestDraft.current;
      const restored = current.slice(0, at) + char + current.slice(at);
      setDraftReferences(reconcileReferences(current, restored, refs));
      setDraft(restored);
      pendingCaretRef.current = at + char.length;
    }
    triggerAtRef.current = null;
    triggerCharRef.current = null;
    linkChosenRef.current = false;
  }, [pickerOpen, setDraft, setDraftReferences]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after the restored symbol lands in the textarea
  useEffect(() => {
    const caret = pendingCaretRef.current;
    if (caret === null) return;
    pendingCaretRef.current = null;
    textareaRef.current?.setSelectionRange(caret, caret);
  }, [draft]);
  function restoreComposerFocus(): void {
    const box = textareaRef.current;
    box?.focus();
    const at = triggerAtRef.current;
    if (box && at !== null) {
      const caret = Math.min(at, box.value.length);
      box.setSelectionRange(caret, caret);
    }
  }
  return composerHidden ? (
    <output className="wx-messaging-archived">
      <Glyph name="lock" size={16} />
      {channel.archivedAt
        ? "This conversation is archived. Message history remains read-only."
        : loadError
          ? "Messaging is unavailable until access can be verified."
          : "Only administrators can post announcements."}
    </output>
  ) : (
    <>
      <DraftSyncNotice sync={serverDraft} />
      <form className="wx-message-composer" onSubmit={(event) => void send(event)}>
        <label htmlFor="messaging-composer" className="sr-only">
          Message
        </label>
        <ClinicalLinkTray
          links={draftLinks}
          textEmpty={!draft.trim()}
          onRemove={(link) => {
            removeDraftLink(link);
            textareaRef.current?.focus();
          }}
        />
        <AttachmentChips uploads={uploads} disabled={sending} attachButtonRef={attachButtonRef} />

        {sbarOffered && sbarPolicy && !sbar.open && sbar.draft !== null ? (
          <span className="wx-sbar-draft-note">
            <Glyph name="file-text" size={14} />
            <output aria-label={sbarNote}>{sbarNote}</output>
            <Button
              type="button"
              tone="secondary"
              disabled={sending}
              aria-label="Open SBAR draft"
              onClick={() => {
                clearSendError();
                sbar.show();
              }}
            >
              Open
            </Button>
          </span>
        ) : null}

        <div className="wx-composer-main-row">
          <textarea
            ref={textareaRef}
            id="messaging-composer"
            aria-label="Message"
            rows={1}
            placeholder={`Message ${channelLabel(channel)}…`}
            value={draft}
            disabled={sending}
            aria-autocomplete="list"
            aria-controls={
              mentionQuery && !pendingAdd ? "messaging-mention-suggestions" : undefined
            }
            aria-activedescendant={
              mentionQuery &&
              !pendingAdd &&
              !mentionMenu.loading &&
              !mentionMenu.error &&
              mentionMenu.candidates.length > 0
                ? mentionOptionId(mentionMenu.activeIndex)
                : undefined
            }
            onChange={(event) => {
              const typed = event.target.value;
              const cursorAt = event.target.selectionStart ?? typed.length;
              // `#` / `+` at the start of a word opens the link picker instead of landing in the text.
              // Not mid-composition (IME), and not a paste: only a typed character counts.
              const inputType = (event.nativeEvent as { inputType?: string }).inputType;
              const typedByHand =
                !composingRef.current && (inputType === undefined || inputType === "insertText");
              const trigger =
                linkPicker.enabled && typedByHand ? triggerIndex(draft, typed, cursorAt) : null;
              const next =
                trigger === null ? typed : typed.slice(0, trigger) + typed.slice(trigger + 1);
              if (trigger !== null) {
                triggerAtRef.current = trigger;
                triggerCharRef.current = typed.charAt(trigger);
                linkChosenRef.current = false;
                linkPicker.setOpen(true);
              }
              const nextReferences = reconcileReferences(draft, next, draftReferences);
              setDraftReferences(nextReferences);
              setDraft(next);
              const cursor = trigger === null ? cursorAt : trigger;
              setMentionQuery(activeMentionQuery(next, cursor, nextReferences));
              dismissMentionAdd();
              if (sendError) clearSendError();
            }}
            onKeyDown={onKeyDown}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
          />
          <AttachButton uploads={uploads} disabled={sending} buttonRef={attachButtonRef} />
          <ComposerActionMenu>
            <section className="wx-composer-action-group" aria-label="Attachments and records">
              <h3>Attachments and records</h3>
              <div className="wx-composer-tools">
                <CameraButton uploads={uploads} disabled={sending} />
                <VoiceRecorderButton uploads={uploads} disabled={sending} />
                <ClinicalLinkPicker
                  picker={linkPicker}
                  links={draftLinks}
                  disabled={sending}
                  onAdd={(link) => {
                    linkChosenRef.current = true;
                    addDraftLink(link);
                  }}
                  onClosed={restoreComposerFocus}
                />
                <TemplatePicker
                  disabled={sending}
                  onInsert={onInsertSavedReply}
                  onClosed={() => textareaRef.current?.focus()}
                  toggleRef={pickerToggleRef}
                  onOpened={() => {
                    if (policyState.status === "transient") policyState.reload();
                  }}
                  {...(sbarOffered
                    ? {
                        onChooseSbar: () => {
                          clearSendError();
                          sbar.show();
                        },
                      }
                    : {})}
                />
              </div>
            </section>
            <section className="wx-composer-action-group" aria-label="Message options">
              <h3>Message options</h3>
              <div className="wx-composer-tools">
                <PollCreateButton
                  channelId={channel.channelId}
                  kind={channel.kind}
                  disabled={sending}
                  onCreated={onPollCreated}
                />
                <MedicationQuestionButton
                  channelId={channel.channelId}
                  kind={channel.kind}
                  disabled={sending}
                  onSent={onPollCreated}
                />
                <UrgentMessageButton
                  channelId={channel.channelId}
                  kind={channel.kind}
                  disabled={sending}
                  onThreadChanged={onPollCreated}
                  statusResetKey={draft}
                />
                <RoleSendButton
                  channelId={channel.channelId}
                  kind={channel.kind}
                  disabled={sending}
                  onThreadChanged={onPollCreated}
                  statusResetKey={draft}
                />
              </div>
            </section>
            <section className="wx-composer-action-group" aria-label="Delivery options">
              <h3>Delivery options</h3>
              <div className="wx-composer-tools">
                <NeedsResponseControl state={needsResponse} disabled={sending} />
                <ScheduleSendButton
                  channelId={channel.channelId}
                  text={draft}
                  disabled={sending}
                  hasMentions={draftReferences.length > 0}
                  focusTargetId="messaging-composer"
                  disabledReason={
                    uploads.chips.length > 0 ? "Attachments cannot be scheduled." : undefined
                  }
                  onScheduled={() => {
                    setDraft("");
                    setDraftReferences([]);
                  }}
                />
              </div>
            </section>
          </ComposerActionMenu>
          <Button
            type="submit"
            size="lg"
            disabled={
              sending ||
              (!draft.trim() && uploads.sendableIds.length === 0) ||
              uploads.blocksSend ||
              voiceNoteNeedsText(uploads.chips, draft) ||
              needsRecipient(needsResponse)
            }
            loading={sending}
            aria-label="Send"
            aria-describedby={
              needsRecipient(needsResponse)
                ? NEEDS_RESPONSE_PICKER_ID
                : sendHint
                  ? "messaging-send-hint"
                  : undefined
            }
          >
            <Glyph name="send" size={16} /> <span>Send</span>
          </Button>
        </div>
        <NonMemberMentionPrompt
          person={pendingAdd?.person ?? null}
          canAdd={canAddMention}
          adding={mentionAdding}
          failed={mentionAddFailed}
          added={pendingAdd?.stage === "added"}
          onAdd={() => void addToConversation()}
          onDismiss={() => {
            dismissMentionAdd();
            setMentionQuery(null);
            textareaRef.current?.focus();
          }}
        />
        {!pendingAdd && mentionQuery ? <MentionMenu {...mentionMenu} /> : null}
        <ComposerFooter sendHint={sendHint} sendError={sendError} sending={sending} />
      </form>
      {sbarOffered && sbarPolicy && sbar.open ? (
        <SbarFormDialog
          policy={sbarPolicy}
          values={sbar.values}
          onChange={sbar.setValues}
          sending={sending}
          serverIssues={sbarIssues}
          onEdit={clearSendError}
          sendError={sendError}
          onSubmit={onSendSbar}
          onCancel={() => closeSbar(false)}
          onDiscard={() => closeSbar(true)}
        />
      ) : null}
    </>
  );
}
