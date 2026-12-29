// Starts Chromium and, during an automatic renewal, presses "Masuk" on the Shopee login page.
// Chromium's own password manager fills the form. This script never reads or stores the password.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const LOGIN_URL = process.env.SHOPEE_LOGIN_URL ?? 'https://partner.business.accounts.shopee.co.id/authenticate/login';
const PORTAL_URL = process.env.SHOPEE_PORTAL_URL ?? 'https://partner.shopee.co.id/shopeepay-portal/transactions';
const AUTO_FLAG = process.env.SHOPEE_AUTO_FLAG ?? '/run/ditsgate-shopee-auto';
const FAILURES = `${process.env.HOME}/login-failures`;
// Shopee may lock an account after repeated wrong passwords.
const MAX_FAILURES = 3;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const chromium = spawn('chromium', ['--remote-debugging-pipe', ...process.argv.slice(2)], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => chromium.kill('SIGTERM'));
chromium.on('error', error => { console.error(error.message); process.exit(1); });
chromium.on('exit', () => process.exit(0));

const pending = new Map();
let nextId = 0, buffer = '';
chromium.stdio[3].on('error', () => {});
chromium.stdio[4].setEncoding('utf8').on('data', chunk => {
  const messages = (buffer + chunk).split('\0');
  buffer = messages.pop();
  for (const message of messages) {
    const { id, result, error } = JSON.parse(message);
    const request = pending.get(id);
    if (!request) continue;
    pending.delete(id);
    if (error) request.reject(new Error(error.message));
    else request.resolve(result);
  }
});
function call(method, params = {}, sessionId = undefined) {
  return new Promise((resolve, reject) => {
    pending.set(++nextId, { resolve, reject });
    chromium.stdio[3].write(`${JSON.stringify({ id: nextId, method, params, sessionId })}\0`);
  });
}

async function findPage(matches) {
  const { targetInfos } = await call('Target.getTargets');
  return targetInfos.find(target => target.type === 'page' && matches(target.url));
}

async function signIn(targetId) {
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true }, sessionId)).result.value;
  const click = async (x, y) => {
    for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, sessionId);
  };
  await call('Page.bringToFront', {}, sessionId);
  let filled = false;
  for (let i = 0; i < 20 && !filled; i++) {
    await sleep(1000);
    filled = await evaluate(`Boolean(document.querySelector('input[type=password]')?.matches(':autofill'))`);
  }
  if (!filled) return 'password belum tersimpan di Chromium VPS';
  // Chromium hands the filled values to the page only after a click somewhere on it.
  await click(5, 5);
  let button = null;
  for (let i = 0; i < 10 && !button; i++) {
    await sleep(500);
    button = await evaluate(`(() => {
      const element = document.querySelector('input[type=password]')?.form?.querySelector('button[type=submit]');
      if (!element || element.disabled) return null;
      const box = element.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`);
  }
  if (!button) return 'tombol Masuk tidak aktif';
  await click(button.x, button.y);
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    const { targetInfo } = await call('Target.getTargetInfo', { targetId });
    if (!targetInfo.url.startsWith(new URL(LOGIN_URL).origin)) {
      await sleep(3000);
      await call('Page.navigate', { url: PORTAL_URL }, sessionId);
      return null;
    }
  }
  return 'Shopee tidak menerima login atau meminta verifikasi';
}

if (existsSync(AUTO_FLAG)) {
  const failures = existsSync(FAILURES) ? Number(readFileSync(FAILURES, 'utf8')) : 0;
  let page;
  for (let i = 0; i < 45 && !page; i++) {
    await sleep(2000);
    page = await findPage(url => url.startsWith(LOGIN_URL));
  }
  if (page && failures >= MAX_FAILURES) {
    console.log(`Login otomatis berhenti setelah ${failures} kali gagal. Jalankan: ditsgate-shopee login`);
  } else if (page) {
    const problem = await signIn(page.targetId).catch(error => error.message);
    if (problem) writeFileSync(FAILURES, String(failures + 1));
    else rmSync(FAILURES, { force: true });
    console.log(problem ? `Login otomatis gagal (${failures + 1}/${MAX_FAILURES}): ${problem}.` : 'Login otomatis berhasil.');
  }
}
