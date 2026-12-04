import axios from 'axios';
import { clearSession } from '../utils/session';

const api = axios.create({ baseURL: import.meta.env.VITE_API_BASE_URL });

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (res) => res,
  (err) => {
    const isLoginRequest = err.config?.url?.includes('/auth/login');
    if (err.response?.status === 401 && !isLoginRequest) {
      clearSession();   // keeps device-level preferences (theme)
      window.location.href = '/login';
    }
    return Promise.reject(err);
  }
);

export default api;
