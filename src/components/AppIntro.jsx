import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { REAL_LOGO_HERO, BRAND_WORDMARK_DARK } from '../assets';
import Icon from './Icon';

// ---------------------------------------------------------------------------
// Opening titles ("action-movie" intro)
//
// One cinematic, skippable sequence that plays once per session when the app
// opens at home:
//
//   0.25s  "Seedwel Investment Limited · Presents"
//   1.15s  official Seedwel mark slams in — flash, light streak, shock ring,
//          rotating halo, short screen shake
//   2.15s  official dark-surface wordmark lockup wipes in (SEEDWEL HUB +
//          "Buy. Sell. Manage. Grow.")
//   2.75s  light sheen sweeps across the wordmark
//   3.05s  "A marketplace built for connection and growth." settles in
//   4.68s  hold ends → the overlay zooms/fades away into the app
//
// INTRO_TIMELINE is the single source of truth: the same numbers drive the JS
// dismissal timers AND are written onto the root element as CSS custom
// properties, so every CSS animation delay in index.css uses `var(--intro-*)`
// and the two can never drift apart.
//
// Accessibility: the whole thing is decorative and skippable at any instant
// (button, click/tap, any key), focus moves to the Skip button while it plays,
// background scrolling is locked, and `prefers-reduced-motion` users go
// straight to the app. main.jsx handles the once-per-session + deep-link skip.
// ---------------------------------------------------------------------------
// `fade` must match the .app-intro transition duration in index.css, and
// `total` (when the overlay is fully gone) is derived from `leave` + `fade`.
const LEAVE_AT = 4680; // hold ends → fade/zoom-out begins
const FADE_MS = 480;
export const INTRO_TIMELINE = Object.freeze({
  presents: 250, // "presents" fades in
  slam: 1150, // logo slams in
  wordmark: 2150, // wordmark lockup wipes in
  sheen: 2750, // light sheen crosses the wordmark
  pitch: 3050, // pitch line settles beneath the lockup
  leave: LEAVE_AT,
  fade: FADE_MS,
  total: LEAVE_AT + FADE_MS, // 5160ms — fully gone, component unmounts
});

// Decorative particle field (deterministic, so it never shifts between
// renders). Each spark twinkles on its own delay/duration after the logo lands.
const SPARKS = [
  { left: '8%', top: '22%', delay: 2.3, dur: 2.6, size: 3 },
  { left: '16%', top: '68%', delay: 2.8, dur: 3.1, size: 2 },
  { left: '24%', top: '34%', delay: 2.5, dur: 2.4, size: 2 },
  { left: '31%', top: '82%', delay: 3.1, dur: 3.3, size: 3 },
  { left: '42%', top: '16%', delay: 2.4, dur: 2.9, size: 2 },
  { left: '55%', top: '76%', delay: 2.7, dur: 2.5, size: 3 },
  { left: '63%', top: '26%', delay: 2.6, dur: 3.2, size: 2 },
  { left: '72%', top: '80%', delay: 2.4, dur: 2.7, size: 2 },
  { left: '81%', top: '38%', delay: 2.9, dur: 3.0, size: 3 },
  { left: '90%', top: '64%', delay: 2.6, dur: 2.4, size: 2 },
  { left: '68%', top: '48%', delay: 3.3, dur: 3.4, size: 2 },
  { left: '36%', top: '52%', delay: 3.5, dur: 2.8, size: 2 },
  { left: '50%', top: '90%', delay: 3.0, dur: 3.1, size: 3 },
  { left: '14%', top: '12%', delay: 3.2, dur: 2.6, size: 2 },
  { left: '94%', top: '18%', delay: 3.4, dur: 3.3, size: 2 },
  { left: '6%', top: '46%', delay: 2.9, dur: 2.9, size: 2 },
];

// Keys that must not dismiss the intro: modifier keys alone are not an intent
// to skip, and Ctrl/Cmd/Alt combinations belong to the browser (reload, zoom,
// history…). Tab is handled separately — it is trapped inside the dialog so
// focus can never wander into the app behind the overlay.
const NON_SKIP_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

function isSkipKey(event) {
  if (event.defaultPrevented) return false;
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  return !NON_SKIP_KEYS.has(event.key);
}

