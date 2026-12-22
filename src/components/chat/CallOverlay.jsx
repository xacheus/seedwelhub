import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Avatar from '../Avatar';
import { formatDuration } from '../../utils/chat';
import Icon from '../Icon';

// ---------------------------------------------------------------------------
// Voice / video call overlay — UI scaffold ONLY.
//
// WebRTC signalling is not wired up yet. This overlay is kept as the future
// call surface and is deliberately honest: it never claims a call connected,
// never runs a fake "connected" timer, and tells the user plainly that calls
// are not available yet. The chat header no longer opens it; ending/closing
// always cleans the camera stream up.
// ---------------------------------------------------------------------------

export default function CallOverlay({ call, onClose }) {
  const { name, photo, video } = call || {};
  const [elapsed, setElapsed] = useState(0);
  const [connected, setConnected] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [micMuted, setMicMuted] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  useEffect(() => {
    if (!call) return undefined;
    // No timer pretends the call connects — WebRTC is not implemented.
    setConnected(false);
    return undefined;
  }, [call]);

  useEffect(() => {
    let cancelled = false;
    if (!call || !video) return undefined;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('This browser does not support camera preview.');
      return undefined;
    }
    navigator.mediaDevices
      .getUserMedia({ video: true, audio: false })
      .then((stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
      })
      .catch(() => {
        if (!cancelled) setCameraError('Camera unavailable — check permissions.');
      });
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [call, video]);

  useEffect(() => {
    const handleKey = (event) => {
      if (event.key === 'Escape' && call) onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [call, onClose]);

  if (!call) return null;

  return createPortal(
    <div className="call-overlay" role="dialog" aria-modal="true" aria-label={`Call with ${name}`}>
      <div className="call-overlay__card">
        <div className={`call-overlay__stage${video ? ' call-overlay__stage--video' : ''}`}>
          {video && !cameraError && (
            <video ref={videoRef} autoPlay playsInline muted className="call-overlay__video" />
          )}
          {video && cameraError && <div className="call-overlay__camera-error">{cameraError}</div>}
          {!video && <Avatar src={photo} name={name} size="lg" />}
        </div>
        <h3 className="call-overlay__name">{name}</h3>
        <p className="call-overlay__status" aria-live="polite">
          {connected ? (
            <>
              {video ? 'Video' : 'Voice'} call · {formatDuration(elapsed)}
              <span className="call-overlay__note"> — preview: signalling connects both sides in a future release</span>
            </>
          ) : (
            <>
              Calls are not available yet
              <span className="call-overlay__note"> — {video ? 'video' : 'voice'} calling will be enabled once real WebRTC connections are implemented.</span>
            </>
          )}
        </p>
        <div className="call-overlay__actions">
          <button
            type="button"
            className={`call-overlay__btn${micMuted ? ' call-overlay__btn--active' : ''}`}
            onClick={() => setMicMuted((m) => !m)}
            aria-pressed={micMuted}
            aria-label={micMuted ? 'Unmute microphone' : 'Mute microphone'}
          >
            <Icon name={micMuted ? 'micOff' : 'mic'} size={22} />
          </button>
          <button
            type="button"
            className="call-overlay__btn call-overlay__btn--end"
            onClick={onClose}
            aria-label="End call"
          >
            <Icon name="phoneOff" size={22} />
          </button>
          {video && (
            <button
              type="button"
              className="call-overlay__btn"
              onClick={() => setCameraError((e) => e || '')}
              aria-label="Switch camera"
              title="Switch camera"
            >
              <Icon name="switchCamera" size={22} />
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
