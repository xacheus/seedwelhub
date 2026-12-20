import { useState } from 'react';
import Spinner from '../../components/Spinner';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import { EmptyState, ErrorState } from '../../components/PageState';
import useAsync from '../../hooks/useAsync';
import { getSecurityEvents, getAuditLogs } from '../../services/adminService';
import { relativeTime, formatDateTime } from '../../utils/format';

// ---------------------------------------------------------------------------
// Security events + the audit trail.
//
// Every privileged action (order/payment/report/channel/user changes) is
// written to `auditLogs`. This panel lets an admin search that trail by action
// keyword and actor — the raw record is the source of truth for investigations
// and lawful escalation; nothing here modifies it.
// ---------------------------------------------------------------------------

function AuditTrail() {
  const [action, setAction] = useState('');
  const [actorId, setActorId] = useState('');
  const [applied, setApplied] = useState({ action: '', actorId: '' });
  const { data, loading, error, retry } = useAsync(
    () => getAuditLogs({ action: applied.action, actorId: applied.actorId, count: 50 }),
    [applied.action, applied.actorId]
  );

  return (
    <div className="panel">
      <h2 className="panel__title">Audit trail</h2>
      <p className="text-muted mb-16">
        Immutable log of privileged actions. Filter by action keyword or actor id.
      </p>
      <form
        className="flex gap-8 flex-wrap mb-16"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied({ action: action.trim(), actorId: actorId.trim() });
        }}
      >
        <input
          className="form__input"
          placeholder="Action contains… (e.g. report.status, order.dispatched)"
          value={action}
          onChange={(e) => setAction(e.target.value)}
          style={{ maxWidth: 320 }}
        />
        <input
          className="form__input"
          placeholder="Actor uid (optional)"
          value={actorId}
          onChange={(e) => setActorId(e.target.value)}
          style={{ maxWidth: 220 }}
        />
        <Button type="submit" variant="outline" size="sm">Apply filters</Button>
      </form>

      {loading && <Spinner size="sm" />}
      {error && <ErrorState message={error} onRetry={retry} />}
      {!loading && !error && (data || []).length === 0 && (
        <EmptyState title="No audit entries match" message="Try a different filter." />
      )}
      {!loading && !error && (data || []).length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>When</th><th>Action</th><th>Actor</th><th>Target</th><th>Details</th></tr>
            </thead>
            <tbody>
              {(data || []).map((log) => (
                <tr key={log.id}>
                  <td title={formatDateTime(log.createdAt)}>{relativeTime(log.createdAt)}</td>
                  <td><code>{log.action}</code></td>
                  <td><code>{log.actorId || 'system'}</code></td>
                  <td><code>{log.target || '—'}</code></td>
                  <td>
                    <details>
                      <summary>details</summary>
                      <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11 }}>
                        {JSON.stringify(log.details || {}, null, 2)}
                      </pre>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function AdminSecurity() {
  const { data, loading, error, retry } = useAsync(() => getSecurityEvents(), []);

  return (
    <div className="stack">
      <div className="panel">
        <h2 className="panel__title">Security Events ({data?.length || 0})</h2>
        {loading && <Spinner size="large" />}
        {error && <ErrorState message={error} onRetry={retry} />}
        {!loading && !error && (
          data?.length === 0 ? (
            <EmptyState title="No security events" message="Suspicious activity will appear here." />
          ) : (
            <ul>
              {data.map((event) => (
                <li key={event.id} className="notif-item">
                  <div className="notif-item__body">
                    <div className="notif-item__title">
                      {event.event} <Badge tone={event.severity === 'critical' ? 'danger' : event.severity === 'warning' ? 'warning' : 'info'}>{event.severity || 'info'}</Badge>
                    </div>
                    <div className="notif-item__msg">{event.details?.reason || event.actorId || ''}</div>
                    <div className="notif-item__time">{relativeTime(event.createdAt)}</div>
                  </div>
                </li>
              ))}
            </ul>
          )
        )}
      </div>

      <AuditTrail />
    </div>
  );
}
