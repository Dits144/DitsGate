const SYNC_URL = 'https://api.ditsgate.prefixxx.web.id/api/v1/shopee-portal/token-sync';
const PORTAL_ORIGIN = 'https://partner.shopee.co.id';
const CHECK_MINUTES = 10;
const REFRESH_GAP_MS = 30 * 60_000;
const RETRY_GAP_MS = 5 * 60_000;

function readToken(details) {
  try {
    const decoder = new TextDecoder();
    const text = (details.requestBody?.raw ?? []).map(part => decoder.decode(part.bytes, { stream: true })).join('');
    const token = JSON.parse(text)?.data?.metadata?.token;
    return typeof token === 'string' && token.length >= 8 && token.length <= 4096 ? token : null;
  } catch {
    return null;
  }
}

async function fingerprint(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function callServer(key, payload) {
  const response = await fetch(SYNC_URL, {
    method: payload ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${key}`, ...(payload ? { 'content-type': 'application/json' } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
    credentials: 'omit',
    signal: AbortSignal.timeout(28_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Server DitsGate menjawab HTTP ${response.status}.`);
  return result.data.status;
}

async function report(status, message = '') {
  await chrome.storage.local.set({ state: { status, message, at: Date.now() } });
  await chrome.action.setBadgeText({ text: status === 'connected' ? '' : '!' });
}

const sending = new Set();
async function sendToken(token) {
  if (sending.has(token)) return;
  sending.add(token);
  try {
    const { key, sent } = await chrome.storage.local.get(['key', 'sent']);
    if (!key) return;
    // Only a fingerprint is stored, never the Shopee token itself.
    const hash = await fingerprint(token);
    if (sent?.hash === hash && (sent.ok || Date.now() - sent.at < RETRY_GAP_MS)) return;
    let ok = false;
    try {
      await report(await callServer(key, { token }));
      ok = true;
    } catch (error) {
      await report('error', error.message);
    }
    await chrome.storage.local.set({ sent: { hash, ok, at: Date.now() } });
  } finally {
    sending.delete(token);
  }
}

// Loading the portal makes it call Shopee, which is where a fresh token shows up.
async function reloadPortal() {
  const { refreshedAt = 0, tabId } = await chrome.storage.session.get(['refreshedAt', 'tabId']);
  if (Date.now() - refreshedAt < REFRESH_GAP_MS) return;
  const own = tabId === undefined ? null : await chrome.tabs.get(tabId).catch(() => null);
  const tab = own ?? (await chrome.tabs.query({ url: `${PORTAL_ORIGIN}/*` }))[0];
  // Never reload a page the user is looking at.
  if (tab?.active && (await chrome.windows.get(tab.windowId)).focused) return;
  await chrome.storage.session.set({ refreshedAt: Date.now() });
  if (!tab) {
    const created = await chrome.tabs.create({ url: `${PORTAL_ORIGIN}/`, active: false });
    await chrome.storage.session.set({ tabId: created.id });
  } else if (own) {
    await chrome.tabs.update(tab.id, { url: `${PORTAL_ORIGIN}/` });
  } else {
    await chrome.tabs.reload(tab.id);
  }
}

async function checkConnection() {
  const { key } = await chrome.storage.local.get('key');
  if (!key) return;
  try {
    const status = await callServer(key);
    await report(status);
    if (status === 'session_broken') await reloadPortal();
  } catch (error) {
    await report('error', error.message);
  }
}

chrome.webRequest.onBeforeRequest.addListener(details => {
  if (details.initiator !== PORTAL_ORIGIN) return;
  const token = readToken(details);
  if (token) void sendToken(token);
}, { urls: ['https://shopeepay.shopee.co.id/merchant/v1/partner-web/*'] }, ['requestBody']);

chrome.alarms.onAlarm.addListener(() => void checkConnection());
void chrome.alarms.get('check').then(alarm => alarm ?? chrome.alarms.create('check', { periodInMinutes: CHECK_MINUTES }));
chrome.runtime.onStartup.addListener(() => void checkConnection());
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.key?.newValue) void checkConnection();
});
