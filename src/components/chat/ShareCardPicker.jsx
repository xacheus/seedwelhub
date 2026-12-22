import { useEffect, useState } from 'react';
import Spinner from '../Spinner';
import { getOrdersByBuyer, getOrdersByOwner } from '../../services/orderService';
import {
  getQuotationsByCustomer,
  getQuotationsByOwner,
} from '../../services/quotationService';
import { formatCurrency } from '../../utils/format';
import Icon from '../Icon';

// ---------------------------------------------------------------------------
// Marketplace context picker for chat: share a product, an order, or a
// quotation between the two participants as an in-thread card. Everything is
// real data — no placeholder cards. Results are filtered to the actual
// counterpart of this conversation so nobody can share another party's
// documents.
// ---------------------------------------------------------------------------

export default function ShareCardPicker({ open, onClose, viewerId, otherId, threadContext = null, onPick }) {
  const [loading, setLoading] = useState(false);
  const [orders, setOrders] = useState([]);
  const [quotations, setQuotations] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !viewerId || !otherId) return undefined;
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const [bought, sold, requested, issued] = await Promise.all([
          getOrdersByBuyer(viewerId, 25),
          getOrdersByOwner(viewerId, 25),
          getQuotationsByCustomer(viewerId),
          getQuotationsByOwner(viewerId),
        ]);
        if (cancelled) return;
        const orderRows = [...bought, ...sold]
          .filter((o) => (o.buyerId === otherId && o.ownerId === viewerId) || (o.buyerId === viewerId && o.ownerId === otherId))
          .filter((o, index, all) => all.findIndex((x) => x.id === o.id) === index)
          .slice(0, 8);
        const quoteRows = [...requested, ...issued]
          .filter((q) => (q.customerId === otherId && q.ownerId === viewerId) || (q.customerId === viewerId && q.ownerId === otherId))
          .filter((q, index, all) => all.findIndex((x) => x.id === q.id) === index)
          .slice(0, 8);
        setOrders(orderRows);
        setQuotations(quoteRows);
      } catch (err) {
        if (!cancelled) setError(err.message || 'Could not load your documents.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, viewerId, otherId]);

  if (!open) return null;

  const product = threadContext && threadContext.type === 'product' ? threadContext : null;

  const pick = (context) => {
    onPick?.(context);
    onClose?.();
  };

  return (
    <div className="chat-share-picker" role="dialog" aria-label="Share a marketplace card">
      <div className="chat-share-picker__head">
        <strong>Share a card</strong>
        <button type="button" className="chat-share-picker__close" onClick={onClose} aria-label="Close">
          <Icon name="close" size={16} />
        </button>
      </div>

      {loading && (
        <div className="chat-share-picker__empty"><Spinner size="sm" /> Loading…</div>
      )}
      {error && <div className="chat-share-picker__empty">{error}</div>}

      {product && (
        <section>
          <h4 className="chat-share-picker__title">This conversation's product</h4>
          <button
            type="button"
            className="chat-share-picker__row"
            onClick={() => pick({
              kind: 'product',
              id: product.id,
              name: product.name,
              price: product.price,
              currency: product.currency,
              image: product.image,
              status: '',
              detail: '',
            })}
          >
            <span className="chat-share-picker__name">{product.name}</span>
            {Number(product.price) > 0 && (
              <span className="chat-share-picker__meta">{formatCurrency(product.price, product.currency)}</span>
            )}
          </button>
        </section>
      )}

      {orders.length > 0 && (
        <section>
          <h4 className="chat-share-picker__title">Orders with this {otherId ? 'person' : 'user'}</h4>
          {orders.map((order) => (
            <button
              key={order.id}
              type="button"
              className="chat-share-picker__row"
              onClick={() => pick({
                kind: 'order',
                id: order.id,
                name: `Order ${order.orderNumber || order.id}`,
                price: order.total,
                currency: order.currency,
                image: '',
                status: order.status || '',
                detail: `${(order.items || []).length} item(s)`,
              })}
            >
              <span className="chat-share-picker__name">Order {order.orderNumber || order.id}</span>
              <span className="chat-share-picker__meta">
                {formatCurrency(order.total, order.currency)} · {order.status || '—'}
              </span>
            </button>
          ))}
        </section>
      )}

      {quotations.length > 0 && (
        <section>
          <h4 className="chat-share-picker__title">Quotations with this person</h4>
          {quotations.map((quote) => (
            <button
              key={quote.id}
              type="button"
              className="chat-share-picker__row"
              onClick={() => pick({
                kind: 'quotation',
                id: quote.id,
                name: `Quotation ${quote.quotationNumber || quote.id}`,
                price: quote.total,
                currency: quote.currency,
                image: '',
                status: quote.status || '',
                detail: `Valid until ${quote.validUntil ? String(quote.validUntil).slice(0, 10) : '—'}`,
              })}
            >
              <span className="chat-share-picker__name">Quotation {quote.quotationNumber || quote.id}</span>
              <span className="chat-share-picker__meta">
                {formatCurrency(quote.total, quote.currency)} · {quote.status || '—'}
              </span>
            </button>
          ))}
        </section>
      )}

      {!loading && !error && !product && orders.length === 0 && quotations.length === 0 && (
        <div className="chat-share-picker__empty">
          Nothing to share yet — place an order or request a quotation with this person first.
        </div>
      )}
    </div>
  );
}
