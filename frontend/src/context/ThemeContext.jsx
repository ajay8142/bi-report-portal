import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ThemeProvider as MuiThemeProvider, createTheme } from '@mui/material/styles';

// Light / dark appearance. The choice is a device-level preference stored under
// localStorage "theme" (kept across logout — see utils/session.js) and applied
// as `data-theme` on <html>; theme.css turns that into the colour variables.
// index.html applies the same attribute before first paint so a reload in dark
// mode doesn't flash light.
const THEME_STORAGE_KEY = 'theme';
const THEMES = ['light', 'dark'];

function readStoredTheme() {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return THEMES.includes(stored) ? stored : 'light';
  } catch {
    return 'light';
  }
}

// GenerateReport's parameter form is built with MUI, which brings its own
// palette. Both modes use the same brand blue as theme.css (--brand / --link), and
// dark is tied to the same surface colours so those fields and their popups match
// the page.
const muiThemes = {
  light: createTheme({ palette: { mode: 'light', primary: { main: '#0070B8' } } }),
  dark: createTheme({
    palette: {
      mode: 'dark',
      primary: { main: '#5BB4EE' },
      background: { default: '#0B1623', paper: '#13263B' },
      text: { primary: '#E2E8F0', secondary: '#A0AEC0' },
      divider: '#2D4560',
    },
  }),
};

const ThemeContext = createContext(null);

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(readStoredTheme);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Another tab changed it — follow along.
  useEffect(() => {
    const onStorage = (e) => {
      if (e.key === THEME_STORAGE_KEY || e.key === null) setThemeState(readStoredTheme());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setTheme = useCallback((next) => {
    if (!THEMES.includes(next)) return;
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* private mode: still applies for this session */ }
    setThemeState(next);
  }, []);

  const value = useMemo(() => ({ theme, setTheme }), [theme, setTheme]);

  return (
    <ThemeContext.Provider value={value}>
      <MuiThemeProvider theme={muiThemes[theme]}>{children}</MuiThemeProvider>
    </ThemeContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components -- hook belongs with its context/provider
export const useTheme = () => useContext(ThemeContext);
