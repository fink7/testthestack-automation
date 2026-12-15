#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server, run once right after it is created with your SSH key:
#   ssh ubuntu@SERVER 'sudo bash -s' < deploy/setup-server.sh     (OVH: the first user is ubuntu)
#   ssh root@SERVER 'bash -s' < deploy/setup-server.sh            (providers that give root)
# Afterwards: log in as "monitor" with the same key; root and passwords can no longer log in.
set -euo pipefail

USER_NAME=monitor

# 1. A normal user with the same SSH key as root, allowed to use sudo and Docker.
if ! id "$USER_NAME" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" "$USER_NAME"
fi
install -d -m 700 -o "$USER_NAME" -g "$USER_NAME" "/home/$USER_NAME/.ssh"
# The key you logged in with: from the sudo user (ubuntu) or from root.
KEYS=/root/.ssh/authorized_keys
[ -n "${SUDO_USER:-}" ] && [ -s "/home/$SUDO_USER/.ssh/authorized_keys" ] && KEYS="/home/$SUDO_USER/.ssh/authorized_keys"
install -m 600 -o "$USER_NAME" -g "$USER_NAME" "$KEYS" "/home/$USER_NAME/.ssh/authorized_keys"
echo "$USER_NAME ALL=(ALL) NOPASSWD:ALL" > "/etc/sudoers.d/$USER_NAME"
chmod 440 "/etc/sudoers.d/$USER_NAME"

# 2. SSH: keys only, no root.
cat > /etc/ssh/sshd_config.d/10-hardening.conf <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
sshd -t && systemctl reload ssh

# 3. Firewall: only SSH comes in. Docker publishes nothing except n8n on 127.0.0.1.
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y ufw unattended-upgrades fail2ban rclone ca-certificates curl

# age from the official release: Ubuntu ships 1.1, which cannot encrypt to the
# post-quantum (age1pq1...) keys that age-keygen 1.4 makes by default.
AGE_VERSION=v1.4.0
AGE_SHA256=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd
if [ "$(age --version 2>/dev/null)" != "$AGE_VERSION" ]; then
  tmp=$(mktemp -d)
  curl -fsSLo "$tmp/age.tgz" "https://github.com/FiloSottile/age/releases/download/$AGE_VERSION/age-$AGE_VERSION-linux-amd64.tar.gz"
  echo "$AGE_SHA256  $tmp/age.tgz" | sha256sum -c -
  tar xzf "$tmp/age.tgz" -C "$tmp"
  install -m 755 "$tmp/age/age" "$tmp/age/age-keygen" /usr/local/bin/
  rm -rf "$tmp"
fi
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw --force enable

# 4. Security updates install themselves; a reboot, if one is needed, happens at 04:00.
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
cat > /etc/apt/apt.conf.d/52unattended-reboot <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:00";
EOF

# 5. Docker from Docker's own repository; starts on boot, and with it every container (restart: unless-stopped).
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
  > /etc/apt/sources.list.d/docker.list
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
usermod -aG docker "$USER_NAME"

# 6. Logs of containers do not fill the disk.
cat > /etc/docker/daemon.json <<'EOF'
{ "log-driver": "local", "log-opts": { "max-size": "20m", "max-file": "5" } }
EOF
systemctl restart docker

timedatectl set-timezone Europe/Ljubljana
echo "Done. Log in as: ssh $USER_NAME@$(hostname -I | awk '{print $1}')"
