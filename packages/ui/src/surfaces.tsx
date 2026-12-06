import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { ContentArea } from './theme.js';

export type PageSurfaceProps = {
  readonly title: string;
  readonly children: ReactNode;
};

/**
 * Ordinary page structure. Feature code supplies content, never layout values.
 *
 * When a page replaces another, the control that was pressed is gone and the browser drops focus
 * to the document. The new page's title then takes focus, so a keyboard user continues from the
 * top of the page and a screen reader announces where they are. Focus that is still on a
 * surviving element is left alone, and so is a first load, before the person has used the page.
 */
export function PageSurface({ title, children }: PageSurfaceProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const element = heading.current;
    const page = element?.ownerDocument;
    if (!element || !page) return;
    // Absent in older browsers and in jsdom; focus is then left where the browser put it.
    const used = page.defaultView?.navigator.userActivation?.hasBeenActive ?? false;
    const lost = page.activeElement === null || page.activeElement === page.body;
    if (used && lost) element.focus();
  }, [title]);
  return (
    <div className="ui-page">
      <header className="ui-page-bar">
        <h1 ref={heading} className="ui-page-title" tabIndex={-1}>
          {title}
        </h1>
      </header>
      <main>
        <ContentArea>
          <Section>{children}</Section>
        </ContentArea>
      </main>
    </div>
  );
}

export type SectionProps = { readonly children: ReactNode };

/** Vertical content rhythm shared by pages, forms and cards. */
export function Section({ children }: SectionProps) {
  return <div className="ui-section">{children}</div>;
}

export type ActionGroupProps = { readonly children: ReactNode };

/** A row of related actions that wraps on narrow screens. */
export function ActionGroup({ children }: ActionGroupProps) {
  return <div className="ui-action-group">{children}</div>;
}

export type SecondaryActionProps = {
  readonly label: string;
  readonly onPress?: (() => void) | undefined;
};

/** A low-emphasis action. Omit `onPress` to disable it. */
export function SecondaryAction({ label, onPress }: SecondaryActionProps) {
  return (
    <button
      type="button"
      className="ui-button ui-button-text"
      disabled={!onPress}
      onClick={onPress}
    >
      {label}
    </button>
  );
}

export type SectionHeadingProps = {
  readonly title: string;
  readonly eyebrow?: string;
  readonly description?: string;
};

export function SectionHeading({ title, eyebrow, description }: SectionHeadingProps) {
  return (
    <div className="ui-heading">
      {eyebrow && <p className="ui-eyebrow">{eyebrow}</p>}
      <h2 className="ui-heading-title">{title}</h2>
      {description && <p className="ui-heading-description">{description}</p>}
    </div>
  );
}

export type ContentCardProps = { readonly children: ReactNode };

export function ContentCard({ children }: ContentCardProps) {
  return (
    <div className="ui-card ui-card-padded">
      <Section>{children}</Section>
    </div>
  );
}

export type BodyCopyProps = {
  readonly children: string;
  readonly tone?: 'default' | 'error';
  readonly live?: boolean;
};

export function BodyCopy({ children, tone = 'default', live = false }: BodyCopyProps) {
  return (
    <p
      className={tone === 'error' ? 'ui-error' : 'ui-body'}
      role={live ? (tone === 'error' ? 'alert' : 'status') : undefined}
    >
      {children}
    </p>
  );
}

export type ActionTileProps = {
  readonly title: string;
  readonly status: ReactNode;
  readonly onPress: () => void;
  readonly highlighted?: boolean;
};

/** A navigable resource, independent of models, repositories or accounts. */
export function ActionTile({ title, status, onPress, highlighted = false }: ActionTileProps) {
  return (
    <button type="button" className="ui-card ui-tile" onClick={onPress}>
      <span className="ui-tile-mark" data-highlighted={highlighted} aria-hidden="true" />
      <span className="ui-tile-text">
        <span className="ui-tile-title">{title}</span>
        {/* A space keeps the title and status as separate words in the button's accessible name. */}{' '}
        {status}
      </span>
      <span className="ui-tile-arrow" aria-hidden="true">
        →
      </span>
    </button>
  );
}

export type StatusBadgeProps = {
  readonly label: string;
  readonly highlighted?: boolean;
};

export function StatusBadge({ label, highlighted = false }: StatusBadgeProps) {
  return (
    <span className="ui-badge" data-highlighted={highlighted}>
      {label}
    </span>
  );
}

export type NoteInputProps = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly label: string;
  readonly hint: string;
  readonly readOnly?: boolean;
  readonly errorMessage?: string | undefined;
};

/** A labelled multi-line text field. The caller owns the text. */
export function NoteInput({
  value,
  onChange,
  label,
  hint,
  readOnly = false,
  errorMessage,
}: NoteInputProps) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="ui-field">
      <label className="ui-label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        className="ui-textarea"
        rows={3}
        value={value}
        placeholder={hint}
        readOnly={readOnly}
        aria-invalid={errorMessage ? true : undefined}
        aria-describedby={errorMessage ? errorId : undefined}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      <p id={errorId} className="ui-error" role="status" aria-live="polite">
        {errorMessage ?? null}
      </p>
    </div>
  );
}
