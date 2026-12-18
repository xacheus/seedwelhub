import PaymentProofList from '../../components/payments/PaymentProofList';
import Spinner from '../../components/Spinner';
import { EmptyState, ErrorState } from '../../components/PageState';
import useAsync from '../../hooks/useAsync';
import { getAllPendingProofs } from '../../services/paymentProofService';

export default function AdminPayments() {
  const { data, loading, error, retry } = useAsync(() => getAllPendingProofs(), []);

  if (loading) return <Spinner size="large" />;
  if (error) return <ErrorState message={error} onRetry={retry} />;

  return (
    <div className="panel">
      <h2 className="panel__title">Payment proof review ({data?.length || 0})</h2>
      <p className="text-muted mb-16">
        Review submitted evidence before confirming or rejecting a payment. Uploaded proof is a
        claim, not confirmation; only verified payments should be approved.
      </p>
      {data?.length ? (
        <PaymentProofList proofs={data} onReviewed={retry} />
      ) : (
        <EmptyState title="No payment proofs awaiting review" />
      )}
    </div>
  );
}
