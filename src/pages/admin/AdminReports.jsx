import { Fragment, useState } from 'react';
import Spinner from '../../components/Spinner';
import Button from '../../components/Button';
import StatusBadge from '../../components/StatusBadge';
import { EmptyState, ErrorState } from '../../components/PageState';
import useAsync from '../../hooks/useAsync';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import { getReports, updateReportStatus } from '../../services/adminService';
import { REPORT_STATUSES, REPORT_STATUS_LABELS } from '../../utils/constants';
import { relativeTime, formatDateTime } from '../../utils/format';

// ---------------------------------------------------------------------------
// Reports & investigations control centre.
//
// Every report is worked through the investigation lifecycle
// (Submitted → Under Review → Awaiting Evidence → Action Taken / Escalated →
// Closed). Transitions are audit-logged and the reporter is notified. Evidence
// submitted with the report is displayed read-only and is never edited or
// removed here — it is preserved intact for lawful escalation.
// ---------------------------------------------------------------------------

const STATUS_FILTERS = ['All', ...REPORT_STATUSES];

export default function AdminReports() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const { data, loading, error, retry } = useAsync(() => getReports(100), []);
  const [filter, setFilter] = useState('All');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState(null);
  const [busyId, setBusyId] = useState('');
  const [notes, setNotes] = useState({});

  if (loading) return <Spinner size="large" />;
  if (error) return <ErrorState message={error} onRetry={retry} />;

  const rows = (data || []).filter((r) => {
    if (filter !== 'All' && (r.status || 'Submitted') !== filter) return false;
    if (search) {
      const haystack = `${r.title || ''} ${r.description || ''} ${r.type || ''} ${r.reporterName || ''}`.toLowerCase();
      if (!haystack.includes(search.toLowerCase())) return false;
    }
    return true;
  });

  const moveStatus = async (report, status) => {
    setBusyId(report.id);
    try {
      await updateReportStatus(report, status, {
        actorId: user?.uid,
        note: notes[report.id] || '',
      });
      showToast(`Report moved to “${REPORT_STATUS_LABELS[status]}”.`, 'success');
      setNotes((prev) => ({ ...prev, [report.id]: '' }));
      retry();
    } catch (err) {
      showToast(err.message || 'Could not update the report.', 'error');
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="panel">
      <h2 className="panel__title">Reports &amp; Investigations ({rows.length})</h2>
      <p className="text-muted mb-16">
        Work each report through its investigation status. Evidence is preserved exactly as
        submitted — status and review notes are the only things that change.
      </p>

      <div className="stack mb-16">
        <div className="chip-row">
          {STATUS_FILTERS.map((s) => (
            <button
              key={s}
              type="button"
              className={`chip ${filter === s ? 'active' : ''}`}
              onClick={() => setFilter(s)}
            >
              {s === 'All' ? 'All' : REPORT_STATUS_LABELS[s]}
            </button>
          ))}
        </div>
        <input
          className="form__input"
          placeholder="Search reports (title, description, type, reporter)…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {rows.length === 0 ? (
        <EmptyState title="No reports match" message="Try another status or search term." />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Report</th>
                <th>Type</th>
                <th>Status</th>
                <th>Date</th>
                <th aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Fragment key={r.id}>
                  <tr>
                    <td>{r.title || r.description || '—'}</td>
                    <td>{r.type || '—'}</td>
                    <td><StatusBadge status={r.status || 'Submitted'} /></td>
                    <td>{relativeTime(r.createdAt)}</td>
                    <td>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setOpenId(openId === r.id ? null : r.id)}
                      >
                        {openId === r.id ? 'Close' : 'Work'}
                      </Button>
                    </td>
                  </tr>
                  {openId === r.id && (
                    <tr>
                      <td colSpan={5}>
                        <div className="stack">
                          <dl className="kv">
                            <dt>Submitted</dt><dd>{formatDateTime(r.createdAt)}</dd>
                            <dt>Reporter</dt><dd>{r.reporterName || r.reporterId || '—'}</dd>
                            <dt>Target</dt><dd><code>{r.targetId || r.target || '—'}</code></dd>
                            <dt>Description</dt><dd>{r.description || '—'}</dd>
                            {r.evidenceNote && (<><dt>Evidence note</dt><dd>{r.evidenceNote}</dd></>)}
                          </dl>

                          {(r.evidence || []).length > 0 && (
                            <div>
                              <strong>Preserved evidence ({r.evidence.length})</strong>
                              <ul>
                                {r.evidence.map((e, i) => (
                                  <li key={`${r.id}-ev-${i}`}>
                                    {e.url ? (
                                      <a href={e.url} target="_blank" rel="noreferrer">{e.name || `Evidence ${i + 1}`}</a>
                                    ) : (
                                      <code>{typeof e === 'string' ? e : JSON.stringify(e)}</code>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          {(r.statusHistory || []).length > 0 && (
                            <div>
                              <strong>Status history</strong>
                              <ul>
                                {r.statusHistory.map((h, i) => (
                                  <li key={`${r.id}-h-${i}`}>
                                    <code>{h.status}</code> — {h.note || 'no note'} ({h.at ? String(h.at).slice(0, 10) : ''})
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}

                          <div className="form">
                            <div className="form__group">
                              <label className="form__label" htmlFor={`note-${r.id}`}>Review note (optional)</label>
                              <input
                                id={`note-${r.id}`}
                                className="form__input"
                                value={notes[r.id] || ''}
                                onChange={(e) => setNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                                placeholder="What did you verify or decide?"
                              />
                            </div>
                            <div className="flex gap-8 flex-wrap">
                              {REPORT_STATUSES
                                .filter((s) => s !== (r.status || 'Submitted'))
                                .map((s) => (
                                  <Button
                                    key={s}
                                    variant={s === 'Closed' || s === 'Action Taken' ? 'primary' : 'outline'}
                                    size="sm"
                                    loading={busyId === r.id}
                                    onClick={() => moveStatus(r, s)}
                                  >
                                    Move to {REPORT_STATUS_LABELS[s]}
                                  </Button>
                                ))}
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
