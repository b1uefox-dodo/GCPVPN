#!/usr/bin/env bash
set -euo pipefail

# Idempotent GCP Xray/VLESS node performance tuning script:
# 1. Enables BBR + fq and tunes TCP/socket buffers for high-RTT interactive web traffic.
# 2. Sets conservative default-route initcwnd/initrwnd (16) and persists across reboots/DHCP.
# 3. Updates Xray config to block UDP/443 (QUIC), enable TCP sockopt (NoDelay/KeepAlive, without TFO),
#    and set direct freedom outbound to UseIPv4 on IPv4-only VMs.

XRAY_CONFIG="/usr/local/etc/xray/config.json"
XRAY_BIN=""
INITCWND="16"
INITRWND="16"
GRPC_PORT="8444"
GRPC_SERVICE="grpc"
SKIP_XRAY="0"
SKIP_GRPC="0"
DETACH_RESTART="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --xray-config) XRAY_CONFIG="$2"; shift 2 ;;
    --xray-bin) XRAY_BIN="$2"; shift 2 ;;
    --initcwnd) INITCWND="$2"; shift 2 ;;
    --initrwnd) INITRWND="$2"; shift 2 ;;
    --grpc-port) GRPC_PORT="$2"; shift 2 ;;
    --grpc-service) GRPC_SERVICE="$2"; shift 2 ;;
    --skip-xray) SKIP_XRAY="1"; shift 1 ;;
    --skip-grpc) SKIP_GRPC="1"; shift 1 ;;
    --detach-restart) DETACH_RESTART="1"; shift 1 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "ERROR: tune-node.sh must be run as root." >&2
  exit 1
fi

echo "[1/3] Applying sysctl TCP & BBR tuning..."
modprobe tcp_bbr 2>/dev/null || true
modprobe sch_fq 2>/dev/null || true

cat > /etc/sysctl.d/99-vpn-tuning.conf <<'EOF'
# Managed by GCPVPN tune-node.sh
# High-RTT interactive web / AI proxy TCP tuning (safe for e2-micro 1GB RAM)

net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr

# Keep cwnd across brief idle periods during web/JS loading
net.ipv4.tcp_slow_start_after_idle = 0

# Auto-discover PMTU to prevent blackhole / fragmentation stalls
net.ipv4.tcp_mtu_probing = 1

# Disable TCP Fast Open to avoid ISP/middlebox SYN+data drops on cross-border links
net.ipv4.tcp_fastopen = 0

# Balanced send-buffer lowat for 200-350ms high-RTT BBR links (128KB)
net.ipv4.tcp_notsent_lowat = 131072

# Buffer ceilings (8MB max per socket: saturates >250Mbps @ 230ms RTT without OOM risk)
net.core.rmem_max = 8388608
net.core.wmem_max = 8388608
net.core.rmem_default = 262144
net.core.wmem_default = 262144
net.ipv4.tcp_rmem = 4096 262144 8388608
net.ipv4.tcp_wmem = 4096 262144 8388608
net.core.netdev_max_backlog = 4096
net.core.somaxconn = 4096

net.ipv4.tcp_window_scaling = 1
net.ipv4.tcp_timestamps = 1
net.ipv4.tcp_sack = 1
net.ipv4.tcp_tw_reuse = 1
EOF

sysctl -p /etc/sysctl.d/99-vpn-tuning.conf >/dev/null

echo "[2/3] Applying default route initcwnd=${INITCWND} initrwnd=${INITRWND} and persistence..."
cat > /usr/local/sbin/vpn-apply-route-tuning.sh <<EOF
#!/usr/bin/env bash
set -euo pipefail
ROUTE="\$(ip -4 route show default | head -n1)"
if [[ -n "\$ROUTE" ]]; then
  CLEAN_ROUTE="\$(echo "\$ROUTE" | sed -E 's/ initcwnd [0-9]+//g; s/ initrwnd [0-9]+//g')"
  # Deduplicate any extra default route added by DHCP renewal, keeping at least one
  while [[ "\$(ip -4 route show default | wc -l)" -gt 1 ]]; do
    # shellcheck disable=SC2086
    ip -4 route del \$CLEAN_ROUTE || break
  done
  # shellcheck disable=SC2086
  ip -4 route replace \$CLEAN_ROUTE initcwnd ${INITCWND} initrwnd ${INITRWND}
fi
EOF
chmod 755 /usr/local/sbin/vpn-apply-route-tuning.sh
/usr/local/sbin/vpn-apply-route-tuning.sh

cat > /etc/systemd/system/vpn-route-tuning.service <<'EOF'
[Unit]
Description=Apply VPN TCP route initcwnd/initrwnd tuning
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/vpn-apply-route-tuning.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF

# Also re-apply periodically (every 30 min) or on DHCP lease renewal so DHCP doesn't reset initcwnd
cat > /etc/systemd/system/vpn-route-tuning.timer <<'EOF'
[Unit]
Description=Periodically verify VPN TCP route initcwnd/initrwnd tuning

