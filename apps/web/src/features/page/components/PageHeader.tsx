import { useEffect, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { TITLE_MAX, type PageDetail } from "@tn/core/contracts";
import { useDocumentTitle } from "../../../common/routing/index.ts";
import { requestPageComment } from "../../comments/index.ts";
import { take, takePageFocus } from "../../../common/focus/index.ts";
import { useAutoHeight } from "../useAutoHeight.ts";
import { PageHeaderActions } from "./PageHeaderActions.tsx";
import { PageIconPicker } from "./PageIconPicker.tsx";
import { applyTypedAhead, focusBodyEnd, handleTitleKeyDown, handleTitlePaste, singleLine } from "./titleKeys.ts";
import "./PageHeader.css";

export interface PageHeaderProps {
  detail: PageDetail;
  /** The optimistic title; the store debounces the PATCH. */
  draftTitle: string;
  disabled: boolean;
  onTitleChange: (title: string) => void;
  onIconChange?: (icon: string | null) => void;
  /** "Add cover" shows while the page has none; absent where covers cannot be changed. */
  onAddCover?: () => void;
  commentsOpen?: boolean;
  onToggleComments?: () => void;
  actionsSlot?: ReactNode;
}

export function PageHeaderControls({
  icon,
  canEditIcon,
  isOpen,
  onOpenIcon,
  onAddCover,
  onAddComment,
}: {
  icon: string | null;
  canEditIcon: boolean;
  isOpen: boolean;
  onOpenIcon: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onAddCover?: () => void;
  onAddComment?: () => void;
}): ReactElement {
  return (
    <div className={`page-header__controls${isOpen ? " page-header__controls--open" : ""}`}>
      {icon === null && canEditIcon && (
        <button type="button" className="page-header__control" onClick={onOpenIcon}>
          Add icon
        </button>
      )}
      {onAddCover !== undefined && (
        <button type="button" className="page-header__control" onClick={onAddCover}>
          Add cover
        </button>
      )}
      {onAddComment !== undefined && (
        <button type="button" className="page-header__control" onClick={onAddComment}>
          Add comment
        </button>
      )}
    </div>
  );
}

/** Title, Notion hover chrome (Add icon / Add cover / Add comment), comments toggle, and page actions menu. */
export function PageHeader({
  detail,
  draftTitle,
  disabled,
  onTitleChange,
  onIconChange,
  onAddCover,
  commentsOpen = false,
  onToggleComments,
  actionsSlot,
}: PageHeaderProps): ReactElement {
  const titleRef = useRef<HTMLTextAreaElement>(null);
  // Anchored on an element that outlives the pick: "Add icon" goes away once there is an icon.
  const [iconAnchor, setIconAnchor] = useState<HTMLElement | null>(null);
  const isPicking = iconAnchor !== null;
  const toggleIconPicker = (anchor: HTMLElement | null): void => setIconAnchor((open) => (open === null ? anchor : null));
  const icon = detail.page.icon;
  const canEditIcon = !disabled && onIconChange !== undefined;

  // A page opened with an empty title takes the caret there (Notion), once per page.
  const focusedPageRef = useRef<string | null>(null);
  useEffect(() => {
    if (disabled || focusedPageRef.current === detail.page.id) return;
    focusedPageRef.current = detail.page.id;
    const title = titleRef.current;
    const jumped = takePageFocus(detail.page.id);
    if (title === null) return;
    if (draftTitle !== "") {
      if (jumped) focusBodyEnd(title);
      return;
    }
    title.focus();
    applyTypedAhead(title, take(detail.page.id));
  }, [detail.page.id, disabled, draftTitle]);

  useDocumentTitle(`${icon === null ? "" : `${icon} `}${draftTitle || "Untitled"}`);

  useAutoHeight(titleRef);

  return (
    <header className="page-header">
      <PageHeaderActions
        pageId={detail.page.id}
        updatedAt={detail.page.updatedAt}
        commentsOpen={commentsOpen}
        onToggleComments={onToggleComments}
        actionsSlot={actionsSlot}
        template={detail.page.isTemplate === true}
      />
      {icon !== null && (
        <button
          type="button"
          className="page-header__icon"
          aria-label="Change page icon"
          disabled={!canEditIcon}
          onClick={(event) => toggleIconPicker(event.currentTarget)}
        >
          {icon}
        </button>
      )}
      <PageHeaderControls
        icon={icon}
        canEditIcon={canEditIcon}
        isOpen={isPicking}
        onOpenIcon={(event) => toggleIconPicker(event.currentTarget.parentElement)}
        onAddCover={!disabled && detail.page.cover == null ? onAddCover : undefined}
        // Opens the discussion under the title; the panel belongs to the Comments button.
        onAddComment={detail.page.trashedAt == null && detail.page.locked !== true ? () => requestPageComment(detail.page.id) : undefined}
      />
      {isPicking && onIconChange !== undefined && (
        <PageIconPicker
          anchor={iconAnchor}
          currentIcon={icon}
          onSelect={onIconChange}
          onPicked={() => titleRef.current?.focus()}
          onClose={() => setIconAnchor(null)}
        />
      )}
      <textarea
        ref={titleRef}
        className="page-title"
        // Keys held for the editor belong to this page; the textarea outlives it.
        data-page-id={detail.page.id}
        rows={1}
        value={draftTitle}
        placeholder="New page"
        aria-label="Page title"
        readOnly={disabled}
        maxLength={TITLE_MAX}
        dir="auto"
        enterKeyHint="next"
        autoCapitalize="sentences"
        onChange={(event) => onTitleChange(singleLine(event.target.value))}
        onPaste={(event) => handleTitlePaste(event, onTitleChange)}
        onKeyDown={(event) => handleTitleKeyDown(event)}
      />
    </header>
  );
}
