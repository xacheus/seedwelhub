import useLowDataMode from '../../hooks/useLowDataMode';

/**
 * Inline chat <video> that respects low-data mode: with low data enabled we use
 * `preload="none"` so opening a thread never downloads multi-megabyte video
 * bytes for playback the user didn't request. Normal connections keep
 * `preload="metadata"` (poster duration / first frame preview).
 */
export default function ChatVideo({ className, src, controls = false, muted = false }) {
  const lowData = useLowDataMode();
  return (
    <video
      className={className}
      src={src}
      controls={controls}
      muted={muted}
      preload={lowData ? 'none' : 'metadata'}
      playsInline
    />
  );
}
