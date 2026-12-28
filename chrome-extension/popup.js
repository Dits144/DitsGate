const statusText = document.getElementById('status');
const input = document.getElementById('key');

const LABELS = {
  connected: 'Terhubung. Token diperbarui otomatis.',
  session_broken: 'Terputus. Buka portal Shopee dan pastikan Anda sudah login.',
  unconfigured: 'Hubungkan toko sekali di halaman Shopee Partner DitsGate.',
};

async function render() {
  const { key, state } = await chrome.storage.local.get(['key', 'state']);
  if (!key) statusText.textContent = 'Tempel kunci dari halaman Shopee Partner DitsGate.';
  else if (!state) statusText.textContent = 'Memeriksa koneksi…';
  else statusText.textContent = `${LABELS[state.status] ?? state.message} (${new Date(state.at).toLocaleString('id-ID')})`;
}

document.getElementById('form').addEventListener('submit', async event => {
  event.preventDefault();
  const key = input.value.trim();
  if (!/^ps_[A-Za-z0-9_-]{43}$/.test(key)) {
    statusText.textContent = 'Format kunci salah. Salin ulang dari DitsGate.';
    return;
  }
  // Remove the old key first so saving the same key again still triggers a check.
  await chrome.storage.local.remove(['key', 'sent', 'state']);
  await chrome.storage.local.set({ key });
  input.value = '';
});
document.getElementById('open').addEventListener('click', () => chrome.tabs.create({ url: 'https://partner.shopee.co.id/' }));
chrome.storage.onChanged.addListener(() => void render());
void render();
