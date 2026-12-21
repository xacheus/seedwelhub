const MARKETPLACE_TABS = [
  { id: 'overview', label: 'Overview', icon: '⌂' },
  { id: 'products', label: 'My Products', icon: '▦', seller: true },
  { id: 'services', label: 'My Services', icon: '◇', seller: true },
  { id: 'orders', label: 'My Orders', icon: '▤' },
  { id: 'reviews', label: 'My Reviews', icon: '☆' },
  { id: 'business', label: 'Business Information', icon: '⌂', seller: true },
  { id: 'settings', label: 'Account Settings', icon: '⚙' },
];

/** Capability-based profile navigation. Admin is a route to the existing
 * dashboard rather than another profile section or duplicate dashboard. */
export function profileTabsFor({ isSeller = false, isAdmin = false } = {}) {
  const tabs = MARKETPLACE_TABS.filter((tab) => !tab.seller || isSeller);
  if (isAdmin) tabs.push({ id: 'admin', label: 'Admin', icon: '▣', to: '/admin', admin: true });
  return tabs;
}
