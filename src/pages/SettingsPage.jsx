import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ResponsiveTabs from '../components/ResponsiveTabs';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import Button from '../components/Button';
import { updateProfile } from '../services/userService';
import { createNotification } from '../services/notificationService';
import { NOTIFICATION_TYPES } from '../utils/constants';
import { isEmailVerified, logout } from '../firebase/auth';
import { getLowDataMode, setLowDataMode } from '../utils/media';
import { getFirebaseMessagingToken, requestNotificationPermission } from '../firebase/messaging';
import {
  getDeviceTokensForUser,
  saveDeviceToken,
  deleteDeviceTokensForUser,
} from '../services/deviceTokenService';
import Icon from '../components/Icon';
import { LoadingState, ErrorState } from '../components/PageState';
import PasswordResetSection from '../components/auth/PasswordResetSection';

// Notification categories the user can individually switch off. Everything
// defaults to ON so existing users keep receiving what they receive today.
const NOTIFICATION_PREFS = [
  { id: 'messages', label: 'Messages & group messages' },
  { id: 'orders', label: 'Orders' },
  { id: 'payments', label: 'Payments' },
  { id: 'invoices', label: 'Invoices' },
  { id: 'quotations', label: 'Quotations' },
  { id: 'receipts', label: 'Receipts' },
  { id: 'business', label: 'Seller & business updates' },
  { id: 'security', label: 'Account & security alerts' },
];

const DEFAULT_PREFS = NOTIFICATION_PREFS.reduce(
  (acc, pref) => ({ ...acc, [pref.id]: true }),
  {}
);

const TABS = [
  { id: 'account', label: 'Account' },
  { id: 'profile', label: 'Profile' },
  { id: 'password', label: 'Password' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'privacy', label: 'Privacy' },
  { id: 'sessions', label: 'Sessions' },
];

