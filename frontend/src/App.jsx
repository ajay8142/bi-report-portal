import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { AuthProvider } from './context/AuthContext';
import { LanguageProvider } from './context/LanguageContext';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import ProtectedRoute from './routes/ProtectedRoute';
import Login from './pages/auth/Login';
import Dashboard from './pages/admin/Dashboard';
import ViewReports from './pages/admin/ViewReports';
import Clients from './pages/admin/Clients';
import AssignReports from './pages/admin/AssignReports';
import MaskingRules from './pages/admin/MaskingRules';
import UserRoleManagement from './pages/admin/UserRoleManagement';
import ReportLogs from './pages/admin/ReportLogs';
import Profile from './pages/shared/Profile';
import Settings from './pages/shared/Settings';
import Help from './pages/shared/Help';
import Home from './pages/client/Home';
import GenerateReport from './pages/client/GenerateReport';
import ReportHistory from './pages/client/ReportHistory';
import TraceViewer from './pages/admin/TraceViewer';
import AdminLayout from './components/AdminLayout';
import ClientLayout from './components/ClientLayout';

// react-hot-toast draws its own white toasts; in dark mode they follow the theme.
function ThemedToaster() {
  const { theme } = useTheme();
  // Compact toasts, centred at the top of the page.
  const compact = { fontSize: '13px', lineHeight: 1.35, padding: '6px 12px', maxWidth: '380px', minWidth: 0 };
  const style = theme === 'dark'
    ? { ...compact, background: 'var(--surface)', color: 'var(--text-body)', border: '1px solid var(--border)' }
    : compact;
  return (
    <Toaster
      position="top-center"
      containerStyle={{ top: 12 }}
      toastOptions={{ duration: 3000, style }}
    />
  );;
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <LanguageProvider>
          <ThemedToaster />
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<Login />} />

              {/* Admin Routes */}
              <Route path="/admin" element={<ProtectedRoute role="ADMIN"><AdminLayout /></ProtectedRoute>}>
                <Route index element={<Navigate to="dashboard" replace />} />
                <Route path="dashboard"    element={<Dashboard />} />
                <Route path="view-reports" element={<ViewReports />} />
                <Route path="clients"      element={<Clients />} />
                <Route path="assign"       element={<AssignReports />} />
                <Route path="masking"      element={<MaskingRules />} />
                <Route path="user-role-management" element={<UserRoleManagement />} />
                <Route path="logs"         element={<ReportLogs />} />
                <Route path="trace/:logId" element={<TraceViewer />} />
                <Route path="profile"      element={<Profile />} />
                <Route path="settings"     element={<Settings />} />
                <Route path="help"         element={<Help />} />
              </Route>

              {/* Client Routes */}
              <Route path="/client" element={<ProtectedRoute role="CLIENT"><ClientLayout /></ProtectedRoute>}>
                <Route index element={<Navigate to="home" replace />} />
                <Route path="home"     element={<Home />} />
                <Route path="profile"  element={<Profile />} />
                <Route path="generate" element={<GenerateReport />} />
                <Route path="history"  element={<ReportHistory />} />
                <Route path="settings" element={<Settings />} />
                <Route path="help"     element={<Help />} />
              </Route>

              <Route path="*" element={<Navigate to="/login" replace />} />
            </Routes>
          </BrowserRouter>
        </LanguageProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}
