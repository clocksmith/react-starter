import type { ReactNode } from 'react';

export type SplitLayoutProps = {
  readonly main: ReactNode;
  /** The navigation or list pane. Omit it for a single full-height pane. */
  readonly side?: ReactNode;
  /** Accessible name of the side pane's navigation landmark. */
  readonly sideLabel?: string | undefined;
  readonly header?: ReactNode;
  readonly footer?: ReactNode;
};

const present = (node: ReactNode) => node !== undefined && node !== null && node !== false;

/**
 * A page that fills the viewport height: optional header and footer, and between them a side
 * pane beside a main pane. Each pane scrolls on its own. On a narrow screen the side pane sits
 * above the main pane, and nothing overflows sideways. It renders the page's `main` landmark, so
 * use it instead of `PageSurface`, not inside it.
 */
export function SplitLayout({ main, side, sideLabel, header, footer }: SplitLayoutProps) {
  return (
    <div className="ui-split">
      {present(header) && <header className="ui-split-header">{header}</header>}
      <div className="ui-split-body">
        {present(side) && (
          <nav className="ui-split-side" aria-label={sideLabel}>
            {side}
          </nav>
        )}
        <main className="ui-split-main">{main}</main>
      </div>
      {present(footer) && <footer className="ui-split-footer">{footer}</footer>}
    </div>
  );
}
