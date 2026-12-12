import { useCallback, useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';

import { useViewVisible } from '../../app/view-visibility';
import { useMediaQuery, WIDE_LAYOUT_QUERY } from '../../hooks/use-media-query';
import { cx } from './cx';

/**
 * A list that scrolls on its own in the wide layout (1024px and up) and simply flows with the
 * page when the layout stacks (tablet and mobile), so touch screens never get a scroll area
 * inside a scrolling page.
 *
 * While it scrolls it is a labelled, focusable region, so keyboard users can scroll it with the
 * arrow keys. Its scroll position survives switching to the other view and back.
 * `maxHeightClassName` sets the wide-layout height limit (use `lg:` classes).
 */
export function ScrollArea({
  label,
  maxHeightClassName,
  children,
  ref: externalRef,
}: {
  label: string;
  maxHeightClassName: string;
  children: ReactNode;
  /** Optional access to the scrolling element (for example to save and restore its position). */
  ref?: Ref<HTMLDivElement> | undefined;
}) {
  const scrolls = useMediaQuery(WIDE_LAYOUT_QUERY);
  const visible = useViewVisible();
  const ref = useRef<HTMLDivElement | null>(null);
  const savedTopRef = useRef(0);
  const setRef = useCallback(
    (element: HTMLDivElement | null) => {
      ref.current = element;
      if (typeof externalRef === 'function') {
        externalRef(element);
      } else if (externalRef !== null && externalRef !== undefined) {
        externalRef.current = element;
      }
    },
    [externalRef],
  );

  // A hidden view's boxes are discarded, which resets their scroll offset: put it back.
  useLayoutEffect(() => {
    if (visible && ref.current !== null && savedTopRef.current > 0) {
      ref.current.scrollTop = savedTopRef.current;
    }
  }, [visible]);

  return (
    <div
      ref={setRef}
      role={scrolls ? 'region' : undefined}
      aria-label={scrolls ? label : undefined}
      tabIndex={scrolls ? 0 : undefined}
      onScroll={(event) => {
        savedTopRef.current = event.currentTarget.scrollTop;
      }}
      className={cx(
        // `relative` contains absolutely positioned descendants (such as visually hidden
        // labels), which would otherwise escape the clip and stretch the page. The padding keeps
        // focus outlines and selection rings of the rows inside the clip area.
        'relative min-h-0 rounded-md lg:scroll-area lg:-m-1 lg:overflow-y-auto lg:overscroll-contain lg:p-1',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
        maxHeightClassName,
      )}
    >
      {children}
    </div>
  );
}
