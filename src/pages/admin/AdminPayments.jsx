import { useState } from 'react';
import PaymentProofList from '../../components/payments/PaymentProofList';
import Spinner from '../../components/Spinner';
import Button from '../../components/Button';
import { EmptyState, ErrorState } from '../../components/PageState';
import useAsync from '../../hooks/useAsync';
import { getAllPendingProofs } from '../../services/paymentProofService';
import {
  listPaymentChannels,
  upsertPaymentChannel,
  setPaymentChannelAccount,
} from '../../services/adminService';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';

// ---------------------------------------------------------------------------
// Platform payment channel management.
//
// Admins decide which payment channels the platform offers (mobile money,
// bank transfer, …) and maintain the collection accounts behind them. Account
// details are stored privately and displayed ONLY masked (last 4 digits) —
// full details reach buyers solely through the trusted disclosure endpoint
// after an order exists. Every change is audit-logged by the service.
// ---------------------------------------------------------------------------

function ChannelManager() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const { data, loading, error, retry } = useAsync(() => listPaymentChannels(), []);
  const [form, setForm] = useState({ type: 'mobile_money', label: '', instructions: '' });
  const [account, setAccount] = useState({ channelId: '', accountName: '', accountNumber: '', bankName: '', mobileNumber: '' });
  const [busy, setBusy] = useState(false);

  if (loading) return <Spinner size="sm" />;
  if (error) return <p className="text-muted">Could not load payment channels: {error}</p>;

  const submitChannel = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await upsertPaymentChannel(form, { actorId: user?.uid });
      showToast('Payment channel saved.', 'success');
      setForm({ type: 'mobile_money', label: '', instructions: '' });
      retry();
    } catch (err) {
      showToast(err.message || 'Could not save the channel.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const submitAccount = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await setPaymentChannelAccount(account, { actorId: user?.uid });
      showToast('Collection account saved (stored privately).', 'success');
      setAccount({ channelId: '', accountName: '', accountNumber: '', bankName: '', mobileNumber: '' });
      retry();
    } catch (err) {
      showToast(err.message || 'Could not save the account.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel">
      <h2 className="panel__title">Payment channel management</h2>
      <p className="text-muted mb-16">
        Control which manual payment channels buyers may choose and the collection accounts
        behind them. Account numbers are never shown in full here — only the masked form.
      </p>

      {(data || []).length === 0 ? (
        <EmptyState title="No payment channels yet" message="Add the first channel below." />
      ) : (
        <div className="table-wrap mb-16">
          <table className="table">
            <thead>
              <tr><th>Channel</th><th>Type</th><th>Enabled</th><th>Collection accounts</th></tr>
            </thead>
            <tbody>
              {(data || []).map((channel) => (
                <tr key={channel.id}>
                  <td>{channel.label}</td>
                  <td>{channel.type}</td>
                  <td>{channel.enabled === false ? 'No' : 'Yes'}</td>
                  <td>
                    {(channel.accounts || []).length === 0 ? (
                      '—'
                    ) : (
                      <ul>
                        {channel.accounts.map((acc) => (
                          <li key={acc.id}>
                            {acc.accountName || 'Account'} · <code>{acc.accountNumberMasked || acc.mobileNumberMasked}</code>
                            {acc.bankName ? ` · ${acc.bankName}` : ''}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <form className="form mb-24" onSubmit={submitChannel}>
        <h3 className="panel__subtitle">Add / update a channel</h3>
        <div className="form__row">
          <div className="form__group">
            <label className="form__label" htmlFor="ch-type">Type</label>
            <select
              id="ch-type"
              className="form__select"
              value={form.type}
              onChange={(e) => setForm((f) => ({ ...f, type: e.target.value }))}
            >
              <option value="mobile_money">Mobile money</option>
              <option value="bank_transfer">Bank transfer</option>
              <option value="cash">Cash</option>
              <option value="card">Card</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div className="form__group">
            <label className="form__label" htmlFor="ch-label">Label</label>
            <input
              id="ch-label"
              className="form__input"
              value={form.label}
              onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
              placeholder="e.g. Airtel Money"
              required
            />
          </div>
        </div>
        <div className="form__group">
          <label className="form__label" htmlFor="ch-instructions">Buyer instructions (optional)</label>
          <input
            id="ch-instructions"
            className="form__input"
            value={form.instructions}
            onChange={(e) => setForm((f) => ({ ...f, instructions: e.target.value }))}
            placeholder="e.g. Dial *778# and choose Merchant Pay"
          />
        </div>
        <Button type="submit" variant="primary" loading={busy}>Save channel</Button>
      </form>

      <form className="form" onSubmit={submitAccount}>
        <h3 className="panel__subtitle">Add a collection account (stored privately)</h3>
        <div className="form__group">
          <label className="form__label" htmlFor="acc-channel">Channel</label>
          <select
            id="acc-channel"
            className="form__select"
            value={account.channelId}
            onChange={(e) => setAccount((a) => ({ ...a, channelId: e.target.value }))}
            required
          >
            <option value="">Select channel…</option>
            {(data || []).map((channel) => (
              <option key={channel.id} value={channel.id}>{channel.label}</option>
            ))}
          </select>
        </div>
        <div className="form__row">
          <div className="form__group">
            <label className="form__label" htmlFor="acc-name">Account name</label>
            <input
              id="acc-name"
              className="form__input"
              value={account.accountName}
              onChange={(e) => setAccount((a) => ({ ...a, accountName: e.target.value }))}
              required
            />
          </div>
          <div className="form__group">
            <label className="form__label" htmlFor="acc-number">Account number / mobile number</label>
            <input
              id="acc-number"
              className="form__input"
              value={account.accountNumber}
              onChange={(e) => setAccount((a) => ({ ...a, accountNumber: e.target.value, mobileNumber: e.target.value }))}
              required
            />
          </div>
          <div className="form__group">
            <label className="form__label" htmlFor="acc-bank">Bank / provider (optional)</label>
            <input
              id="acc-bank"
              className="form__input"
              value={account.bankName}
              onChange={(e) => setAccount((a) => ({ ...a, bankName: e.target.value }))}
            />
          </div>
        </div>
        <Button type="submit" variant="primary" loading={busy}>Save account</Button>
      </form>
    </div>
  );
}

export default function AdminPayments() {
  const { data, loading, error, retry } = useAsync(() => getAllPendingProofs(), []);

  return (
    <div className="stack">
      <div className="panel">
        <h2 className="panel__title">Payment proof review ({data?.length || 0})</h2>
        <p className="text-muted mb-16">
          Review submitted evidence before confirming or rejecting a payment. Uploaded proof is a
          claim, not confirmation; only verified payments should be approved.
        </p>
        {loading && <Spinner size="large" />}
        {error && <ErrorState message={error} onRetry={retry} />}
        {!loading && !error && (data?.length ? (
          <PaymentProofList proofs={data} onReviewed={retry} />
        ) : (
          <EmptyState title="No payment proofs awaiting review" />
        ))}
      </div>

      <ChannelManager />
    </div>
  );
}