export default function SettingsPage() {
  const { user, profile, loading, refreshProfile } = useAuth();
  const { showToast } = useToast();
  // The tab is driven by ?tab= so deep links such as
  // /settings?tab=notifications (used by the notification centre) survive a
  // refresh and can be shared.
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const tabParam = searchParams.get('tab');
  const tab = TABS.some((t) => t.id === tabParam) ? tabParam : 'account';
  const setTab = (id) => setSearchParams(id === 'account' ? {} : { tab: id }, { replace: true });
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [bio, setBio] = useState('');
  const [saving, setSaving] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushLoading, setPushLoading] = useState(true);
  // Per-category notification preferences, persisted on the user profile.
  const [prefs, setPrefs] = useState(DEFAULT_PREFS);
  const [lowData, setLowData] = useState(getLowDataMode());
  const [prefsSaving, setPrefsSaving] = useState(false);

  // Mirror the saved preferences from the profile whenever it (re)loads.
  useEffect(() => {
    setPrefs({ ...DEFAULT_PREFS, ...(profile?.notificationPrefs || {}) });
  }, [profile]);

  // Toggling a category saves straight away so the choice survives a refresh.
  const handleTogglePref = async (id) => {
    const next = { ...prefs, [id]: !prefs[id] };
    setPrefs(next);
    if (!user) return;
    setPrefsSaving(true);
    try {
      await updateProfile(user.uid, { notificationPrefs: next });
      if (refreshProfile) await refreshProfile();
    } catch {
      setPrefs(prefs); // roll back so the switch matches what is stored
      showToast('Could not save your notification preferences.', 'error');
    } finally {
      setPrefsSaving(false);
    }
  };

  // Load the current push-notification state so the Setting screen reflects
  // what was previously enabled (stored token + granted browser permission).
  useEffect(() => {
    let active = true;
    if (!user || typeof Notification === 'undefined' || Notification.permission !== 'granted') {
      setPushEnabled(false);
      setPushLoading(false);
      return () => {
        active = false;
      };
    }
    getDeviceTokensForUser(user.uid, 1)
      .then((tokens) => {
        if (active) setPushEnabled((tokens || []).some((token) => token.active !== false));
      })
      .catch(() => {
        if (active) setPushEnabled(false);
      })
      .finally(() => {
        if (active) setPushLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

  // The page used to show a spinner until the profile document arrived, and
  // kept spinning for ever when that document could not be read (a Firestore
  // permission or offline error). It now loads, explains, and offers a retry.
  if (loading) {
    return <div className="container page"><LoadingState label="Loading your settings…" /></div>;
  }
  if (!profile) {
    return (
      <div className="container page">
        <div className="panel">
          <ErrorState
            title="We could not load your settings"
            message="Your account is signed in, but its profile could not be read on this device. Check your connection and try again."
            onRetry={() => (refreshProfile ? refreshProfile().catch(() => {}) : window.location.reload())}
          />
        </div>
      </div>
    );
  }

  const handleSaveProfile = async () => {
    setSaving(true);
    try {
      await updateProfile(profile.uid, { name, phone, location, bio });
      await refreshProfile();
      showToast('Settings saved.', 'success');
    } catch (err) {
      showToast(err.message || 'Could not save.', 'error');
    } finally {
      setSaving(false);
    }
  };

  // The Password tab owns its own request state (sending / sent / failed,
  // with the reason shown in the panel), so the page only records the
  // security event once an email has actually gone out.
  const handlePasswordResetSent = (result) => {
    // Account/security alert in the notification centre (and push pipeline)
    // so the account owner sees the reset request in their activity feed.
    createNotification({
      recipientId: user.uid,
      title: 'Password reset requested',
      message: `A password reset email was sent to ${result?.email || 'your address'}. If this was not you, please secure your account immediately.`,
      type: NOTIFICATION_TYPES.SECURITY,
      related: { route: '/settings?tab=password' },
    }).catch(() => {});
  };

  const handleVerifyEmail = () => {
    // The OTP screen issues the code (with its own cooldown + rate limits),
    // shows masked destination, and validates the entry server-side.
    navigate('/verify-email?autostart=1');
  };

  const handleEnablePush = async () => {
    setPushBusy(true);
    try {
      const perm = await requestNotificationPermission();
      if (!perm.ok) {
        showToast(
          perm.reason === 'unsupported'
            ? 'This browser does not support web push notifications.'
            : 'Push notifications are blocked. Allow notifications from your browser settings.',
          'error'
        );
        return;
      }

      const tokenResult = await getFirebaseMessagingToken();
      if (!tokenResult.ok) {
        if (tokenResult.reason === 'no-vapid-key') {
          showToast(
            'Push notifications need the public FCM VAPID key. Set VITE_FIREBASE_VAPID_PUBLIC_KEY in your environment.',
            'info'
          );
        } else {
          showToast('Push notifications could not be set up in this environment.', 'info');
        }
        return;
      }

      // Guard against writing when push token flow is unavailable; VAPID key may
      // not be set in this environment.
      try {
        await saveDeviceToken(user.uid, tokenResult.token);
        setPushEnabled(true);
        showToast('Push notifications enabled.', 'success');
      } catch (err) {
        showToast('Could not save your notification token.', 'error');
      }
    } finally {
      setPushBusy(false);
    }
  };

  const handleDisablePush = async () => {
    setPushBusy(true);
    try {
      await deleteDeviceTokensForUser(user.uid);
      setPushEnabled(false);
      showToast('Push notifications disabled on this device.', 'success');
    } catch (err) {
      showToast('Could not disable push notifications.', 'error');
    } finally {
      setPushBusy(false);
    }
  };

  const handleLogout = async () => {
    await logout().catch(() => {});
  };

  return (
    <div className="container page">
      <div className="page__header">
        <h1 className="page__title">Settings</h1>
      </div>

      <ResponsiveTabs label="Settings sections" selectedKey={tab}>
        {TABS.map((t) => (
          <button key={t.id} type="button" aria-pressed={tab === t.id} className={`tabs__tab ${tab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </ResponsiveTabs>

      {tab === 'profile' && (
        <div className="panel">
          <h2 className="panel__title">Profile</h2>
          <div className="form">
            <div className="form__group">
              <label className="form__label">Name</label>
              <input className="form__input" defaultValue={profile.name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="form__row">
              <div className="form__group">
                <label className="form__label">Phone</label>
                <input className="form__input" defaultValue={profile.phone} onChange={(e) => setPhone(e.target.value)} placeholder="+256…" />
              </div>
              <div className="form__group">
                <label className="form__label">Location</label>
                <input className="form__input" defaultValue={profile.location} onChange={(e) => setLocation(e.target.value)} placeholder="City, Country" />
              </div>
            </div>
            <div className="form__group">
              <label className="form__label">Bio</label>
              <textarea className="form__textarea" defaultValue={profile.bio} onChange={(e) => setBio(e.target.value)} placeholder="About you" />
            </div>
            <div>
              <Button onClick={handleSaveProfile} loading={saving}>Save Changes</Button>
            </div>
          </div>
        </div>
      )}

      {tab === 'account' && (
        <div className="panel">
          <h2 className="panel__title">Account</h2>
          <dl className="kv">
            <dt>Email</dt><dd>{user.email}</dd>
            <dt>Email status</dt>
            <dd>
              {isEmailVerified() ? 'Verified' : 'Not verified'}
              {!isEmailVerified() && (
                <button type="button" className="btn btn--outline btn--sm" onClick={handleVerifyEmail} style={{ marginLeft: 10 }}>
                  Verify email
                </button>
              )}
            </dd>
            <dt>Role</dt><dd>{profile.role}</dd>
            <dt>Joined</dt><dd>{profile.createdAt ? new Date(profile.createdAt?.toDate ? profile.createdAt.toDate() : profile.createdAt).toLocaleDateString() : '—'}</dd>
          </dl>
        </div>
      )}

      {tab === 'password' && (
        <PasswordResetSection
          user={user}
          email={user?.email || ''}
          onSent={handlePasswordResetSent}
        />
      )}

      {tab === 'notifications' && (
        <div className="panel">
          <h2 className="panel__title">Notifications</h2>
          <p className="text-muted">Enable push notifications to get updates on messages, orders and more.</p>
          <div className="mt-16">
            <Button
              variant="primary"
              loading={pushLoading || pushBusy}
              onClick={pushEnabled ? handleDisablePush : handleEnablePush}
            >
              {pushLoading
                ? 'Checking notification status…'
                : pushEnabled
                  ? 'Disable Push Notifications'
                  : 'Enable Push Notifications'}
            </Button>
          </div>
          {pushEnabled && (
            <p className="form__msg form__msg--success mt-16">
              <Icon name="check" size={15} strokeWidth={2.4} /> Push notifications are enabled for this device.
            </p>
          )}
          {!pushEnabled && !pushLoading && (
            <p className="form__msg form__msg--info mt-16">
              In-app notifications are always on. Push adds alerts when the page is not in focus.
            </p>
          )}

          <h3 className="panel__title mt-24">What you get notified about</h3>
          <p className="text-muted">
            These preferences apply to both in-app and push notifications.
          </p>
          <div className="notif-prefs">
            {NOTIFICATION_PREFS.map((pref) => (
              <label key={pref.id} className="notif-prefs__row">
                <input
                  type="checkbox"
                  checked={prefs[pref.id] !== false}
                  onChange={() => handleTogglePref(pref.id)}
                  disabled={prefsSaving}
                />
                <span>{pref.label}</span>
              </label>
            ))}
          </div>
          <p className="text-muted mt-8">
            Account &amp; security alerts are always delivered in the app for your protection.
          </p>
        </div>
      )}

      {tab === 'privacy' && (
        <div className="panel">
          <h2 className="panel__title">Privacy</h2>
          <p className="text-muted">Your profile, orders and messages are private. You control who sees your content.</p>

          <div className="notif-prefs" style={{ marginTop: 16 }}>
            <label className="notif-prefs__row">
              <span>
                <strong>Low-data mode</strong>
                <small style={{ display: 'block' }}>
                  Serve smaller images and lighter previews — ideal for metered mobile data.
                </small>
              </span>
              <input
                type="checkbox"
                checked={lowData}
                onChange={(e) => {
                  const on = e.target.checked;
                  setLowData(on);
                  setLowDataMode(on);
                }}
              />
            </label>
          </div>
        </div>
      )}

      {tab === 'sessions' && (
        <div className="panel">
          <h2 className="panel__title">Sessions &amp; Devices</h2>
          <p className="text-muted">You are currently signed in on this device.</p>
          <Button variant="danger" onClick={handleLogout}>Log Out</Button>
        </div>
      )}

      {/* Default tab content if not matched above */}
      {!['account', 'profile', 'password', 'notifications', 'privacy', 'sessions'].includes(tab) && (
        <div className="panel">
          <h2 className="panel__title">Settings</h2>
          <p className="text-muted">Select a section above.</p>
        </div>
      )}
    </div>
  );
}
