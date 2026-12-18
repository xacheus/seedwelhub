import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getQuotation } from '../../services/quotationService';
import { getOrder } from '../../services/orderService';
import { REFERENCE_KINDS, referenceSummary } from '../../utils/references';

// A quotation or order shared inside a chat.
//
// Reads the document live: if the viewer is not allowed to see it, Firestore
// returns nothing and the card degrades to "not available to you" instead of
// leaking a snapshot.
export default function ReferenceCard({ reference, own }) {
  const kind = reference?.kind === REFERENCE_KINDS.ORDER ? REFERENCE_KINDS.ORDER : REFERENCE_KINDS.QUOTATION;
  const id = reference?.id;
  const [state, setState] = useState({ loading: true, doc: null });

  useEffect(() => {
    let alive = true;
    if (!id) {
      setState({ loading: false, doc: null });
      return () => {
        alive = false;
      };
    }
    setState({ loading: true, doc: null });
    const loader = kind === REFERENCE_KINDS.ORDER ? getOrder : getQuotation;
    loader(id)
      .then((doc) => {
        if (alive) setState({ loading: false, doc: doc || null });
      })
      .catch(() => {
        if (alive) setState({ loading: false, doc: null });
      });
    return () => {
      alive = false;
    };
  }, [kind, id]);

  const summary = referenceSummary(kind, state.doc);
  const icon = kind === REFERENCE_KINDS.ORDER ? '📦' : '🧾';

  if (state.loading) {
    return (
      <div className={`chat-reference${own ? ' chat-reference--own' : ''}`} aria-busy="true">
        <span className="chat-reference__icon" aria-hidden="true">{icon}</span>
        <div className="chat-reference__body">
          <strong>Loading {kind}…</strong>
        </div>
      </div>
    );
  }

  if (!summary) {
    return (
      <div className={`chat-reference chat-reference--unavailable${own ? ' chat-reference--own' : ''}`}>
        <span className="chat-reference__icon" aria-hidden="true">{icon}</span>
        <div className="chat-reference__body">
          <strong>Shared {kind} unavailable</strong>
          <small>This {kind} is not available to your account.</small>
        </div>
      </div>
    );
  }

  return (
    <div className={`chat-reference${own ? ' chat-reference--own' : ''}`}>
      <span className="chat-reference__icon" aria-hidden="true">{icon}</span>
      <div className="chat-reference__body">
        <strong>{summary.title}</strong>
        <small>
          {[summary.status, summary.payment, summary.total].filter(Boolean).join(' · ')}
        </small>
        {summary.meta && <small className="chat-reference__meta">{summary.meta}</small>}
      </div>
      {summary.href && (
        <Link className="chat-reference__open" to={summary.href}>
          Open
        </Link>
      )}
    </div>
  );
}
