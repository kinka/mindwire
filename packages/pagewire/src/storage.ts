/** sessionStorage helpers for private pageToken persistence. */

export function defaultPageTokenStorageKey(serverUrl: string): string {
  return `pagewire_page_token:${serverUrl}`;
}

export function loadPageToken(storageKey: string): string | null {
  try {
    const value = sessionStorage.getItem(storageKey);
    return typeof value === "string" && value.length >= 32 ? value : null;
  } catch {
    return null;
  }
}

export function savePageToken(storageKey: string, pageToken: string): void {
  try {
    sessionStorage.setItem(storageKey, pageToken);
  } catch {
    // Non-browser / storage-disabled environments: keep in-memory only.
  }
}

export function clearPageToken(storageKey: string): void {
  try {
    sessionStorage.removeItem(storageKey);
  } catch {
    // ignore
  }
}
