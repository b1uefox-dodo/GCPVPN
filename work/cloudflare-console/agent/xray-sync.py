#!/usr/bin/env python3
"""Lightweight zero-port Xray-core <-> Cloudflare Worker sync agent.

Uses only Python 3 standard library. Communicates locally with Xray API
on 127.0.0.1:10085 and makes outbound HTTPS requests to the Worker panel.
"""

import argparse
import fcntl
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import uuid
from pathlib import Path


def load_env_file(path: str) -> dict:
    env = {}
    p = Path(path)
    if not p.is_file():
        return env
    for raw_line in p.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
            val = val[1:-1]
        env[key] = val
    return env


def get_cfg(file_env: dict, key: str, default: str = "") -> str:
    return os.environ.get(key, file_env.get(key, default)).strip()


def atomic_write_text(path: Path, text: str, mode: int = 0o600, preserve_meta: bool = False) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    orig_stat = path.stat() if (preserve_meta and path.exists()) else None
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        if orig_stat is not None:
            if hasattr(os, "chown"):
                os.chown(tmp_name, orig_stat.st_uid, orig_stat.st_gid)
            os.chmod(tmp_name, orig_stat.st_mode & 0o777)
        else:
            os.chmod(tmp_name, mode)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def fetch_gce_external_ip() -> str | None:
    req = urllib.request.Request(
        "http://169.254.169.254/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip",
        headers={"Metadata-Flavor": "Google"},
    )
    try:
        with urllib.request.urlopen(req, timeout=2) as resp:
            val = resp.read().decode("utf-8", errors="ignore").strip()
            return val or None
    except Exception:
        return None


def read_local_tx_bytes(path_str: str) -> tuple[int | None, str | None]:
    if not path_str:
        return None, None
    p = Path(path_str)
    if not p.is_file():
        return None, None
    try:
        raw = p.read_text(encoding="utf-8", errors="ignore").strip()
        if not raw:
            return None, None
        if raw.isdigit():
            return int(raw), None
        if raw.startswith("{"):
            data = json.loads(raw)
            for k in ("tx_bytes", "bytes", "total_bytes", "total", "egress_bytes", "monthly_tx_bytes", "accumulated_bytes"):
                if k in data and str(data[k]).isdigit():
                    cycle = data.get("cycle") or data.get("month")
                    return int(data[k]), str(cycle) if cycle else None
        for line in raw.splitlines():
            m = re.search(r"(?:tx_bytes|total_bytes|bytes)\s*[=:]\s*(\d+)", line)
            if m:
                return int(m.group(1)), None
    except Exception:
        return None, None
    return None, None


def run_cmd(cmd: list[str], timeout: int = 15) -> tuple[int, str, str]:
    proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    return proc.returncode, proc.stdout or "", proc.stderr or ""


def get_xray_version(xray_bin: str) -> str | None:
    try:
        rc, out, _ = run_cmd([xray_bin, "version"], timeout=5)
        if rc == 0 and out:
            return out.splitlines()[0].strip()[:80]
    except Exception:
        pass
    return None


def query_xray_user_stats(xray_bin: str, api_addr: str) -> dict[str, dict[str, int]]:
    rc, out, err = run_cmd(
        [xray_bin, "api", "statsquery", f"--server={api_addr}", "-pattern", "user>>>", "-reset"],
        timeout=15,
    )
    if rc != 0:
        raise RuntimeError(f"xray api statsquery failed ({rc}): {err.strip() or out.strip()}")

    deltas: dict[str, dict[str, int]] = {}
    text = out.strip()
    if not text:
        return deltas

    # Newer Xray outputs JSON: {"stat": [{"name": "user>>>...>>>traffic>>>uplink", "value": 123}]}
    if text.startswith("{") or text.startswith("["):
        try:
            payload = json.loads(text)
            items = payload.get("stat", []) if isinstance(payload, dict) else payload
            for item in items:
                if not isinstance(item, dict):
                    continue
                name = str(item.get("name", ""))
                val = int(item.get("value", 0) or 0)
                _accumulate_stat(deltas, name, val)
            return deltas
        except Exception:
            pass

    # Fallback parser for protobuf-text blocks: stat: < name: "..." value: 123 >
    for m in re.finditer(r'name:\s*"([^"]+)"(?:\s+value:\s*(\d+))?', text):
        name = m.group(1)
        val = int(m.group(2) or 0)
        _accumulate_stat(deltas, name, val)
    return deltas


