import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import Avatar from '../components/Avatar';
import Badge from '../components/Badge';
import Button from '../components/Button';
import Spinner from '../components/Spinner';
import useAsync from '../hooks/useAsync';
import { updateProfile } from '../services/userService';
import { getOrdersByBuyer } from '../services/orderService';
import { getProductsByOwner } from '../services/productService';
import { getServicesByOwner } from '../services/serviceService';
import { queryOnce } from '../services/_base';
import { where } from '../firebase/firestore';
import { uploadImageToCloudinary } from '../cloudinary/upload';
import { logout } from '../firebase/auth';
import { formatDate, relativeTime } from '../utils/format';
import { profileTabsFor } from '../utils/profileNavigation';
import Icon from '../components/Icon';
import StarRating from '../components/StarRating';

function DataState({ state, empty, children }) {
  if (state.loading) return <div className="profile-data-state"><Spinner size="sm" /><span>Loading…</span></div>;
  if (state.error) return <p className="text-muted">We couldn't load this information. Please try again later.</p>;
  if (!state.data?.length) return <p className="text-muted">{empty}</p>;
  return children(state.data);
}

function ListingGrid({ items, kind }) {
  if (!items.length) return null;
  return (
    <div className="profile-listing-grid">
      {items.map((item) => (
        <Link key={item.id} className="profile-listing-card" to={kind === 'product' ? `/product/${item.id}` : `/service/${item.id}`}>
          <div className="profile-listing-card__image">
            {item.imageURL || item.imageUrl || item.photoURL
              ? <img src={item.imageURL || item.imageUrl || item.photoURL} alt="" loading="lazy" />
              : <span aria-hidden="true"><Icon name={kind === 'product' ? 'package' : 'toolbox'} size={34} strokeWidth={1.5} /></span>}
          </div>
          <div className="profile-listing-card__body">
            <strong>{item.name || item.title || (kind === 'product' ? 'Product listing' : 'Service listing')}</strong>
            <span>{item.status || 'Active'}{item.price != null ? ` · ${item.currency || 'ZMW'} ${item.price}` : ''}</span>
          </div>
        </Link>
      ))}
    </div>
  );
}

