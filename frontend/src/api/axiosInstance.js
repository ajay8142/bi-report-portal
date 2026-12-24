import axios from 'axios';
import { clearSession } from '../utils/session';

const api = axios.create({ baseURL: import.meta.env.VITE_API_BASE_URL });

api.interceptors.request.use((config) => {
  // A caller that already set its own Authorization header (the MFA screens,
  // which hold their short-lived mfa_pending/mfa_setup token in memory only,
  // never in localStorage) wins over the stored session token.
  if (!config.headers?.Authorization) {
    const token = localStorage.getItem('token');
    if (token) config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// /mfa/* calls manage their own tokens (the short-lived mfa_pending/mfa_setup
// tokens are kept in memory only, never in localStorage) and surface their
// own error codes (INVALID_CODE, MFA_LOCKED, ...) — they must never trigger
// this instance's silent-refresh-or-logout handling. /auth/login and
// /auth/refresh are excluded too, so a failed login or a failed refresh
// doesn't try to refresh/logout through itself.
const isExcludedFromAuthHandling = (url = '') =>
  url.includes('/auth/login') || url.includes('/auth/refresh') || url.includes('/mfa/');

// Concurrent 401s while a refresh is already in flight all await the same
// promise instead of each firing their own /auth/refresh call.
let refreshPromise = null;

async function refreshAccessToken() {
  const refreshToken = localStorage.getItem('refreshToken');
  if (!refreshToken) throw new Error('No refresh token stored');
  const res = await axios.post(`${import.meta.env.VITE_API_BASE_URL}/auth/refresh`, { refreshToken });
  localStorage.setItem('token', res.data.token);
  localStorage.setItem('refreshToken', res.data.refreshToken);
  if (res.data.user) localStorage.setItem('user', JSON.stringify(res.data.user));
  return res.data.token;
}

api.interceptors.response.use(
  (res) => res,
  async (err) => {
    const config = err.config || {};
    if (err.response?.status === 401 && !isExcludedFromAuthHandling(config.url) && !config._retriedAfterRefresh) {
      config._retriedAfterRefresh = true;
      try {
        if (!refreshPromise) refreshPromise = refreshAccessToken();
        const token = await refreshPromise;
        refreshPromise = null;
        config.headers = config.headers || {};
        config.headers.Authorization = `Bearer ${token}`;
        return api(config);
      } catch {
        refreshPromise = null;
        clearSession();   // keeps device-level preferences (theme)
        window.location.href = '/login';
        return Promise.reject(err);
      }
    }
    return Promise.reject(err);
  }
);

export default api;