[Timer]
OnBootSec=2min
OnUnitActiveSec=30min
Unit=vpn-route-tuning.service

[Install]
WantedBy=timers.target
EOF

if [[ -d /etc/dhcp/dhclient-exit-hooks.d ]]; then
  cat > /etc/dhcp/dhclient-exit-hooks.d/vpn-route-tuning <<'EOF'
case "$reason" in
  BOUND|RENEW|REBIND|REBOOT)
    /usr/local/sbin/vpn-apply-route-tuning.sh >/dev/null 2>&1 || true
    ;;
esac
EOF
  chmod 755 /etc/dhcp/dhclient-exit-hooks.d/vpn-route-tuning
fi

if [[ -d /etc/networkd-dispatcher/routable.d ]]; then
  cat > /etc/networkd-dispatcher/routable.d/99-vpn-route-tuning <<'EOF'
#!/usr/bin/env bash
/usr/local/sbin/vpn-apply-route-tuning.sh >/dev/null 2>&1 || true
EOF
  chmod 755 /etc/networkd-dispatcher/routable.d/99-vpn-route-tuning
fi

systemctl daemon-reload
systemctl enable --now vpn-route-tuning.service vpn-route-tuning.timer >/dev/null 2>&1 || true

if [[ "$SKIP_XRAY" == "1" || ! -f "$XRAY_CONFIG" ]]; then
  echo "[3/3] Skipping Xray config tuning (SKIP_XRAY=${SKIP_XRAY}, config=${XRAY_CONFIG})."
  exit 0
fi

if [[ -z "$XRAY_BIN" ]]; then
  XRAY_BIN="$(command -v xray || find /usr/local/bin /usr/bin /opt -maxdepth 3 -name xray 2>/dev/null | head -n1 || true)"
fi

echo "[3/3] Updating Xray config (${XRAY_CONFIG}) to block UDP/443 QUIC and enable TCP sockopt..."
HAS_IPV6="0"
if ip -6 route show default 2>/dev/null | grep -q .; then
  HAS_IPV6="1"
fi

XRAY_CHANGED="0"
if python3 - "$XRAY_CONFIG" "$XRAY_BIN" "$HAS_IPV6" "$SKIP_GRPC" "$GRPC_PORT" "$GRPC_SERVICE" <<'PY'
import copy, json, os, shutil, subprocess, sys, tempfile
from pathlib import Path

cfg_path = Path(sys.argv[1])
xray_bin = sys.argv[2]
has_ipv6 = sys.argv[3] == "1"
skip_grpc = sys.argv[4] == "1"
grpc_port = int(sys.argv[5])
grpc_service = sys.argv[6]

raw = cfg_path.read_text(encoding="utf-8")
data = json.loads(raw)
changed = False

inbounds = data.setdefault("inbounds", [])

# 1. Inbound vless TCP sockopt
primary_vless = None
for inb in inbounds:
    if isinstance(inb, dict) and inb.get("protocol") == "vless":
        ss = inb.setdefault("streamSettings", {})
        net = ss.get("network") or "tcp"
        if primary_vless is None and net in ("tcp", "raw"):
            primary_vless = inb
        sock = ss.setdefault("sockopt", {})
        if "tcpFastOpen" in sock:
            sock.pop("tcpFastOpen", None)
            changed = True
        desired_in = {
            "tcpNoDelay": True,
            "tcpKeepAliveIdle": 300,
            "tcpKeepAliveInterval": 30,
        }
        for k, v in desired_in.items():
            if sock.get(k) != v:
                sock[k] = v
                changed = True

# 1b. Parallel VLESS + Reality + gRPC (HTTP/2 multiplexed) inbound on grpc_port
if not skip_grpc and primary_vless is not None and grpc_port > 0:
    grpc_clients = []
    for c in primary_vless.get("settings", {}).get("clients", []):
        if isinstance(c, dict) and c.get("id"):
            entry = {"id": c["id"]}
            if c.get("email"):
                entry["email"] = c["email"]
            grpc_clients.append(entry)

    desired_grpc = {
        "tag": "vless-grpc-in",
        "listen": primary_vless.get("listen") or "0.0.0.0",
        "port": grpc_port,
        "protocol": "vless",
        "settings": {
            "clients": grpc_clients,
            "decryption": primary_vless.get("settings", {}).get("decryption", "none"),
        },
        "streamSettings": {
            "network": "grpc",
            "security": primary_vless.get("streamSettings", {}).get("security", "reality"),
            "realitySettings": copy.deepcopy(primary_vless.get("streamSettings", {}).get("realitySettings", {})),
            "grpcSettings": {
                "serviceName": grpc_service,
            },
            "sockopt": {
                "tcpNoDelay": True,
                "tcpKeepAliveIdle": 300,
                "tcpKeepAliveInterval": 30,
            },
        },
    }
    if primary_vless.get("sniffing"):
        desired_grpc["sniffing"] = copy.deepcopy(primary_vless["sniffing"])

    existing_idx = next(
        (i for i, inb in enumerate(inbounds) if isinstance(inb, dict) and inb.get("tag") == "vless-grpc-in"),
        None,
    )
    if existing_idx is None:
        inbounds.insert(1, desired_grpc)
        changed = True
    elif inbounds[existing_idx] != desired_grpc:
        inbounds[existing_idx] = desired_grpc
        changed = True

