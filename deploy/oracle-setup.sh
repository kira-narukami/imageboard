#!/usr/bin/env bash
# One-command production setup for an Ubuntu 24.04 Oracle Cloud Always Free VM.
# Run as root (via sudo env ...). Never prompts for input.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

DOMAIN="${DOMAIN:-}"
ADMIN_USERNAME="${ADMIN_USERNAME:-}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
REPO_URL="${REPO_URL:-https://github.com/kira-narukami/imageboard.git}"
APP_DIR="/opt/imageboard"
DATA_DIR="/var/lib/imageboard"
ENV_FILE="/etc/imageboard.env"

if [ "${EUID}" -ne 0 ]; then
    echo "ERROR: This script must run as root using sudo."
    exit 1
fi

if [ -z "$DOMAIN" ] || [ -z "$ADMIN_USERNAME" ] || [ -z "$ADMIN_PASSWORD" ]; then
    echo "ERROR: Missing required variables (DOMAIN, ADMIN_USERNAME, ADMIN_PASSWORD)."
    echo "Example:"
    echo "  sudo env DOMAIN=yourname.duckdns.org ADMIN_USERNAME=myadmin ADMIN_PASSWORD='Passw0rd123' bash $0"
    exit 1
fi

echo "=== [1/7] Installing system packages & 2GB swap ==="
apt-get update -y
apt-get install -y curl ca-certificates gnupg git python3 make g++ openssl debian-keyring debian-archive-keyring apt-transport-https

if ! swapon --show --noheadings | grep -q .; then
    fallocate -l 2G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=2048
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
    swapon /swapfile
    grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "=== [2/7] Installing Node.js 22 LTS ==="
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -d. -f1 | tr -d v)" -lt 20 ]; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
    apt-get install -y nodejs
fi
echo "Node version: $(node -v)"

echo "=== [3/7] Creating service user and data directory ==="
if ! id -u imageboard >/dev/null 2>&1; then
    useradd --system --home-dir "$DATA_DIR" --create-home --shell /usr/sbin/nologin imageboard
fi
mkdir -p "$DATA_DIR/uploads"
chown -R imageboard:imageboard "$DATA_DIR"

echo "=== [4/7] Downloading app code & installing dependencies ==="
if [ ! -d "$APP_DIR/.git" ]; then
    git clone "$REPO_URL" "$APP_DIR"
else
    git -C "$APP_DIR" fetch origin main
    git -C "$APP_DIR" reset --hard origin/main
fi
cd "$APP_DIR"
HOME=/root npm ci --omit=dev

echo "=== [5/7] Writing environment & systemd service ==="
SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
{
    echo "NODE_ENV=production"
    echo "PORT=3000"
    echo "DATA_DIR=$DATA_DIR"
    echo "UPLOAD_DIR=$DATA_DIR/uploads"
    echo "BASE_URL=https://$DOMAIN"
    echo "SESSION_SECRET=$SESSION_SECRET"
    echo "ADMIN_USERNAME=$ADMIN_USERNAME"
    echo "ADMIN_PASSWORD=$ADMIN_PASSWORD"
    for v in SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASS SMTP_FROM; do
        val="${!v:-}"
        if [ -n "$val" ]; then printf '%s=%s\n' "$v" "$val"; fi
    done
} > "$ENV_FILE"
chmod 600 "$ENV_FILE"
chown root:root "$ENV_FILE"

NODE_BIN="$(command -v node)"
cat > /etc/systemd/system/imageboard.service <<EOF
[Unit]
Description=Imageboard Node.js app
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=imageboard
Group=imageboard
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN server.js
Restart=always
RestartSec=3
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable imageboard
systemctl restart imageboard

echo "=== [6/7] Installing & configuring Caddy (automatic HTTPS) ==="
if ! command -v caddy >/dev/null 2>&1; then
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -y
    apt-get install -y caddy
fi

cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
    encode gzip
    reverse_proxy 127.0.0.1:3000
}
EOF

systemctl enable caddy
systemctl restart caddy

if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
    ufw allow 80/tcp >/dev/null || true
    ufw allow 443/tcp >/dev/null || true
fi

echo "=== [7/7] Checking app health ==="
sleep 3
if systemctl is-active --quiet imageboard && curl -fsS http://127.0.0.1:3000/api/posts >/dev/null; then
    echo ""
    echo "============================================================"
    echo " SUCCESS! Your imageboard service is running."
    echo " URL (give it ~30s on first visit for HTTPS certificate):"
    echo "   https://$DOMAIN"
    echo " Admin username: $ADMIN_USERNAME"
    echo "============================================================"
    echo "If the page doesn't load yet, check Caddy is able to reach Let's Encrypt"
    echo "(ports 80 & 443 must be open in Oracle's Security List, and your"
    echo "DuckDNS domain must point to this VM's public IP)."
    echo ""
    echo "Useful commands (run on this VM):"
    echo "  App logs:   sudo journalctl -u imageboard -n 50 --no-pager"
    echo "  Live logs:  sudo journalctl -u imageboard -f"
    echo "  Caddy logs: sudo journalctl -u caddy -n 50 --no-pager"
else
    echo "WARNING: App health check failed. Recent logs:"
    journalctl -u imageboard -n 40 --no-pager || true
    exit 1
fi
