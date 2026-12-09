export const CHANNEL_ADMIN_TOKEN = '31415927';

const CHANNEL_ADMIN_SESSION_KEY = 'streamingargy_channel_admin_token';

let memoryAdminTokenVerified = false;

/**
 * Checks whether the channel admin token is present in the current URL query string
 * or has already been validated and persisted in sessionStorage/localStorage during this session.
 */
export function hasChannelAdminToken(): boolean {
  if (typeof window === 'undefined') return false;

  try {
    const urlToken = new URLSearchParams(window.location.search).get('token');
    if (urlToken === CHANNEL_ADMIN_TOKEN) {
      memoryAdminTokenVerified = true;
      try {
        window.sessionStorage.setItem(CHANNEL_ADMIN_SESSION_KEY, CHANNEL_ADMIN_TOKEN);
      } catch {
        // Ignore storage errors
      }
      try {
        window.localStorage.setItem(CHANNEL_ADMIN_SESSION_KEY, CHANNEL_ADMIN_TOKEN);
      } catch {
        // Ignore storage errors
      }
      return true;
    }
  } catch {
    // Ignore URL parsing errors
  }

  if (memoryAdminTokenVerified) return true;

  try {
    if (window.sessionStorage.getItem(CHANNEL_ADMIN_SESSION_KEY) === CHANNEL_ADMIN_TOKEN) {
      memoryAdminTokenVerified = true;
      return true;
    }
  } catch {
    // Ignore
  }

  try {
    if (window.localStorage.getItem(CHANNEL_ADMIN_SESSION_KEY) === CHANNEL_ADMIN_TOKEN) {
      memoryAdminTokenVerified = true;
      return true;
    }
  } catch {
    // Ignore
  }

  return false;
}
