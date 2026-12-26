import React, { useState, useEffect, useCallback } from 'react';
import { BrowserRouter, HashRouter, Routes, Route, Navigate } from 'react-router-dom';
import { isNative, API_BASE, refreshSession } from './api.js';
import Login from './views/Login.jsx';
import Dashboard from './views/Dashboard.jsx';
import CinematographerScripts from './views/CinematographerScripts.jsx';
import ClientPortal from './views/ClientPortal.jsx';
import ToastStack from './components/Toast.jsx';
import { rememberCameFrom } from './utils/cameFrom.js';

rememberCameFrom(); // before the router changes the address

// Lazy-load Landing page — never fetched on mobile (saves ~60KB + game canvas)
const Landing = React.lazy(() => import('./views/Landing.jsx'));
const Blog = React.lazy(() => import('./views/Blog.jsx'));
const CaseStudies = React.lazy(() => import('./views/CaseStudies.jsx'));
const Capabilities = React.lazy(() => import('./views/Capabilities.jsx'));
const PrivacyPolicy = React.lazy(() => import('./views/PrivacyPolicy.jsx'));
const Terms = React.lazy(() => import('./views/Terms.jsx'));

// WebViews need HashRouter — no server-side routing fallback for client-side routes
const Router = isNative ? HashRouter : BrowserRouter;

function App() {
  // Read the saved user on the first render, not in an effect: starting at null
  // sent /dashboard?page=… through the /login redirect, which lost the page.
  // verifySession() below still checks it with the server.
  const [auth, setAuth] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('user')) || null;
    } catch {
      return null;
    }
  });
  const [toasts, setToasts] = useState([]);

  // Stable on purpose: panels load inside useCallback([showToast]). A new
  // function per render made every toast refetch them, and a failed fetch's
  // error toast refetched again, forever (09/11/2026: 2000+ requests per 15
  // min from one tab, which rate-limited the Mac connector's workers too).
  // Up to 3 at once, top right; the oldest goes when a fourth arrives.
  const showToast = useCallback((message, type = 'success') => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts(list => [...list, { id, message: String(message ?? ''), type }].slice(-3));
  }, []);
  const dismissToast = useCallback((id) => {
    setToasts(list => list.filter(t => t.id !== id));
  }, []);

  // Verify auth session against backend
  const verifySession = async () => {
    if (!localStorage.getItem('user')) return;
    try {
      let res = await fetch(`${API_BASE}/api/auth/me`, { credentials: 'include' });
      if (res.status === 401) {
        // Shared with authFetch: two renewals at once would sign the person out everywhere.
        if (await refreshSession()) {
          res = await fetch(`${API_BASE}/api/auth/me`, { credentials: 'include' });
        }
      }
      if (res.ok) {
        const userData = await res.json();
        setAuth(userData);
        localStorage.setItem('user', JSON.stringify(userData));
      } else {
        localStorage.removeItem('user');
        setAuth(null);
        showToast('Session expired. Please log in again.', 'error');
      }
    } catch (err) {
      console.warn('Session verification failed:', err);
    }
  };

  // Initialize auth on boot and re-verify whenever user returns to tab
  useEffect(() => {
    const savedUser = localStorage.getItem('user');
    if (savedUser) {
      try {
        setAuth(JSON.parse(savedUser));
        verifySession();
      } catch (err) {
        localStorage.removeItem('user');
      }
    }

    let lastChecked = Date.now();
    const handleFocusOrVisibility = () => {
      if (document.visibilityState === 'visible') {
        const now = Date.now();
        // Check at most once every 10s on tab focus/refocus
        if (now - lastChecked > 10000) {
          lastChecked = now;
          verifySession();
        }
      }
    };

    window.addEventListener('focus', handleFocusOrVisibility);
    document.addEventListener('visibilitychange', handleFocusOrVisibility);

    return () => {
      window.removeEventListener('focus', handleFocusOrVisibility);
      document.removeEventListener('visibilitychange', handleFocusOrVisibility);
    };
  }, []);

  return (
    <Router>
      <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
        <Routes>
          {/* On mobile: skip landing, go straight to login or dashboard */}
          {/* On web: show the public landing page */}
          <Route 
            path="/" 
            element={
              isNative
                ? <Navigate to={auth ? "/dashboard" : "/login"} replace />
                : <React.Suspense fallback={null}><Landing /></React.Suspense>
            } 
          />

          {/* Main Workspace Ops Login */}
          <Route 
            path="/login" 
            element={
              auth ? <Navigate to="/dashboard" replace /> : <Login setAuth={setAuth} showToast={showToast} />
            } 
          />
          
          {/* Main Ops Dashboard */}
          <Route 
            path="/dashboard" 
            element={
              !auth ? <Navigate to="/login" replace />
                : auth.role === 'cinematographer'
                  ? <CinematographerScripts auth={auth} setAuth={setAuth} showToast={showToast} />
                  : <Dashboard auth={auth} setAuth={setAuth} showToast={showToast} />
            } 
          />

          {/* Secure Client Portal */}
          <Route 
            path="/portal/:token" 
            element={<ClientPortal showToast={showToast} />} 
          />

          {/* Public Blog */}
          <Route 
            path="/blog" 
            element={<React.Suspense fallback={null}><Blog /></React.Suspense>}
          />
          <Route
            path="/blog/:slug"
            element={<React.Suspense fallback={null}><Blog /></React.Suspense>}
          />

          {/* Public Case Studies */}
          <Route
            path="/case-studies"
            element={<React.Suspense fallback={null}><CaseStudies /></React.Suspense>}
          />
          <Route
            path="/case-studies/:slug"
            element={<React.Suspense fallback={null}><CaseStudies /></React.Suspense>}
          />

          {/* Public Capabilities / Nine Pillars */}
          <Route
            path="/capabilities"
            element={<React.Suspense fallback={null}><Capabilities /></React.Suspense>}
          />
          <Route
            path="/capabilities/:slug"
            element={<React.Suspense fallback={null}><Capabilities /></React.Suspense>}
          />

          {/* Legal */}
          <Route
            path="/privacy-policy"
            element={<React.Suspense fallback={null}><PrivacyPolicy /></React.Suspense>}
          />
          <Route
            path="/terms"
            element={<React.Suspense fallback={null}><Terms /></React.Suspense>}
          />

          {/* Fallback routes */}
          <Route 
            path="*" 
            element={<Navigate to={auth ? "/dashboard" : (isNative ? "/login" : "/")} replace />} 
          />
        </Routes>

        {/* Global toasts, top right */}
        <ToastStack toasts={toasts} onDismiss={dismissToast} />
      </div>
    </Router>
  );
}

export default App;
