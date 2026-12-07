// Clears the login session (token + user) without throwing away device-level
// preferences. localStorage.clear() on logout / expired session used to wipe
// everything, which would also reset the light/dark theme the user picked.
const KEEP_KEYS = ['theme'];

export function clearSession() {
  const kept = KEEP_KEYS
    .map((key) => [key, localStorage.getItem(key)])
    .filter(([, value]) => value !== null);
  localStorage.clear();
  kept.forEach(([key, value]) => localStorage.setItem(key, value));
}