export default function ProfilePage() {
  const { user, profile, isAdmin, isSeller, isVerifiedSeller, primaryBusiness, loading, refreshProfile } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('overview');
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState('');
  const [name, setName] = useState('');
  const [bio, setBio] = useState('');
  const [location, setLocation] = useState('');

  const orders = useAsync(
    () => user && ['overview', 'orders'].includes(activeTab) ? getOrdersByBuyer(user.uid) : Promise.resolve([]),
    [user, activeTab]
  );
  const products = useAsync(
    () => user && isSeller && ['overview', 'products'].includes(activeTab) ? getProductsByOwner(user.uid, 60) : Promise.resolve([]),
    [user, isSeller, activeTab]
  );
  const services = useAsync(
    () => user && isSeller && activeTab === 'services' ? getServicesByOwner(user.uid, 60) : Promise.resolve([]),
    [user, isSeller, activeTab]
  );
  const reviews = useAsync(
    () => user && activeTab === 'reviews' ? queryOnce('reviews', [where('authorId', '==', user.uid)], { orderBy: ['createdAt', 'desc'], limit: 40 }) : Promise.resolve([]),
    [user, activeTab]
  );

  if (loading || !profile) return <div className="container page"><Spinner size="large" /></div>;

  const startEdit = () => {
    setEditing(true);
    setName(profile.name || '');
    setBio(profile.bio || '');
    setLocation(profile.location || '');
  };

  const handleImageChange = async (event, field) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/^image\//.test(file.type)) return showToast('Please choose an image file.', 'error');
    setUploading(field);
    try {
      const result = await uploadImageToCloudinary(file);
      await updateProfile(profile.uid || user.uid, { [field]: result.secureUrl });
      await refreshProfile();
      showToast(field === 'coverURL' ? 'Cover image updated.' : 'Profile photo updated.', 'success');
    } catch (err) {
      showToast(err.message || 'Image upload failed.', 'error');
    } finally {
      setUploading('');
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateProfile(profile.uid || user.uid, { name, bio, location });
      await refreshProfile();
      setEditing(false);
      showToast('Profile updated.', 'success');
    } catch (err) {
      showToast(err.message || 'Could not save changes.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleLogout = async () => {
    await logout().catch(() => {});
    navigate('/');
  };

  const visibleTabs = profileTabsFor({ isSeller, isAdmin });
  const accountType = isSeller ? 'Buyer & Seller' : 'Buyer';
  const businessName = primaryBusiness?.name || profile.businessName || '';
  const memberDate = formatDate(profile.createdAt);
  const showSection = (id) => activeTab === id;

  return (
    <div className="container page marketplace-profile">
      <div className="page__header marketplace-profile__heading">
        <div><p className="eyebrow">YOUR SEEDWEL ACCOUNT</p><h1 className="page__title">My Profile</h1></div>
        <Link to="/account" className="btn btn--outline">Account hub</Link>
      </div>

      <section className="market-profile-hero" aria-label="Marketplace profile">
        <div className="market-profile-cover" style={profile.coverURL ? { backgroundImage: `linear-gradient(90deg,rgba(13,39,48,.55),rgba(13,39,48,.04)),url("${profile.coverURL}")` } : undefined}>
          <div className="market-profile-cover__actions">
            <label className="btn btn--sm btn--light">{uploading === 'coverURL' ? 'Uploading…' : <><Icon name="plus" size={14} /> Cover image</>}<input type="file" accept="image/*" hidden onChange={(event) => handleImageChange(event, 'coverURL')} disabled={Boolean(uploading)} /></label>
          </div>
        </div>
        <div className="market-profile-identity">
          <div className="market-profile-avatar-wrap">
            <Avatar src={profile.photoURL} name={profile.name || user.email} size="xl" />
            <label className="market-profile-avatar-edit" title="Change profile picture" aria-label="Change profile picture"><Icon name="camera" size={16} /><input type="file" accept="image/*" hidden onChange={(event) => handleImageChange(event, 'photoURL')} disabled={Boolean(uploading)} /></label>
          </div>
          <div className="market-profile-identity__info">
            <div className="market-profile-name-row"><h2>{profile.name || 'Your name'}</h2>{isVerifiedSeller && <Badge tone="success"><Icon name="check" size={12} strokeWidth={2.6} /> Verified seller</Badge>}</div>
            <p className="market-profile-handle">@{profile.username || (user.email || 'member').split('@')[0]}</p>
            {businessName && <p className="market-profile-business">{businessName}</p>}
            <div className="market-profile-badges"><Badge tone="info">{accountType}</Badge>{isAdmin && <Badge tone="navy">Administrator</Badge>}</div>
          </div>
          <div className="market-profile-actions">
            <Button variant="outline" onClick={startEdit}>Edit profile</Button>
            <Link to="/settings" className="btn btn--secondary">Settings</Link>
          </div>
        </div>
        <div className="market-profile-summary">
          <span><b><Icon name="location" size={16} /></b> {profile.location || primaryBusiness?.address || 'Location not set'}</span>
          <span><b><Icon name="calendar" size={16} /></b> Member since {memberDate || '—'}</span>
          {isSeller && <span><b><Icon name="package" size={16} /></b> {products.data?.length ?? '—'} listings</span>}
          {isAdmin && <span className="market-profile-summary__admin">Administrator access enabled</span>}
        </div>
      </section>

      {editing && <section className="panel profile-edit-panel">
        <div className="profile-panel-heading"><div><h2 className="panel__title">Edit your profile</h2><p className="text-muted">Keep your marketplace identity clear and up to date.</p></div><button className="icon-btn" type="button" aria-label="Close edit form" onClick={() => setEditing(false)}><Icon name="close" size={16} /></button></div>
        <div className="form profile-edit-grid">
          <div className="form__group"><label className="form__label" htmlFor="profile-name">Full name</label><input id="profile-name" className="form__input" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="form__group"><label className="form__label" htmlFor="profile-location">Location</label><input id="profile-location" className="form__input" value={location} onChange={(e) => setLocation(e.target.value)} placeholder="City, Country" /></div>
          <div className="form__group profile-edit-grid__wide"><label className="form__label" htmlFor="profile-bio">About</label><textarea id="profile-bio" className="form__textarea" value={bio} onChange={(e) => setBio(e.target.value)} placeholder="Tell buyers and sellers a little about yourself" /></div>
          <div className="profile-edit-grid__wide flex gap-16"><Button variant="primary" onClick={handleSave} loading={saving}>Save changes</Button><Button variant="secondary" onClick={() => setEditing(false)}>Cancel</Button></div>
        </div>
      </section>}

      <nav className="market-profile-tabs" aria-label="Profile sections">
        {visibleTabs.map((tab) => <button type="button" key={tab.id} aria-current={!tab.admin && showSection(tab.id) ? 'page' : undefined} className={`market-profile-tab ${!tab.admin && showSection(tab.id) ? 'active' : ''} ${tab.admin ? 'market-profile-tab--admin' : ''}`} onClick={() => tab.admin ? navigate(tab.to) : setActiveTab(tab.id)}><span aria-hidden="true"><Icon name={tab.icon} size={17} /></span>{tab.label}</button>)}
      </nav>

      {showSection('overview') && <div className="market-profile-content">
        <section className="panel profile-about"><div className="profile-panel-heading"><div><p className="eyebrow">PROFILE</p><h2 className="panel__title">About</h2></div><button type="button" className="text-button" onClick={startEdit}>Edit</button></div><p>{profile.bio || 'Add a short introduction so the Seedwel community knows who they are buying from.'}</p></section>
        <div className="market-profile-overview-grid">
          <section className="panel"><div className="profile-panel-heading"><h2 className="panel__title">Recent orders</h2><button type="button" className="text-button" onClick={() => setActiveTab('orders')}>View all</button></div><DataState state={orders} empty="Your shopping orders will appear here.">{(list) => list.slice(0, 4).map((order) => <div className="profile-order-row" key={order.id}><span className="profile-order-icon" aria-hidden="true"><Icon name="package" size={20} /></span><div><Link to={`/order/${order.id}`}>{order.orderNumber || `Order ${order.id.slice(0, 7)}`}</Link><small>{order.status || 'Processing'} · {relativeTime(order.createdAt)}</small></div><span className="profile-order-total">{order.currency || 'ZMW'} {Number(order.total || 0).toLocaleString()}</span></div>)}</DataState></section>
          <section className="panel"><div className="profile-panel-heading"><h2 className="panel__title">Marketplace details</h2></div><dl className="market-profile-facts"><dt>Account type</dt><dd>{accountType}</dd><dt>Location</dt><dd>{profile.location || 'Not added'}</dd><dt>Member since</dt><dd>{memberDate || '—'}</dd>{isSeller && <><dt>Business</dt><dd>{businessName || 'Complete your business profile'}</dd><dt>Verification</dt><dd>{isVerifiedSeller ? 'Verified seller' : 'Verification pending'}</dd></>}</dl></section>
        </div>
        {isSeller && <section className="panel"><div className="profile-panel-heading"><h2 className="panel__title">Your listings</h2><button type="button" className="text-button" onClick={() => setActiveTab('products')}>All products</button></div><DataState state={products} empty="No products listed yet.">{(list) => <ListingGrid items={list.slice(0, 4)} kind="product" />}</DataState></section>}
      </div>}

      {showSection('products') && isSeller && <section className="panel market-profile-content"><div className="profile-panel-heading"><div><p className="eyebrow">SELLER ACTIVITY</p><h2 className="panel__title">My Products</h2></div><Link to="/seller" className="btn btn--primary btn--sm">Manage listings</Link></div><DataState state={products} empty="You haven't listed any products yet.">{(list) => <ListingGrid items={list} kind="product" />}</DataState></section>}
      {showSection('services') && isSeller && <section className="panel market-profile-content"><div className="profile-panel-heading"><div><p className="eyebrow">SELLER ACTIVITY</p><h2 className="panel__title">My Services</h2></div><Link to="/seller" className="btn btn--primary btn--sm">Manage services</Link></div><DataState state={services} empty="You haven't listed any services yet.">{(list) => <ListingGrid items={list} kind="service" />}</DataState></section>}
      {showSection('orders') && <section className="panel market-profile-content"><div className="profile-panel-heading"><div><p className="eyebrow">SHOPPING</p><h2 className="panel__title">My Orders</h2></div><Link to="/orders" className="btn btn--outline btn--sm">Order history</Link></div><DataState state={orders} empty="You haven't placed any orders yet. Browse the marketplace to find something you love.">{(list) => list.map((order) => <div className="profile-order-row" key={order.id}><span className="profile-order-icon" aria-hidden="true"><Icon name="package" size={20} /></span><div><Link to={`/order/${order.id}`}>{order.orderNumber || `Order ${order.id.slice(0, 7)}`}</Link><small>{order.status || 'Processing'} · {relativeTime(order.createdAt)}</small></div><span className="profile-order-total">{order.currency || 'ZMW'} {Number(order.total || 0).toLocaleString()}</span></div>)}</DataState></section>}
      {showSection('reviews') && <section className="panel market-profile-content"><div className="profile-panel-heading"><div><p className="eyebrow">YOUR FEEDBACK</p><h2 className="panel__title">My Reviews</h2></div></div><DataState state={reviews} empty="Reviews you've written about products and businesses will appear here.">{(list) => list.map((review) => <article className="profile-review-row" key={review.id}><StarRating rating={Math.max(0, Math.min(5, Number(review.rating) || 0))} /><p>{review.comment || 'No written comment.'}</p><small>{relativeTime(review.createdAt)}{review.verifiedPurchase ? ' · Verified purchase' : ''}</small></article>)}</DataState></section>}
      {showSection('business') && isSeller && <section className="panel market-profile-content"><div className="profile-panel-heading"><div><p className="eyebrow">SELLER IDENTITY</p><h2 className="panel__title">Business Information</h2></div><Link to="/seller" className="btn btn--outline btn--sm">Manage business</Link></div>{primaryBusiness ? <dl className="market-profile-facts market-profile-facts--business"><dt>Business name</dt><dd>{primaryBusiness.name || '—'}{primaryBusiness.isVerified && <Badge tone="success">Verified</Badge>}</dd><dt>Business type</dt><dd>{primaryBusiness.category || primaryBusiness.type || 'Marketplace seller'}</dd><dt>Location</dt><dd>{primaryBusiness.address || primaryBusiness.location || profile.location || '—'}</dd><dt>Contact</dt><dd>{primaryBusiness.phone || primaryBusiness.email || 'Update through your seller dashboard'}</dd><dt>About the business</dt><dd>{primaryBusiness.description || 'Add your business description from the seller dashboard.'}</dd><dt>Seller status</dt><dd>{primaryBusiness.isVerified ? 'Verified' : 'Verification in progress'}</dd></dl> : <div className="profile-empty-business"><p>Set up a business to start selling products and services on Seedwel.</p><Link to="/sell" className="btn btn--primary">Set up a business</Link></div>}</section>}
      {showSection('settings') && <section className="panel market-profile-content"><div className="profile-panel-heading"><div><p className="eyebrow">ACCOUNT MANAGEMENT</p><h2 className="panel__title">Account Settings</h2></div><Link to="/settings" className="btn btn--outline btn--sm">All settings</Link></div><div className="profile-settings-list"><Link to="/settings"><span className="profile-setting-icon" aria-hidden="true"><Icon name="settings" size={20} /></span><span><strong>Personal details</strong><small>Update your name, contact information and preferences</small></span><b aria-hidden="true"><Icon name="chevronRight" size={18} /></b></Link><Link to="/settings"><span className="profile-setting-icon" aria-hidden="true"><Icon name="shield" size={20} /></span><span><strong>Security & privacy</strong><small>Manage sign-in, notifications and privacy controls</small></span><b aria-hidden="true"><Icon name="chevronRight" size={18} /></b></Link><Link to="/orders"><span className="profile-setting-icon" aria-hidden="true"><Icon name="receipt" size={20} /></span><span><strong>Transactions</strong><small>Review your orders, payments and receipts</small></span><b aria-hidden="true"><Icon name="chevronRight" size={18} /></b></Link>{isSeller && <Link to="/seller"><span className="profile-setting-icon" aria-hidden="true"><Icon name="store" size={20} /></span><span><strong>Seller settings</strong><small>Manage store details, listings and seller activity</small></span><b aria-hidden="true"><Icon name="chevronRight" size={18} /></b></Link>}</div><button type="button" className="btn btn--ghost profile-logout" onClick={handleLogout}>Log out of Seedwel</button></section>}
    </div>
  );
}
