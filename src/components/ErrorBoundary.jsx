import { Component } from 'react';
import { WATERMARK_LOGO } from '../assets';
import Icon from './Icon';

// Global React Error Boundary. Catches unexpected crashes so users never see a
// blank screen or an internal stack trace.
//
// Chunk-load failures get their own treatment: they happen when a deployment
// replaced the hashed JS chunks while the user still holds the previous
// index.html (stale tab / cached SPA route). "Try again" cannot fix that —
// the missing chunk URL is gone for good — so the primary action becomes a
// full reload, which re-fetches the no-cache HTML and the current chunk URLs.
export function isChunkLoadError(error) {
  const message = String(error?.message || error || '');
  return (
    error?.name === 'ChunkLoadError' ||
    /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk [\w-]+ failed|Loading CSS chunk [\w-]+ failed/i.test(message)
  );
}

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    // Log internally for debugging only — never displayed to users.
    console.error('[SeedwelHub] Uncaught error:', error, errorInfo);
    // Stale-deployment recovery: if the failing chunk is old, the first
    // reload after a new deployment already fetches fresh assets. A single
    // automatic reload is safe and resolves the white screen without
    // trapping the user in a loop (guarded by a session flag).
    if (isChunkLoadError(error) && typeof window !== 'undefined') {
      // Storage can be disabled (private browsing, embedded webviews, quota or
      // security policy). Never let recovery logic throw while React is already
      // handling a render error, or the boundary itself can disappear.
      let alreadyReloaded = false;
      try {
        alreadyReloaded = window.sessionStorage.getItem('seedwel.chunkReloaded') === '1';
        if (!alreadyReloaded) window.sessionStorage.setItem('seedwel.chunkReloaded', '1');
      } catch {
        // Fall through to the visible reload action when storage is unavailable.
      }
      if (!alreadyReloaded) window.location.reload();
    }
  }

  handleTryAgain = () => {
    if (isChunkLoadError(this.state.error) && typeof window !== 'undefined') {
      window.location.reload();
      return;
    }
    this.setState({ hasError: false, error: null });
  };

  handleGoHome = () => {
    this.setState({ hasError: false, error: null });
    if (typeof window !== 'undefined') {
      window.location.href = '/';
    }
  };

  render() {
    if (this.state.hasError) {
      const stale = isChunkLoadError(this.state.error);
      return (
        <div className="error-boundary">
          <img loading="lazy" decoding="async" src={WATERMARK_LOGO} alt="Seedwel Hub" style={{ height: 56, marginBottom: 16 }} />
          <div className="error-boundary__icon" aria-hidden="true"><Icon name="alert" size={56} strokeWidth={1.6} /></div>
          <h1 className="error-boundary__title">{stale ? 'This page needs a refresh' : 'Something went wrong'}</h1>
          <p className="error-boundary__msg">
            {stale
              ? 'The app was updated while this tab was open. Reload to get the latest version — your data is safe.'
              : "We couldn't load this page. Please try again."}
          </p>
          <div className="error-boundary__actions">
            <button type="button" className="btn btn--primary" onClick={this.handleTryAgain}>
              {stale ? 'Reload page' : 'Try Again'}
            </button>
            <button type="button" className="btn btn--secondary" onClick={this.handleGoHome}>
              Go Home
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
