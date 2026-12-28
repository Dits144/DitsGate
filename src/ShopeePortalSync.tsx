import { useEffect, useState } from 'react';
import { API_ORIGIN, sandboxRequest } from './developer-api';

type SyncKey = { active: boolean; createdAt: string | null; lastUsedAt: string | null };
const PATH = '/api/v1/shopee-portal/sync-key';

export function ShopeePortalSync({ token }: { token: string }) {
  const [state, setState] = useState<SyncKey | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Permintaan gagal.'); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    void run(async () => setState((await sandboxRequest<{ data: SyncKey }>(API_ORIGIN, PATH, 'GET', token)).data));
  }, [token]);

  const create = () => {
    if (state?.active && !window.confirm('Buat kunci baru? Ekstensi yang memakai kunci lama akan berhenti bekerja.')) return;
    void run(async () => {
      const result = await sandboxRequest<{ data: SyncKey; key: string }>(API_ORIGIN, PATH, 'POST', token, {});
      setState(result.data);
      setKey(result.key);
    });
  };
  const revoke = () => {
    if (!window.confirm('Cabut kunci ini? Token tidak akan diperbarui otomatis lagi.')) return;
    void run(async () => {
      await sandboxRequest(API_ORIGIN, PATH, 'DELETE', token);
      setState({ active: false, createdAt: null, lastUsedAt: null });
      setKey('');
    });
  };

  return <section className="card" aria-labelledby="shopee-sync-title" data-testid="portal-sync">
    <span className="shopee-kicker">EKSTENSI CHROME</span>
    <h2 id="shopee-sync-title">Perbarui token otomatis</h2>
    <p>Ekstensi mengambil token baru dari portal Shopee di Chrome Anda, jadi tidak perlu menyalinnya lagi. Chrome harus terbuka dan akun Shopee masih login.</p>
    <ol className="shopee-portal-steps">
      <li>Hubungkan toko sekali dengan token di atas.</li>
      <li>Buka <code>chrome://extensions</code>, aktifkan Developer mode, klik Load unpacked, lalu pilih folder <code>chrome-extension</code>.</li>
      <li>Buat kunci di sini, tempel di ekstensi, lalu buka portal Shopee.</li>
    </ol>
    <p role="status">{state === null ? (error ? 'Status kunci tidak terbaca.' : 'Memuat status kunci…') : !state.active ? 'Belum ada kunci.' : state.lastUsedAt ? `Terakhir dipakai ekstensi: ${new Date(state.lastUsedAt).toLocaleString('id-ID')}` : 'Kunci aktif, belum dipakai ekstensi.'}</p>
    {key && <div className="shopee-token-reveal">
      <strong>Salin sekarang. Kunci ini hanya tampil sekali.</strong>
      <code>{key}</code>
      <button className="button secondary" type="button" onClick={() => void run(() => navigator.clipboard.writeText(key))}>Salin kunci</button>
    </div>}
    <div className="shopee-listener-controls">
      <button className="button primary" type="button" disabled={busy || state === null} onClick={create}>{state?.active ? 'Buat kunci baru' : 'Buat kunci'}</button>
      {state?.active && <button className="button secondary" type="button" disabled={busy} onClick={revoke}>Cabut kunci</button>}
    </div>
    {error && <p className="shopee-error" role="alert">{error}</p>}
  </section>;
}
