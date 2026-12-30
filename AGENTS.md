# GCPVPN Workspace Rules

## 新开 / 初始化 GCP 节点的标准调优规范（必须执行）

每当新建 GCP VPN 节点、重装系统、或首次启动尚未调优的历史节点时，**必须**在目标节点上以 `root` 执行标准化调优脚本 `work/cloudflare-console/agent/tune-node.sh`（通过 `work/cloudflare-console/agent/install-agent.sh` 安装同步代理时也会自动调用该脚本，除非显式传 `--skip-tune`）。

### 必须落地的配置项

1. **Linux 内核 TCP / BBR 参数（`/etc/sysctl.d/99-vpn-tuning.conf`）**
   - `net.core.default_qdisc = fq`
   - `net.ipv4.tcp_congestion_control = bbr`
   - `net.ipv4.tcp_slow_start_after_idle = 0`（防止网页长连接短暂空闲后拥塞窗口归零）
   - `net.ipv4.tcp_mtu_probing = 1`、`net.ipv4.tcp_fastopen = 0`（避免跨境中间盒丢弃带数据的 TFO SYN）、`net.ipv4.tcp_notsent_lowat = 131072`（128KB，适配 200-350ms 高 RTT BBR）
   - `rmem_max` / `wmem_max` 与 `tcp_rmem` / `tcp_wmem` 上限设为 `8388608`（8MB，兼顾高 RTT 带宽与 `e2-micro` 1GB 内存安全），默认缓冲 `262144`

2. **默认路由初始拥塞窗口（持久化）**
   - 默认 IPv4 路由设置 `initcwnd 16 initrwnd 16`（温和提速冷启动，避免晚高峰拥塞时过大突发重传）
   - 通过 `/usr/local/sbin/vpn-apply-route-tuning.sh` + `vpn-route-tuning.service` + `vpn-route-tuning.timer` + DHCP hook 持久化，防止重启或 DHCP 续租重置

3. **Xray 配置优化（`/usr/local/etc/xray/config.json`）与双入站（TCP + gRPC）**
   - `routing.rules` 必须包含 `{"type": "field", "network": "udp", "port": "443", "outboundTag": "block"}`，屏蔽 QUIC-over-TCP 队头阻塞（不影响 DNS/NTP/STUN 等其他 UDP 端口）
   - 并行开启 `vless-grpc-in` 入站（监听 TCP `8444`，复用 `vless-in` 的 Reality 密钥/SNI/shortId，`network: "grpc"`，`grpcSettings.serviceName: "grpc"`，客户端不带 `flow`），利用 HTTP/2 长连接复用消除多域名网页冷启动握手与慢启动开销，且与 `vless-in` 共用 `xray-sync.py` 用户同步与流量计费
   - GCP 防火墙规则必须同时放行 `tcp:8443,tcp:8444`
   - `vless-in` / `vless-grpc-in` 入站 `streamSettings.sockopt` 启用 `tcpNoDelay: true`、`tcpKeepAliveIdle: 300`、`tcpKeepAliveInterval: 30`（不启用 `tcpFastOpen`）
   - `freedom`（`direct`）出站在纯 IPv4 VM 上启用 `settings.domainStrategy = "UseIPv4"`，并启用 `tcpNoDelay` / `tcpKeepAliveIdle: 300`（不启用 `tcpFastOpen`）
   - **Xray 版本兼容性**：安装 Xray 时固定 `--version v26.7.28`（`v26.9.8+` 强制要求客户端 Reality 携带 `X25519MLKEM768` 后量子扩展，会导致旧内核 Karing 等第三方客户端握手失败），直到所有终端客户端内核均升级至 `sing-box >= 1.14.5` 再升级
   - 修改配置前必须通过 `xray run -test -config <tmp.json>` 校验（临时文件需保留 `.json` 后缀），原子替换并保留 `xray:xray` 属主与 `0600` 权限

4. **订阅面板配置（`work/cloudflare-console`）**
   - `wrangler.jsonc` 中已调优节点的 `GCP_NODE_*_META` 需配置 `"grpcPort": 8444`，订阅（`src/sub.js`）会同时下发原 TCP 节点与 `-H2`（gRPC）节点
   - Clash/Karing 订阅规则在 `GEOIP,CN,DIRECT,no-resolve` 之后、`MATCH,PROXY` 之前保留 `AND,((NETWORK,UDP),(DST-PORT,443)),REJECT`，在客户端本地 0ms 拦截海外 QUIC（不影响国内直连站点）

5. **验收检查**
   - 确认 `sysctl net.ipv4.tcp_congestion_control net.ipv4.tcp_slow_start_after_idle` 输出 `bbr` 与 `0`
   - 确认 `ip -4 route show default` 包含单条 `initcwnd 16 initrwnd 16`
   - 确认 `ss -tlnp` 同时监听 `8443` 和 `8444`，`systemctl is-active xray` 为 `active`，且 `/opt/xray-sync/xray-sync.py` 输出 `inbounds=vless-in,vless-grpc-in` 同步正常
