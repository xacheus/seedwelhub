import { useEffect, useId, useRef, useState } from 'react';

/**
 * A non-wrapping, touch-scrollable row for page-local navigation controls.
 * Buttons keep their intrinsic width; an overflow hint appears only when the
 * row actually needs horizontal scrolling, and the selected control is brought
 * into view when a deep link or route query selects an off-screen item.
 */
export default function ResponsiveTabs({
  children,
  label = 'Page sections',
  selectedKey,
  className = '',
}) {
  const navRef = useRef(null);
  const hintId = useId();
  const [hasOverflow, setHasOverflow] = useState(false);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return undefined;

    const measure = () => {
      setHasOverflow(nav.scrollWidth > nav.clientWidth + 1);
    };
    measure();

    let observer;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(measure);
      observer.observe(nav);
      Array.from(nav.children).forEach((child) => observer.observe(child));
    }
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [children]);

  useEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector('.tabs__tab.active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [selectedKey]);

  return (
    <div className={`tabs-shell ${className}`.trim()}>
      <div
        ref={navRef}
        className="tabs"
        role="group"
        aria-label={label}
        aria-describedby={hasOverflow ? hintId : undefined}
      >
        {children}
      </div>
      {hasOverflow && (
        <p id={hintId} className="tabs-shell__hint">
          Scroll or swipe horizontally to see all sections.
        </p>
      )}
    </div>
  );
}
