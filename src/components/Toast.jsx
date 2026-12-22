import Icon from './Icon';

const TOAST_ICONS = { success: 'check', error: 'close', warning: 'alert', info: 'info' };

export default function Toast({ toast, onDismiss }) {
  const type = toast.type || 'info';
  return (
    <div className={`toast toast--${type}`} role="alert">
      <span className="toast__icon" aria-hidden="true">
        <Icon name={TOAST_ICONS[type] || 'info'} size={18} strokeWidth={2.4} />
      </span>
      <span className="toast__message">{toast.message}</span>
      {toast.action && <button type="button" className="toast__action" onClick={toast.action.onClick}>{toast.action.label}</button>}
      {onDismiss && (
        <button type="button" className="toast__close" onClick={onDismiss} aria-label="Dismiss">
          <Icon name="close" size={16} strokeWidth={2.2} />
        </button>
      )}
    </div>
  );
}
