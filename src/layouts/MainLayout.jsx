import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useEffect } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import Header from './Header';
import Footer from './Footer';
import { routeFromAppUrl } from '../utils/deepLinks';

export default function MainLayout() {
  const location = useLocation();
  const navigate = useNavigate();

  // Scroll to top on navigation. Keep native chat's fixed workspace untouched.
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [location.pathname]);

  // The Android system back button should navigate inside the SPA first rather
  // than closing the WebView. At the app root the normal Android behaviour is
  // retained. This listener is intentionally native-only.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return undefined;
    let active = true;
    let backListener;
    CapacitorApp.addListener('backButton', () => {
      if (!active) return;
      if (location.pathname !== '/') {
        if (window.history.length > 1) navigate(-1);
        else navigate('/', { replace: true });
      } else {
        CapacitorApp.exitApp().catch(() => {});
      }
    }).then((listener) => {
      backListener = listener;
      if (!active) listener.remove();
    }).catch(() => {});

    return () => {
      active = false;
      backListener?.remove();
    };
  }, [location.pathname, navigate]);

  // Handle custom links and HTTPS app links without accepting external URLs.
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return undefined;
    let active = true;
    let urlListener;
    CapacitorApp.addListener('appUrlOpen', ({ url }) => {
      if (!active || typeof url !== 'string') return;
      const route = routeFromAppUrl(url);
      if (route) navigate(route);
    }).then((listener) => {
      urlListener = listener;
      if (!active) listener.remove();
    }).catch(() => {});
    return () => {
      active = false;
      urlListener?.remove();
    };
  }, [navigate]);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">Skip to content</a>
      <Header />
      <main id="main-content" className="app-main" tabIndex="-1">
        <Outlet />
      </main>
      <Footer />
    </div>
  );
}
