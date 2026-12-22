import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import StatusBadge from '../components/StatusBadge';
import Button from '../components/Button';
import PaymentInstructions from '../components/payments/PaymentInstructions';
import PaymentProofForm from '../components/payments/PaymentProofForm';
import PaymentProofList from '../components/payments/PaymentProofList';
import DownloadPdfButton from '../components/documents/DownloadPdfButton';
import { NotFoundState, ErrorState, LoadingState } from '../components/PageState';
import useDocument from '../hooks/useDocument';
import useAsync from '../hooks/useAsync';
import {
  getOrder,
  dispatchOrder,
  updateOrderFulfillment,
  confirmDelivery,
  completeOrder,
  reportOrderIssue,
} from '../services/orderService';
import { getBusiness } from '../services/businessService';
import { getReceiptByOrder } from '../services/receiptService';
import { getInvoiceByOrder } from '../services/invoiceService';
import { getProofsByOrder } from '../services/paymentProofService';
import { buildDocument } from '../documents/model';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import {
  DOCUMENT_TYPES,
  ORDER_STATUS,
  ORDER_STATUS_FLOW,
  ORDER_ISSUES,
  PAYMENT_STATUS,
  PROOF_STATUS,
} from '../utils/constants';
import { formatCurrency, formatDate } from '../utils/format';
import OrderHelpPanel from '../components/orders/OrderHelpPanel';
import Icon from '../components/Icon';

