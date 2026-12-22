import { NavLink, Outlet } from 'react-router-dom';
import Icon from '../../components/Icon';

const LINKS = [
  { to: '/admin', label: 'Overview', icon: 'chart', end: true },
  { to: '/admin/users', label: 'Users', icon: 'users' },
  { to: '/admin/businesses', label: 'Businesses', icon: 'building' },
  { to: '/admin/products', label: 'Products', icon: 'package' },
  { to: '/admin/orders', label: 'Orders', icon: 'receipt' },
  { to: '/admin/disputes', label: 'Order help & disputes', icon: 'lifebuoy' },
  { to: '/admin/payments', label: 'Payments', icon: 'creditCard' },
  { to: '/admin/reports', label: 'Reports', icon: 'file' },
  { to: '/admin/verification', label: 'Verification', icon: 'badgeCheck' },
  { to: '/admin/security', label: 'Security', icon: 'lock' },
  { to: '/admin/fraud', label: 'Fraud', icon: 'shield' },
];

export default function AdminLayout() {
  return (
    <div className="container page">
      <div className="page__header">
        <h1 className="page__title">Admin</h1>
        <p className="page__subtitle">Manage the Seedwel Hub platform.</p>
      </div>

      <div className="admin-layout">
        <nav className="admin-nav" aria-label="Administrator sections">
          {LINKS.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={({ isActive }) => `admin-nav__link ${isActive ? 'active' : ''}`}
            >
              <span aria-hidden="true"><Icon name={link.icon} size={18} /></span>
              {link.label}
            </NavLink>
          ))}
        </nav>
        <p className="admin-nav__hint">Scroll or swipe horizontally to see all admin sections.</p>

        <div className="admin-content">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
