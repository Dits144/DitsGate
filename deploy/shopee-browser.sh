#!/usr/bin/env bash
# Runs Chromium with the DitsGate Shopee extension on the DitsGate server.
# It only runs while a rejected token needs replacing, so it costs no memory otherwise.
#
#   sudo bash deploy/shopee-browser.sh install   packages, user, services and timer
#   ditsgate-shopee login                        open the browser over an SSH tunnel to sign in
#   ditsgate-shopee status                       connection and timer state
set -euo pipefail

APP=/opt/ditsgate
DB="$APP/data/ditsgate.sqlite"
EXTENSION="$APP/chrome-extension"
BROWSER_USER=ditsgate-browser
BROWSER_HOME=/var/lib/ditsgate-browser
COMMAND=/usr/local/bin/ditsgate-shopee
LAUNCHER=/usr/local/lib/ditsgate-shopee-login.mjs
NODE=/opt/node22/bin/node
AUTO_FLAG=/run/ditsgate-shopee-auto
SCREEN=:77
VNC_PORT=5977
WEB_PORT=6080
RENEW_SECONDS=240
RETRY_SECONDS=1800

fail() { echo "$1" >&2; exit 1; }
as_browser() { runuser -u "$BROWSER_USER" -- env HOME="$BROWSER_HOME" XAUTHORITY="$BROWSER_HOME/.Xauthority" "$@"; }

# Prints: connected, outage (Shopee is down, the API retries by itself), rejected, or none.
connection_state() {
  python3 - "$DB" <<'PY'
import sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True, timeout=10)
rows = db.execute("SELECT c.status, c.failing_since FROM shopee_portal_connections c JOIN shopee_portal_sync_keys k ON k.user_id = c.user_id").fetchall()
broken = [failing for status, failing in rows if status == "session_broken"]
print("none" if not rows else "connected" if not broken else "rejected" if None in broken else "outage")
PY
}

# Chromium derives the ID of an unpacked extension from its path.
extension_id() { printf '%s' "$EXTENSION" | sha256sum | cut -c1-32 | tr '0-9a-f' 'a-p'; }

case "${1:-}" in
  install)
    [ "$(id -u)" -eq 0 ] || fail "Jalankan sebagai root."
    [ -f "$EXTENSION/manifest.json" ] || fail "$EXTENSION tidak ditemukan."
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends chromium xvfb xauth x11vnc novnc websockify fonts-dejavu-core
    id "$BROWSER_USER" >/dev/null 2>&1 || useradd --system --home-dir "$BROWSER_HOME" --shell /usr/sbin/nologin "$BROWSER_USER"
    install -d -m 700 -o "$BROWSER_USER" -g "$BROWSER_USER" "$BROWSER_HOME"
    install -m 755 "${BASH_SOURCE[0]}" "$COMMAND"
    install -m 644 "$(dirname "${BASH_SOURCE[0]}")/shopee-login.mjs" "$LAUNCHER"
    # Without this Chromium drops session cookies, and with them the Shopee login, on every exit.
    install -d /etc/chromium/policies/managed
    echo '{"RestoreOnStartup": 1}' > /etc/chromium/policies/managed/ditsgate-shopee.json

    cat > /etc/systemd/system/ditsgate-shopee-browser.service <<UNIT
[Unit]
Description=Chromium for DitsGate Shopee token renewal

[Service]
User=$BROWSER_USER
Environment=HOME=$BROWSER_HOME
ExecStart=$COMMAND browser
KillMode=mixed
TimeoutStopSec=20
MemoryHigh=600M
MemoryMax=900M
MemorySwapMax=500M
OOMScoreAdjust=900
CPUWeight=20
Nice=10
NoNewPrivileges=yes
InaccessiblePaths=$APP/data -$APP/.env
UNIT
    cat > /etc/systemd/system/ditsgate-shopee-check.service <<UNIT
[Unit]
Description=Renew a rejected DitsGate Shopee token

[Service]
Type=oneshot
ExecStart=$COMMAND check
UNIT
    cat > /etc/systemd/system/ditsgate-shopee-check.timer <<UNIT
[Unit]
Description=Check the DitsGate Shopee token every 5 minutes

[Timer]
OnBootSec=3min
OnUnitInactiveSec=5min

