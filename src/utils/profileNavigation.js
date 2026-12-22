const MARKETPLACE_TABS = [
  { id: 'overview', label: 'Overview', icon: 'home' },
  { id: 'products', label: 'My Products', icon: 'shoppingBag', seller: true },
  { id: 'services', label: 'My Services', icon: 'toolbox', seller: true },
  { id: 'orders', label: 'My Orders', icon: 'package' },
  { id: 'reviews', label: 'My Reviews', icon: 'star' },
  { id: 'business', label: 'Business Information', icon: 'building', seller: true },
  { id: 'settings', label: 'Account Settings', icon: 'settings' },
];

/** Capability-based profile navigation. Admin is a route to the existing
 * dashboard rather than another profile section or duplicate dashboard. */
export function profileTabsFor({ isSeller = false, isAdmin = false } = {}) {
  const tabs = MARKETPLACE_TABS.filter((tab) => !tab.seller || isSeller);
  if (isAdmin) tabs.push({ id: 'admin', label: 'Admin', icon: 'shield', to: '/admin', admin: true });
  return tabs;
}