export default function OrderDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const { showToast } = useToast();
  const { data: order, loading, error, notFound, retry } = useDocument(getOrder, id, []);
  const [payOpen, setPayOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dispatchForm, setDispatchForm] = useState({ courierName: '', trackingNumber: '', deliveryInstructions: '' });
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueForm, setIssueForm] = useState({ issue: 'not_arrived', note: '' });

  const business = useAsync(
    () => (order?.businessId ? getBusiness(order.businessId) : Promise.resolve(null)),
    [order?.businessId]
  );
  const receipt = useAsync(
    () => (order?.id ? getReceiptByOrder(order.id) : Promise.resolve([])),
    [order?.id]
  );
  const invoices = useAsync(
    () => (order?.id ? getInvoiceByOrder(order.id) : Promise.resolve([])),
    [order?.id]
  );
  const proofs = useAsync(
    () => (order?.id ? getProofsByOrder(order.id) : Promise.resolve([])),
    [order?.id]
  );

  if (loading) return <LoadingState />;
  if (error) return <ErrorState message={error} onRetry={retry} />;
  if (notFound) {
    return (
      <div className="container page">
        <NotFoundState
          title="Order not found"
          message="This order does not exist or you do not have access to it."
        />
      </div>
    );
  }

  const items = order.items || [];
  const isBuyer = user && order.buyerId === user.uid;
  const isSeller =
    user && (order.ownerId === user.uid || business.data?.ownerId === user.uid);
  const paid = order.paymentStatus === PAYMENT_STATUS.CONFIRMED;
  const orderReceipt = receipt.data?.[0] || null;
  const orderInvoice = invoices.data?.[0] || null;
  const proofList = proofs.data || [];
  const pendingProof = proofList.find((proof) =>
    [PROOF_STATUS.SUBMITTED, PROOF_STATUS.UNDER_REVIEW, PROOF_STATUS.MORE_INFO].includes(proof.status)
  );

  const orderDoc = buildDocument(DOCUMENT_TYPES.ORDER_CONFIRMATION, order, {
    business: business.data,
  });

  const currentStepIndex = ORDER_STATUS_FLOW.indexOf(order.status);

  const refreshAll = () => {
    retry();
    receipt.retry();
    proofs.retry();
  };

  return (
    <div className="container page">
      <div className="mt-8 mb-16">
        <Link to="/orders" className="section__link"><Icon name="arrowLeft" size={15} /> Back to Orders</Link>
      </div>

      <div className="page__header">
        <h1 className="page__title">Order {order.orderNumber}</h1>
        <p className="page__subtitle">Placed {formatDate(order.createdAt)}</p>
        <div className="flex gap-8 flex-wrap">
          <StatusBadge status={order.status} />
          <StatusBadge status={order.paymentStatus} label={`Payment: ${order.paymentStatus}`} />
        </div>
      </div>

      {/* Payment confirmed banner with the automatically generated receipt. */}
      {paid && orderReceipt && (
        <div className="paid-banner">
          <div>
            <p className="paid-banner__title"><Icon name="circleCheck" size={19} /> Payment confirmed</p>
            <p className="paid-banner__text">
              Your receipt {orderReceipt.receiptNumber} is ready.
            </p>
          </div>
          <div className="paid-banner__actions">
            <Link to={`/receipt/${orderReceipt.id}`} className="btn btn--outline">
              View Receipt
            </Link>
            <DownloadPdfButton
              document={buildDocument(DOCUMENT_TYPES.RECEIPT, orderReceipt, {
                business: business.data,
                order,
              })}
              label="Download Receipt PDF"
            />
          </div>
        </div>
      )}

      {isBuyer && pendingProof && (
        <div className="panel panel--muted">
          <p>
            <Icon name="hourglass" size={15} /> Your payment proof (reference <strong>{pendingProof.transactionReference}</strong>)
            is awaiting confirmation from the seller.
          </p>
        </div>
      )}

      <div className="detail-layout">
        <div className="detail-main">
          <div className="panel">
            <h2 className="panel__title">Items</h2>
            {items.length === 0 ? (
              <p className="text-muted">No items found for this order.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>Item</th><th>Qty</th><th>Price</th><th>Subtotal</th></tr>
                  </thead>
                  <tbody>
                    {items.map((it, idx) => (
                      <tr key={it.id || idx}>
                        <td>{it.name || `Item ${idx + 1}`}</td>
                        <td>{it.quantity}</td>
                        <td>{formatCurrency(it.price, order.currency)}</td>
                        <td>
                          {formatCurrency(
                            (Number(it.price) || 0) * (Number(it.quantity) || 0),
                            order.currency
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Issue banner — a buyer-reported fulfilment problem. */}
          {order.issue && (
            <div className="panel panel--muted">
              <p>
                <Icon name="alert" size={15} /> <strong>Problem reported:</strong>{' '}
                {(ORDER_ISSUES.find((i) => i.id === order.issue) || {}).label || order.issue}.
                {order.issueNote ? ` ${order.issueNote}` : ''}
              </p>
              <p className="text-muted">
                Use the Buyer help panel below to discuss this with the other party or ask an
                administrator to step in. Reporting a problem never reverses a payment by itself.
              </p>
            </div>
          )}

          {/* Dispatch & delivery information (recorded by the seller). */}
          {(order.trackingNumber || order.courierName || order.deliveryInstructions || order.dispatchedAt) && (
            <div className="panel">
              <h2 className="panel__title">Delivery Information</h2>
              <dl className="kv">
                {order.courierName && (<><dt>Courier</dt><dd>{order.courierName}</dd></>)}
                {order.trackingNumber && (<><dt>Tracking number</dt><dd><code>{order.trackingNumber}</code></dd></>)}
                {order.dispatchedAt && (<><dt>Dispatched</dt><dd>{formatDate(order.dispatchedAt)}</dd></>)}
                {order.deliveryInstructions && (<><dt>Instructions</dt><dd>{order.deliveryInstructions}</dd></>)}
              </dl>
            </div>
          )}

          {/* Seller fulfilment controls */}
          {isSeller && (
            <div className="panel">
              <h2 className="panel__title">Fulfilment</h2>
              <p className="text-muted mb-16">
                Move the order along as you prepare and dispatch it. The buyer is notified at
                every step.
              </p>
              <div className="flex gap-8 flex-wrap mb-16">
                {[ORDER_STATUS.PROCESSING, ORDER_STATUS.READY, ORDER_STATUS.OUT_FOR_DELIVERY].map(
                  (status) => (
                    <Button
                      key={status}
                      variant="outline"
                      size="sm"
                      disabled={busy || order.status === status}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await updateOrderFulfillment(order, status, user.uid);
                          showToast(`Order marked ${status.toLowerCase()}.`, 'success');
                          refreshAll();
                        } catch (err) {
                          showToast(err.message || 'Could not update the order.', 'error');
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Mark {status}
                    </Button>
                  )
                )}
              </div>
              <div className="form">
                <div className="form__group">
                  <label className="form__label" htmlFor="ship-courier">Courier / delivery company</label>
                  <input
                    id="ship-courier"
                    className="form__input"
                    value={dispatchForm.courierName}
                    onChange={(e) => setDispatchForm((f) => ({ ...f, courierName: e.target.value }))}
                    placeholder="e.g. Zanpost, Yango Delivery, own rider"
                  />
                </div>
                <div className="form__group">
                  <label className="form__label" htmlFor="ship-tracking">Tracking number (optional)</label>
                  <input
                    id="ship-tracking"
                    className="form__input"
                    value={dispatchForm.trackingNumber}
                    onChange={(e) => setDispatchForm((f) => ({ ...f, trackingNumber: e.target.value }))}
                    placeholder="Tracking or reference number"
                  />
                </div>
                <div className="form__group">
                  <label className="form__label" htmlFor="ship-notes">Delivery instructions (optional)</label>
                  <textarea
                    id="ship-notes"
                    className="form__input"
                    rows={2}
                    value={dispatchForm.deliveryInstructions}
                    onChange={(e) => setDispatchForm((f) => ({ ...f, deliveryInstructions: e.target.value }))}
                    placeholder="Anything the buyer should know about the delivery"
                  />
                </div>
                <div className="flex gap-8 flex-wrap">
                  <Button
                    variant="primary"
                    loading={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await dispatchOrder(order, dispatchForm, user.uid);
                        showToast('Order marked as dispatched. The buyer has been notified.', 'success');
                        refreshAll();
                      } catch (err) {
                        showToast(err.message || 'Could not dispatch the order.', 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    <Icon name="truck" size={17} /> Mark as dispatched
                  </Button>
                  {order.status === ORDER_STATUS.DELIVERED && (
                    <Button
                      variant="outline"
                      loading={busy}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          await completeOrder(order, user.uid);
                          showToast('Order marked complete.', 'success');
                          refreshAll();
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      Mark complete
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Buyer delivery confirmation & problem reporting */}
          {isBuyer && [ORDER_STATUS.READY, ORDER_STATUS.SHIPPED, ORDER_STATUS.OUT_FOR_DELIVERY].includes(order.status) && (
            <div className="panel">
              <h2 className="panel__title">Did you receive your order?</h2>
              <p className="text-muted mb-16">
                Confirming delivery tells the seller everything arrived. If something is wrong,
                report a problem instead — you can still confirm later.
              </p>
              <div className="flex gap-8 flex-wrap">
                <Button
                  variant="primary"
                  loading={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await confirmDelivery(order, user.uid);
                      showToast('Delivery confirmed. Thank you!', 'success');
                      refreshAll();
                    } catch (err) {
                      showToast(err.message || 'Could not confirm delivery.', 'error');
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Icon name="circleCheck" size={17} /> Confirm delivery received
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setIssueOpen((open) => !open)}
                >
                  Report a problem
                </Button>
              </div>
              {issueOpen && (
                <div className="form mt-16">
                  <div className="form__group">
                    <label className="form__label" htmlFor="issue-kind">What went wrong?</label>
                    <select
                      id="issue-kind"
                      className="form__input"
                      value={issueForm.issue}
                      onChange={(e) => setIssueForm((f) => ({ ...f, issue: e.target.value }))}
                    >
                      {ORDER_ISSUES.map((option) => (
                        <option key={option.id} value={option.id}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form__group">
                    <label className="form__label" htmlFor="issue-note">Details (optional)</label>
                    <textarea
                      id="issue-note"
                      className="form__input"
                      rows={3}
                      value={issueForm.note}
                      onChange={(e) => setIssueForm((f) => ({ ...f, note: e.target.value }))}
                      placeholder="Describe what happened so the seller can respond"
                    />
                  </div>
                  <Button
                    variant="primary"
                    loading={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await reportOrderIssue(order, issueForm, user.uid);
                        showToast('Problem reported. The seller has been notified.', 'success');
                        setIssueOpen(false);
                        refreshAll();
                      } catch (err) {
                        showToast(err.message || 'Could not report the problem.', 'error');
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Submit problem report
                  </Button>
                </div>
              )}
            </div>
          )}

          {isBuyer && order.status === ORDER_STATUS.DELIVERED && (
            <div className="panel">
              <h2 className="panel__title">Order delivered <Icon name="party" size={20} /></h2>
              <p className="text-muted mb-16">
                Everything arrived? Close the order so both sides know it is finished.
              </p>
              <Button
                variant="primary"
                loading={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await completeOrder(order, user.uid);
                    showToast('Order marked complete.', 'success');
                    refreshAll();
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Mark order complete
              </Button>
            </div>
          )}

          {/* Buyer payment flow */}
          {isBuyer && !paid && (
            <div className="panel">
              <h2 className="panel__title">Pay for this order</h2>
              <p className="text-muted mb-16">
                Amount due: <strong>{formatCurrency(order.total, order.currency)}</strong>
              </p>
              <Button variant="primary" onClick={() => setPayOpen((open) => !open)}>
                {payOpen ? 'Close' : 'View payment details & submit proof'}
              </Button>
            </div>
          )}

          {isBuyer && !paid && payOpen && (
            <>
              <PaymentInstructions
                businessId={order.businessId}
                buyerId={user.uid}
                order={order}
                amount={order.total}
                currency={order.currency}
              />
              <PaymentProofForm
                order={order}
                defaultAmount={order.total}
                onSubmitted={() => {
                  setPayOpen(false);
                  refreshAll();
                }}
              />
            </>
          )}

          {/* Seller review of submitted proofs */}
          {isSeller && proofList.length > 0 && (
            <PaymentProofList
              proofs={proofList}
              order={order}
              business={business.data}
              onReviewed={refreshAll}
            />
          )}

          <div className="panel">
            <h2 className="panel__title">Order Timeline</h2>
            <div className="timeline">
              {ORDER_STATUS_FLOW.map((step, index) => {
                const done = currentStepIndex >= 0 && index <= currentStepIndex;
                const current = order.status === step;
                return (
                  <div
                    key={step}
                    className={`timeline__item ${done ? 'done' : ''} ${current ? 'current' : ''}`}
                  >
                    <span className="timeline__dot" />
                    <div className="timeline__label">{step}</div>
                  </div>
                );
              })}
            </div>
          </div>

          <OrderHelpPanel order={order} isBuyer={isBuyer} isSeller={isSeller} />
        </div>

        <aside className="detail-aside">
          <div className="panel">
            <h3 className="panel__title">Summary</h3>
            <dl className="kv">
              <dt>Subtotal</dt><dd>{formatCurrency(order.subtotal, order.currency)}</dd>
              <dt>Fulfillment</dt><dd>{order.fulfillmentMethod === 'delivery' ? 'Delivery' : order.fulfillmentMethod === 'pickup' ? 'Pickup' : 'To be arranged'}</dd>
              <dt>Delivery fee</dt><dd>{formatCurrency(order.deliveryFee, order.currency)}</dd>
              <dt>Total</dt><dd>{formatCurrency(order.total, order.currency)}</dd>
              <dt>Payment</dt><dd><StatusBadge status={order.paymentStatus} /></dd>
            </dl>
            <div className="stack mt-16">
              <Link to={`/order/${order.id}/tracking`} className="btn btn--primary btn--block">
                Track Order
              </Link>
              <DownloadPdfButton
                document={orderDoc}
                label="Order Confirmation PDF"
                variant="outline"
                block
              />
            </div>
          </div>

          <div className="panel">
            <h3 className="panel__title">Documents</h3>
            <div className="stack">
              {orderInvoice ? (
                <Link to={`/invoice/${orderInvoice.id}`} className="btn btn--secondary btn--block">
                  Invoice {orderInvoice.invoiceNumber}
                </Link>
              ) : (
                <p className="text-muted">No invoice raised for this order.</p>
              )}
              {orderReceipt && (
                <Link to={`/receipt/${orderReceipt.id}`} className="btn btn--secondary btn--block">
                  Receipt {orderReceipt.receiptNumber}
                </Link>
              )}
            </div>
          </div>

          <div className="panel">
            <h3 className="panel__title">Details</h3>
            <dl className="kv">
              {order.businessName && (<><dt>Business</dt><dd>{order.businessName}</dd></>)}
              {order.buyerName && (<><dt>Buyer</dt><dd>{order.buyerName}</dd></>)}
              {order.buyerPhone && (<><dt>Buyer phone</dt><dd>{order.buyerPhone}</dd></>)}
              {order.address && (<><dt>{order.fulfillmentMethod === 'pickup' ? 'Pickup area' : 'Delivery address'}</dt><dd>{order.address}</dd></>)}
              {order.fulfillmentInstructions && (<><dt>Fulfillment notes</dt><dd>{order.fulfillmentInstructions}</dd></>)}
            </dl>
          </div>
        </aside>
      </div>
    </div>
  );
}
