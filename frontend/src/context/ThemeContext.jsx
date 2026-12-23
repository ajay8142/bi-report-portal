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

// Reads a colour straight out of theme.css's custom properties, so this file
// never keeps its own copy of a hex that could drift out of sync with it.
function cssVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

// GenerateReport's parameter form is built with MUI, which brings its own
// palette. Reading --brand/--surface/... live from theme.css (instead of a
// second hardcoded copy here) means those fields and their popups always
// match the rest of the page, in both themes — and re-skinning the portal
// for another bank only ever means editing theme.css.
function buildMuiTheme(mode) {
  return createTheme({
    palette: mode === 'dark'
      ? {
          mode,
          primary: { main: cssVar('--brand', '#2563EB') },
          background: { default: cssVar('--page-bg', '#0B1623'), paper: cssVar('--surface', '#13263B') },
          text: { primary: cssVar('--text-body', '#E2E8F0'), secondary: cssVar('--text-3', '#A0AEC0') },
          divider: cssVar('--border', '#2D4560'),
        }
      : { mode, primary: { main: cssVar('--brand', '#1E40AF') } },
  });
}

const ThemeContext = createContext(null);

export function ThemeProvider({ children }) {
  const [theme, setThemeState] = useState(readStoredTheme);
  const [muiTheme, setMuiTheme] = useState(() => buildMuiTheme(readStoredTheme()));

  // Set the attribute first, then build the MUI theme from it in the same
  // effect — so it always reads the variables for the theme it's switching
  // to, never the ones it's switching away from.
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    setMuiTheme(buildMuiTheme(theme));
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
      <MuiThemeProvider theme={muiTheme}>{children}</MuiThemeProvider>
    </ThemeContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components -- hook belongs with its context/provider
export const useTheme = () => useContext(ThemeContext);