def _accumulate_stat(deltas: dict[str, dict[str, int]], name: str, val: int) -> None:
    if val <= 0:
        return
    m = re.match(r"^user>>>([^>]+)>>>traffic>>>(uplink|downlink)$", name)
    if not m:
        return
    email, direction = m.group(1), m.group(2)
    entry = deltas.setdefault(email, {"upload_bytes": 0, "download_bytes": 0})
    if direction == "uplink":
        entry["upload_bytes"] += val
    else:
        entry["download_bytes"] += val


def load_pending_spool(spool_path: Path) -> dict:
    now = int(time.time())
    if not spool_path.is_file():
        return {"batch_id": str(uuid.uuid4()), "first_seen_at": now, "deltas": {}}
    try:
        data = json.loads(spool_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("deltas"), dict):
            batch_id = data.get("batch_id") or str(uuid.uuid4())
            first_seen_at = int(data.get("first_seen_at") or now)
            return {"batch_id": str(batch_id), "first_seen_at": first_seen_at, "deltas": data["deltas"]}
    except Exception:
        pass
    return {"batch_id": str(uuid.uuid4()), "first_seen_at": now, "deltas": {}}


def merge_spool_deltas(spool: dict, fresh: dict[str, dict[str, int]]) -> dict:
    merged = spool["deltas"]
    if fresh and not merged:
        spool["first_seen_at"] = int(time.time())
    for email, counts in fresh.items():
        cur = merged.setdefault(email, {"upload_bytes": 0, "download_bytes": 0})
        cur["upload_bytes"] = int(cur.get("upload_bytes", 0)) + int(counts.get("upload_bytes", 0))
        cur["download_bytes"] = int(cur.get("download_bytes", 0)) + int(counts.get("download_bytes", 0))
    return spool


def post_json(url: str, token: str, node_id: str, payload: dict, timeout: int = 20) -> dict:
    body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {token}",
            "X-Node-Id": node_id,
            "User-Agent": "xray-sync/2.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw)
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"HTTP {err.code} from {url}: {detail[:300]}") from err


def query_current_inbound_users(xray_bin: str, api_addr: str, inbound_tag: str, state_applied: Path) -> dict[str, str]:
    rc, out, _ = run_cmd(
        [xray_bin, "api", "inbounduser", f"--server={api_addr}", "-tag", inbound_tag],
        timeout=10,
    )
    if rc == 0 and out.strip():
        text = out.strip()
        found: dict[str, str] = {}
        if text.startswith("{") or text.startswith("["):
            try:
                data = json.loads(text)
                users = data.get("users", []) if isinstance(data, dict) else data
                for u in users:
                    if not isinstance(u, dict):
                        continue
                    email = u.get("email")
                    uid = None
                    acc = u.get("account")
                    if isinstance(acc, dict):
                        uid = acc.get("id")
                    if not uid:
                        uid = u.get("id")
                    if email and uid:
                        found[str(email)] = str(uid)
                return found
            except Exception:
                pass
        # Text fallback: extract email + UUID pairs
        blocks = re.split(r"\busers:\s*", text)
        for blk in blocks:
            em = re.search(r'email:\s*"([^"]+)"', blk)
            um = re.search(r"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})", blk)
            if em and um:
                found[em.group(1)] = um.group(1)
        if found:
            return found

    if state_applied.is_file():
        try:
            cached = json.loads(state_applied.read_text(encoding="utf-8"))
            if isinstance(cached, dict):
                return {str(k): str(v) for k, v in cached.items()}
        except Exception:
            pass
    return {}