[Install]
WantedBy=timers.target
UNIT
    systemctl daemon-reload
    systemctl enable --now ditsgate-shopee-check.timer
    echo "Terpasang. Langkah berikutnya: ditsgate-shopee login"
    ;;

  browser)
    export XAUTHORITY="$HOME/.Xauthority" DISPLAY="$SCREEN"
    rm -f "$HOME"/profile/Singleton*
    touch "$XAUTHORITY" && chmod 600 "$XAUTHORITY"
    xauth -q add "$SCREEN" . "$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
    Xvfb "$SCREEN" -screen 0 1280x800x24 -nolisten tcp -auth "$XAUTHORITY" >/dev/null 2>&1 &
    for _ in $(seq 50); do [ -e "/tmp/.X11-unix/X${SCREEN#:}" ] && break; sleep 0.2; done
    # Later starts restore the tabs that were open, so only the first one needs addresses.
    pages=()
    [ -e "$HOME/profile/Default/Preferences" ] || pages=("chrome-extension://$(extension_id)/popup.html" "https://partner.shopee.co.id/")
    "$NODE" "$LAUNCHER" --user-data-dir="$HOME/profile" --load-extension="$EXTENSION" --restore-last-session \
      --window-position=0,0 --window-size=1280,800 --no-first-run --no-default-browser-check \
      --password-store=basic --disable-gpu --disable-dev-shm-usage "${pages[@]}" &
    chromium_pid=$!
    # Let Chromium close cleanly, otherwise it loses the session cookies.
    trap 'kill -TERM "$chromium_pid" 2>/dev/null || true' TERM INT
    wait "$chromium_pid" || true
    while kill -0 "$chromium_pid" 2>/dev/null; do sleep 0.2; done
    ;;

  check)
    [ "$(connection_state)" = rejected ] || exit 0
    # Someone is signing in right now.
    ! systemctl is-active --quiet ditsgate-shopee-browser || exit 0
    stamp=/run/ditsgate-shopee-attempt
    if [ -e "$stamp" ] && [ $(( $(date +%s) - $(stat -c %Y "$stamp") )) -lt "$RETRY_SECONDS" ]; then exit 0; fi
    touch "$stamp"
    echo "Token ditolak Shopee. Membuka browser untuk mengambil token baru."
    trap 'systemctl stop ditsgate-shopee-browser; rm -f "$AUTO_FLAG"' EXIT
    touch "$AUTO_FLAG"
    systemctl start ditsgate-shopee-browser
    for _ in $(seq $((RENEW_SECONDS / 5))); do
      sleep 5
      if [ "$(connection_state)" = connected ]; then echo "Token baru diterima."; exit 0; fi
    done
    echo "Token baru tidak didapat. Kemungkinan akun Shopee logout; jalankan: ditsgate-shopee login"
    ;;

  login)
    [ "$(id -u)" -eq 0 ] || fail "Jalankan sebagai root."
    ! systemctl is-active --quiet ditsgate-shopee-browser || fail "Browser sedang dipakai. Coba lagi beberapa menit lagi."
    rm -f "$BROWSER_HOME/login-failures"
    password="$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
    vnc_pid='' web_pid=''
    trap 'kill $vnc_pid $web_pid 2>/dev/null || true; echo "Menutup browser..."; systemctl stop ditsgate-shopee-browser' EXIT
    trap 'exit 0' INT TERM HUP
    systemctl start ditsgate-shopee-browser
    for _ in $(seq 50); do [ -e "/tmp/.X11-unix/X${SCREEN#:}" ] && break; sleep 0.2; done
    sleep 1
    install -m 600 -o "$BROWSER_USER" /dev/null "$BROWSER_HOME/vnc-password"
    echo "$password" > "$BROWSER_HOME/vnc-password"
    as_browser x11vnc -display "$SCREEN" -localhost -no6 -rfbport "$VNC_PORT" -passwdfile "rm:$BROWSER_HOME/vnc-password" -forever -shared -quiet >/dev/null 2>&1 &
    vnc_pid=$!
    as_browser websockify --web /usr/share/novnc "127.0.0.1:$WEB_PORT" "127.0.0.1:$VNC_PORT" >/dev/null 2>&1 &
    web_pid=$!
    echo "Buka di browser Anda: http://localhost:$WEB_PORT/vnc.html"
    echo "Password layar (sekali pakai): $password"
    echo "Selesai? Tekan Ctrl+C di sini. Layar tertutup sendiri setelah 30 menit."
    # A forgotten login screen would block automatic renewal.
    for _ in $(seq 900); do systemctl is-active --quiet ditsgate-shopee-browser || break; sleep 2; done
    ;;

  status)
    echo "Koneksi: $(connection_state)"
    echo "Browser: $(systemctl is-active ditsgate-shopee-browser || true)"
    systemctl list-timers ditsgate-shopee-check.timer --no-pager | sed -n 1,2p
    journalctl -u ditsgate-shopee-check -u ditsgate-shopee-browser --no-pager -o short -n 200 | grep -E 'Token|akun|Login otomatis' | tail -5 || true
    ;;

  *) fail "Pakai: ditsgate-shopee login | status" ;;
esac
