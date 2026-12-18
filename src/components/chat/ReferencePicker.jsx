import { useEffect, useState } from 'react';
import Spinner from '../Spinner';
import { getQuotationsByCustomer, getQuotationsByOwner } from '../../services/quotationService';
import { getOrdersByBuyer, getOrdersByOwner } from '../../services/orderService';
import { REFERENCE_KINDS, referenceSummary } from '../../utils/references';
import { formatDate } from '../../utils/format';

// Lists the quotations or orders the signed-in user takes part in, so one can
// be attached to the conversation. Only documents the user can already read are
// offered; the card in the thread re-checks permission for the other side.
export default function ReferencePicker({ kind, viewerId, onClose, onPick }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const [a, b] =
          kind === REFERENCE_KINDS.ORDER
            ? await Promise.all([getOrdersByBuyer(viewerId), getOrdersByOwner(viewerId)])
            : await Promise.all([getQuotationsByCustomer(viewerId), getQuotationsByOwner(viewerId)]);
        const byId = new Map();
        [...(a || []), ...(b || [])].forEach((doc) => {
          if (doc && doc.id) byId.set(doc.id, doc);
        });
        if (alive) setItems([...byId.values()].slice(0, 25));
      } catch (err) {
        if (alive) setError('Could not load your documents. Please try again.');
      } finally {
        if (alive) setLoading(false);
      }
    };
    if (viewerId) load();
    else setLoading(false);
    return () => {
      alive = false;
    };
  }, [kind, viewerId]);

  const label = kind === REFERENCE_KINDS.ORDER ? 'order' : 'quotation';

  return (
    <div className="ref-picker" role="dialog" aria-modal="true" aria-label={`Share a ${label}`}>
      <div className="ref-picker__card">
        <header className="ref-picker__head">
          <h3>Share a {label}</h3>
          <button type="button" onClick={onClose} aria-label="Close">✕</button>
        </header>
        <p className="ref-picker__hint">
          The other person sees a live card — number, status and total — and can only open it if they are allowed to.
        </p>
        {loading && (
          <div className="ref-picker__state"><Spinner size="sm" /> Loading your {label}s…</div>
        )}
        {!loading && error && <div className="ref-picker__state">{error}</div>}
        {!loading && !error && items.length === 0 && (
          <div className="ref-picker__state">You have no {label}s to share yet.</div>
        )}
        {!loading && !error && items.length > 0 && (
          <ul className="ref-picker__list">
            {items.map((doc) => {
              const summary = referenceSummary(kind, doc);
              return (
                <li key={doc.id}>
                  <button type="button" onClick={() => onPick({ kind, id: doc.id })}>
                    <span className="ref-picker__title">{summary?.title}</span>
                    <span className="ref-picker__meta">
                      {[summary?.status, summary?.total, formatDate(doc.createdAt)].filter(Boolean).join(' · ')}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <footer className="ref-picker__foot">
          <button type="button" className="btn btn--secondary" onClick={onClose}>Cancel</button>
        </footer>
      </div>
    </div>
  );
}