def detect_vless_inbounds(
    config_path_str: str,
    explicit_tags: list[str],
    default_tag: str = "vless-in",
    default_listen: str = "0.0.0.0",
    default_port: int = 8443,
) -> list[dict]:
    discovered: list[dict] = []
    if config_path_str:
        p = Path(config_path_str)
        if p.is_file():
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
                for inb in data.get("inbounds") or []:
                    if not isinstance(inb, dict) or inb.get("protocol") != "vless":
                        continue
                    tag = str(inb.get("tag") or "").strip()
                    if not tag:
                        continue
                    if explicit_tags and tag not in explicit_tags:
                        continue
                    net = str((inb.get("streamSettings") or {}).get("network") or "tcp").lower()
                    discovered.append(
                        {
                            "tag": tag,
                            "listen": str(inb.get("listen") or default_listen),
                            "port": int(inb.get("port") or default_port),
                            "network": net,
                        }
                    )
            except Exception:
                pass
    if discovered:
        return discovered
    fallback_tags = explicit_tags or [default_tag or "vless-in"]
    return [
        {
            "tag": t,
            "listen": default_listen,
            "port": int(default_port),
            "network": "grpc" if "grpc" in t.lower() else "tcp",
        }
        for t in fallback_tags
    ]


def build_vless_client(user: dict, network: str) -> dict:
    client = {
        "id": user["uuid"],
        "email": user["email"],
    }
    if network in ("tcp", "raw"):
        client["flow"] = user.get("flow") or "xtls-rprx-vision"
    return client


def xray_remove_user(xray_bin: str, api_addr: str, inbound_tag: str, email: str) -> None:
    rc, out, err = run_cmd(
        [xray_bin, "api", "rmu", f"--server={api_addr}", "-tag", inbound_tag, email],
        timeout=10,
    )
    msg = (err or out).strip()
    lower = msg.lower()
    if (rc != 0 or "rpc error" in lower) and "not found" not in lower:
        raise RuntimeError(f"xray api rmu failed for {email} on {inbound_tag}: {msg}")


def xray_add_user(
    xray_bin: str,
    api_addr: str,
    inbound_tag: str,
    user: dict,
    listen: str = "0.0.0.0",
    port: int = 8443,
    network: str = "tcp",
) -> None:
    payload = {
        "inbounds": [
            {
                "tag": inbound_tag,
                "listen": listen,
                "port": int(port),
                "protocol": "vless",
                "settings": {
                    "clients": [build_vless_client(user, network)],
                    "decryption": "none",
                },
            }
        ]
    }
    fd, tmp_name = tempfile.mkstemp(prefix=".xray-adu-", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh)
        rc, out, err = run_cmd([xray_bin, "api", "adu", f"--server={api_addr}", tmp_name], timeout=10)
        msg = (err or out).strip()
        lower = msg.lower()
        if rc != 0 or "failed to" in lower or "added 0 user" in lower or "rpc error" in lower:
            raise RuntimeError(f"xray api adu failed for {user['email']} on {inbound_tag}: {msg}")
    finally:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass


def reconcile_xray_users(
    xray_bin: str,
    api_addr: str,
    inbounds: list[dict],
    allowed_users: list[dict],
    state_dir: Path,
) -> tuple[int, int]:
    desired = {str(u["email"]): u for u in allowed_users if u.get("email") and u.get("uuid")}
    total_removed = 0
    total_added = 0

    for idx, inb in enumerate(inbounds):
        tag = inb["tag"]
        safe_tag = re.sub(r"[^A-Za-z0-9_.-]+", "_", tag)
        applied_path = state_dir / ("applied.json" if idx == 0 and tag == "vless-in" else f"applied_{safe_tag}.json")
        current = query_current_inbound_users(xray_bin, api_addr, tag, applied_path)

        for email, cur_uuid in list(current.items()):
            target = desired.get(email)
            if not target or target["uuid"] != cur_uuid:
                xray_remove_user(xray_bin, api_addr, tag, email)
                total_removed += 1
                current.pop(email, None)

        for email, target in desired.items():
            if current.get(email) != target["uuid"]:
                xray_add_user(
                    xray_bin,
                    api_addr,
                    tag,
                    target,
                    listen=inb["listen"],
                    port=inb["port"],
                    network=inb["network"],
                )
                total_added += 1
                current[email] = target["uuid"]

        atomic_write_text(applied_path, json.dumps(current, indent=2))

    atomic_write_text(state_dir / "last_allowed.json", json.dumps(allowed_users, indent=2))
    return total_added, total_removed