export default function AppIntro({ onDone }) {
  const [leaving, setLeaving] = useState(false);
  const timersRef = useRef([]);
  const doneRef = useRef(false);
  const leavingRef = useRef(false);
  const skipRef = useRef(null);
  const onDoneRef = useRef(onDone);

  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  const clearTimers = () => {
    timersRef.current.forEach(clearTimeout);
    timersRef.current = [];
  };

  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    clearTimers();
    onDoneRef.current?.();
  }, []);

  const skip = useCallback(() => {
    if (doneRef.current || leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    clearTimers();
    timersRef.current.push(setTimeout(finish, INTRO_TIMELINE.fade));
  }, [finish]);

  useEffect(() => {
    // Respect reduced motion — go straight to the app.
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      finish();
      return undefined;
    }

    // Swallow wheel / touch scrolling while the overlay is up. Doing it with
    // listeners instead of `overflow: hidden` keeps the desktop scrollbar (and
    // therefore the layout behind) from shifting when the intro leaves.
    const blockScroll = (event) => event.preventDefault();

    // Move keyboard focus into the dialog so Enter/Space/Escape work at once.
    skipRef.current?.focus({ preventScroll: true });

    // Start the dismissal timers on the frame the overlay is actually painted:
    // that is when the CSS animations begin, so the JS timers and the CSS
    // choreography stay in sync even if mounting the app briefly blocks the
    // main thread.
    let frame1 = 0;
    let frame2 = 0;
    frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        timersRef.current.push(
          setTimeout(() => setLeaving(true), INTRO_TIMELINE.leave),
          setTimeout(finish, INTRO_TIMELINE.total)
        );
      });
    });

    const onKey = (event) => {
      // The Skip button is the dialog's only control, so Tab simply stays on
      // it — focus must never escape to the app behind the overlay.
      if (event.key === 'Tab') {
        event.preventDefault();
        skipRef.current?.focus({ preventScroll: true });
        return;
      }
      if (!isSkipKey(event)) return;
      event.preventDefault();
      skip();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('wheel', blockScroll, { passive: false });
    window.addEventListener('touchmove', blockScroll, { passive: false });

    return () => {
      cancelAnimationFrame(frame1);
      cancelAnimationFrame(frame2);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('wheel', blockScroll);
      window.removeEventListener('touchmove', blockScroll);
      clearTimers();
    };
  }, [finish, skip]);

  // Hand the same numbers to CSS so every animation delay matches the JS
  // timers above (see `.app-intro` in index.css).
  const styleVars = useMemo(
    () => ({
      '--intro-presents': `${INTRO_TIMELINE.presents}ms`,
      '--intro-slam': `${INTRO_TIMELINE.slam}ms`,
      '--intro-wordmark': `${INTRO_TIMELINE.wordmark}ms`,
      '--intro-sheen': `${INTRO_TIMELINE.sheen}ms`,
      '--intro-pitch': `${INTRO_TIMELINE.pitch}ms`,
      '--intro-leave': `${INTRO_TIMELINE.leave}ms`,
      '--intro-fade': `${INTRO_TIMELINE.fade}ms`,
      '--intro-total': `${INTRO_TIMELINE.total}ms`,
    }),
    []
  );

  return (
    <div
      className={`app-intro ${leaving ? 'is-leaving' : ''}`}
      style={styleVars}
      role="dialog"
      aria-modal="true"
      aria-label="Seedwel Hub opening titles"
      onClick={skip}
    >
      {/* Backdrop: deep navy wash + two slow green/navy auroras + vignette */}
      <div className="app-intro__backdrop" aria-hidden="true">
        <span className="app-intro__aurora app-intro__aurora--a" />
        <span className="app-intro__aurora app-intro__aurora--b" />
        <span className="app-intro__vignette" />
      </div>

      {/* Letterbox bars */}
      <div className="app-intro__bar app-intro__bar--top" aria-hidden="true" />
      <div className="app-intro__bar app-intro__bar--bottom" aria-hidden="true" />

      {/* Full-screen light effects (behind the stage, above the backdrop) */}
      <div className="app-intro__fx" aria-hidden="true">
        <span className="app-intro__streak" />
        <span className="app-intro__flash" />
        <div className="app-intro__sparks">
          {SPARKS.map((s, i) => (
            <span
              key={i}
              className="app-intro__spark"
              style={{
                left: s.left,
                top: s.top,
                width: s.size,
                height: s.size,
                animationDelay: `${s.delay}s`,
                animationDuration: `${s.dur}s`,
              }}
            />
          ))}
        </div>
      </div>

      {/* Center stage: presents → mark (with halo/glow/shock ring) → official
          wordmark lockup + sheen → pitch line */}
      <div className="app-intro__stage">
        <p className="app-intro__presents">
          <span>Seedwel Investment Limited</span>
          <em>Presents</em>
        </p>

        <div className="app-intro__crest">
          <span className="app-intro__halo" aria-hidden="true" />
          <span className="app-intro__glow" aria-hidden="true" />
          <span className="app-intro__pulse" aria-hidden="true" />
          {/* The high-resolution (512px) transparent mark so the single
              full-screen surface never upscales the 256px UI logo. React 18
              passes lowercase `fetchpriority` straight to the DOM. */}
          <img
            className="app-intro__logo"
            src={REAL_LOGO_HERO}
            alt=""
            width="256"
            height="301"
            loading="eager"
            decoding="async"
            fetchpriority="high"
            draggable={false}
          />
        </div>

        <h1 className="app-intro__wordmark">
          {/* Official Seedwel Hub lockup, reversed for dark surfaces (from the
              same source artwork as wordmarklogo.png). */}
          <img
            src={BRAND_WORDMARK_DARK}
            alt="Seedwel Hub — Buy. Sell. Manage. Grow."
            width="960"
            height="186"
            loading="eager"
            decoding="async"
            draggable={false}
          />
          <span className="app-intro__sheen" aria-hidden="true" />
        </h1>

        <p className="app-intro__pitch">A marketplace built for connection and growth.</p>
      </div>

      {/* Time-progress bar: the duration reads as intentional and the intro is
          obviously skippable at any moment. */}
      <div className="app-intro__progress" aria-hidden="true" />

      <button
        ref={skipRef}
        type="button"
        className="app-intro__skip"
        onClick={skip}
      >
        Skip intro <Icon name="arrowRight" size={14} />
      </button>
    </div>
  );
}