# 2. Outbound freedom (direct) UseIPv4 on IPv4-only VMs + TCP sockopt
for outb in data.get("outbounds", []):
    if isinstance(outb, dict) and outb.get("protocol") == "freedom":
        if not has_ipv6:
            settings = outb.setdefault("settings", {})
            if settings.get("domainStrategy") != "UseIPv4":
                settings["domainStrategy"] = "UseIPv4"
                changed = True
        ss = outb.setdefault("streamSettings", {})
        sock = ss.setdefault("sockopt", {})
        if "tcpFastOpen" in sock:
            sock.pop("tcpFastOpen", None)
            changed = True
        desired_out = {
            "tcpNoDelay": True,
            "tcpKeepAliveIdle": 300,
        }
        for k, v in desired_out.items():
            if sock.get(k) != v:
                sock[k] = v
                changed = True

# 3. Routing: ensure UDP/443 (QUIC) is blocked via blackhole outbound
block_tag = None
for outb in data.get("outbounds", []):
    if isinstance(outb, dict) and outb.get("protocol") == "blackhole":
        block_tag = outb.get("tag") or "block"
        break
if not block_tag:
    block_tag = "block"
    data.setdefault("outbounds", []).append({"protocol": "blackhole", "tag": block_tag})
    changed = True

routing = data.setdefault("routing", {})
rules = routing.setdefault("rules", [])

quic_rule = {
    "type": "field",
    "network": "udp",
    "port": "443",
    "outboundTag": block_tag,
}

has_quic_block = any(
    isinstance(r, dict)
    and r.get("network") == "udp"
    and str(r.get("port", "")) == "443"
    and r.get("outboundTag") == block_tag
    and not r.get("domain")
    and not r.get("ip")
    for r in rules
)

if not has_quic_block:
    insert_idx = 0
    for idx, r in enumerate(rules):
        if isinstance(r, dict) and r.get("outboundTag") == "api":
            insert_idx = idx + 1
    rules.insert(insert_idx, quic_rule)
    changed = True

if not changed:
    print("Xray config already tuned; no restart needed.")
    sys.exit(0)

new_text = json.dumps(data, indent=2, ensure_ascii=False) + "\n"
orig_stat = cfg_path.stat()
fd, tmp_path = tempfile.mkstemp(prefix=".config.tune.", suffix=".json", dir=str(cfg_path.parent))
try:
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(new_text)
    os.chown(tmp_path, orig_stat.st_uid, orig_stat.st_gid)
    os.chmod(tmp_path, orig_stat.st_mode & 0o777)

    if xray_bin:
        res = subprocess.run([xray_bin, "run", "-test", "-config", tmp_path], capture_output=True, text=True, timeout=15)
        if res.returncode != 0:
            raise RuntimeError(f"xray config test failed: {res.stderr or res.stdout}")

    backup_path = cfg_path.with_suffix(".json.bak.pre-tune")
    if not backup_path.exists():
        shutil.copy2(cfg_path, backup_path)
    os.replace(tmp_path, cfg_path)
    print("Xray config updated and validated.")
    sys.exit(10)
except Exception:
    try:
        os.unlink(tmp_path)
    except OSError:
        pass
    raise
PY
then
  XRAY_CHANGED="0"
else
  PY_RC=$?
  if [[ "$PY_RC" -eq 10 ]]; then
    XRAY_CHANGED="1"
  else
    exit "$PY_RC"
  fi
fi

if [[ "$XRAY_CHANGED" == "1" ]] && systemctl is-active --quiet xray 2>/dev/null; then
  if [[ "$DETACH_RESTART" == "1" ]]; then
    nohup bash -c 'sleep 1; systemctl restart xray; sleep 1; systemctl start xray-sync.service >/dev/null 2>&1 || true' </dev/null >/dev/null 2>&1 &
    echo "Scheduled detached Xray restart in 1s."
  else
    systemctl restart xray
    sleep 1
    systemctl is-active --quiet xray
    systemctl start xray-sync.service >/dev/null 2>&1 || true
    echo "Xray restarted cleanly."
  fi
fi

echo "=== SUMMARY ==="
sysctl net.ipv4.tcp_congestion_control net.core.default_qdisc net.ipv4.tcp_slow_start_after_idle net.ipv4.tcp_mtu_probing net.ipv4.tcp_fastopen net.ipv4.tcp_notsent_lowat net.core.rmem_max
ip -4 route show default