def sync_config_file_clients(config_path_str: str, target_tags: set[str], allowed_users: list[dict]) -> bool:
    if not config_path_str:
        return False
    cfg_path = Path(config_path_str)
    if not cfg_path.is_file():
        return False
    data = json.loads(cfg_path.read_text(encoding="utf-8"))
    inbounds = data.get("inbounds")
    if not isinstance(inbounds, list):
        return False

    valid_users = [u for u in allowed_users if u.get("email") and u.get("uuid")]
    changed = False
    for inb in inbounds:
        if isinstance(inb, dict) and inb.get("tag") in target_tags and inb.get("protocol") == "vless":
            net = str((inb.get("streamSettings") or {}).get("network") or "tcp").lower()
            new_clients = [build_vless_client(u, net) for u in valid_users]
            settings = inb.setdefault("settings", {})
            if settings.get("clients") != new_clients:
                settings["clients"] = new_clients
                changed = True

    if changed:
        atomic_write_text(cfg_path, json.dumps(data, indent=2, ensure_ascii=False) + "\n", mode=0o600, preserve_meta=True)
    return changed


def main() -> int:
    parser = argparse.ArgumentParser(description="Xray-core zero-port sync agent")
    parser.add_argument("--env-file", default="/etc/xray-sync.env")
    parser.add_argument("--offline", action="store_true", help="Report node offline/shutdown")
    args = parser.parse_args()

    file_env = load_env_file(args.env_file)
    panel_url = get_cfg(file_env, "PANEL_URL").rstrip("/")
    node_id = get_cfg(file_env, "NODE_ID")
    agent_token = get_cfg(file_env, "AGENT_TOKEN")
    xray_bin = get_cfg(file_env, "XRAY_BIN", "/usr/local/bin/xray")
    api_addr = get_cfg(file_env, "XRAY_API_ADDR", "127.0.0.1:10085")
    inbound_tag = get_cfg(file_env, "INBOUND_TAG", "vless-in")
    state_dir = Path(get_cfg(file_env, "STATE_DIR", "/var/lib/xray-sync"))
    local_tx_file = get_cfg(file_env, "LOCAL_TX_FILE", "")
    xray_config = get_cfg(file_env, "XRAY_CONFIG", "")
    write_cfg = get_cfg(file_env, "SYNC_WRITE_CONFIG", "0") == "1"

    if not panel_url or not node_id or not agent_token:
        print("ERROR: PANEL_URL, NODE_ID, and AGENT_TOKEN must be configured.", file=sys.stderr)
        return 2

    state_dir.mkdir(parents=True, exist_ok=True)
    lock_file = state_dir / "sync.lock"
    with lock_file.open("w") as lf:
        fcntl.flock(lf.fileno(), fcntl.LOCK_EX)

        if args.offline:
            resp = post_json(
                f"{panel_url}/api/agent/offline",
                agent_token,
                node_id,
                {"node_id": node_id, "reason": "systemd-shutdown"},
                timeout=8,
            )
            print(f"offline reported: {resp}")
            return 0

        spool_path = state_dir / "pending.json"
        spool = load_pending_spool(spool_path)

        try:
            fresh_deltas = query_xray_user_stats(xray_bin, api_addr)
        except Exception as err:
            print(f"WARN: statsquery failed, proceeding with heartbeat/pending: {err}", file=sys.stderr)
            fresh_deltas = {}

        if fresh_deltas or not spool_path.is_file():
            spool = merge_spool_deltas(spool, fresh_deltas)
            if spool["deltas"]:
                atomic_write_text(spool_path, json.dumps(spool, separators=(",", ":")))

        flush_min_bytes = int(get_cfg(file_env, "FLUSH_MIN_BYTES", str(5 * 1024 * 1024)))
        flush_max_age_sec = int(get_cfg(file_env, "FLUSH_MAX_AGE_SEC", "900"))
        now_ts = int(time.time())

        deltas_list = [
            {
                "user_id": email,
                "upload_bytes": int(counts.get("upload_bytes", 0)),
                "download_bytes": int(counts.get("download_bytes", 0)),
            }
            for email, counts in spool["deltas"].items()
            if int(counts.get("upload_bytes", 0)) > 0 or int(counts.get("download_bytes", 0)) > 0
        ]

        total_pending_bytes = sum(int(d["upload_bytes"]) + int(d["download_bytes"]) for d in deltas_list)
        spool_age = max(0, now_ts - int(spool.get("first_seen_at") or now_ts))
        should_flush = bool(deltas_list) and (
            total_pending_bytes >= flush_min_bytes or spool_age >= flush_max_age_sec
        )

        local_tx_bytes, local_tx_cycle = read_local_tx_bytes(local_tx_file)
        payload = {
            "node_id": node_id,
            "batch_id": spool["batch_id"] if should_flush else None,
            "ip": fetch_gce_external_ip(),
            "local_tx_bytes": local_tx_bytes,
            "local_tx_cycle": local_tx_cycle,
            "xray_version": get_xray_version(xray_bin),
            "deltas": deltas_list if should_flush else [],
        }

        resp = post_json(f"{panel_url}/api/agent/sync", agent_token, node_id, payload)
        if not resp.get("ok"):
            raise RuntimeError(f"Unexpected sync response: {resp}")

        if should_flush and spool_path.is_file():
            spool_path.unlink()

        allowed_users = resp.get("allowed_users", [])
        inbound_tags_raw = get_cfg(file_env, "INBOUND_TAGS", "")
        explicit_tags = [t.strip() for t in inbound_tags_raw.split(",") if t.strip()]
        vless_inbounds = detect_vless_inbounds(
            xray_config,
            explicit_tags,
            inbound_tag,
            get_cfg(file_env, "INBOUND_LISTEN", "0.0.0.0"),
            int(get_cfg(file_env, "INBOUND_PORT", "8443")),
        )
        target_tags = {inb["tag"] for inb in vless_inbounds}
        managed_flag = state_dir / "managed_started.flag"
        if len(allowed_users) > 0:
            if not managed_flag.is_file():
                atomic_write_text(managed_flag, "1\n")
            added, removed = reconcile_xray_users(xray_bin, api_addr, vless_inbounds, allowed_users, state_dir)
            cfg_updated = False
            if write_cfg and xray_config:
                cfg_updated = sync_config_file_clients(xray_config, target_tags, allowed_users)
            extra = ""
        elif not managed_flag.is_file():
            added, removed, cfg_updated = 0, 0, False
            extra = " bootstrap=preserving-existing-clients"
        else:
            added, removed = reconcile_xray_users(xray_bin, api_addr, vless_inbounds, allowed_users, state_dir)
            cfg_updated = False
            if write_cfg and xray_config:
                cfg_updated = sync_config_file_clients(xray_config, target_tags, allowed_users)
            extra = ""

        pending_bytes_after = 0 if should_flush else total_pending_bytes
        print(
            f"sync ok: cycle={resp.get('cycle_key')} deltas={len(deltas_list) if should_flush else 0} "
            f"flushed={should_flush} pending_bytes={pending_bytes_after} "
            f"inbounds={','.join(inb['tag'] for inb in vless_inbounds)} "
            f"allowed={len(allowed_users)} added={added} removed={removed} cfg_updated={cfg_updated}{extra}"
        )
        return 0


if __name__ == "__main__":
    sys.exit(main())
