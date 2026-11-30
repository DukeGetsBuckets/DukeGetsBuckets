"""Command line entry point.

    python -m reel_intel serve [--host 0.0.0.0] [--port 8765]
    python -m reel_intel token          # print the access token
    python -m reel_intel doctor         # run component self-test
    python -m reel_intel recommend      # print models to pull for this hardware
"""
from __future__ import annotations

import argparse
import json
import logging
import logging.handlers
import os
import socket
import sys


def _lan_ips() -> list[str]:
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    return sorted(ips)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="reel_intel")
    sub = p.add_subparsers(dest="cmd", required=True)
    sp = sub.add_parser("serve")
    sp.add_argument("--host", default=os.environ.get("RI_HOST", "127.0.0.1"))
    sp.add_argument("--port", type=int, default=int(os.environ.get("RI_PORT", "8765")))
    sub.add_parser("token")
    sub.add_parser("doctor")
    sub.add_parser("recommend")
    args = p.parse_args(argv)

    from .config import AppConfig
    cfg = AppConfig()
    if args.cmd == "token":
        print(cfg.access_token)
        return 0
    if args.cmd == "recommend":
        from . import hardware
        g = hardware.gpus()
        print(json.dumps(hardware.recommended_pulls(g[0]["vram_total_mb"] if g else None)))
        return 0
    if args.cmd == "doctor":
        from .pipeline import Services
        from .selftest import run_selftest
        ok = True
        for r in run_selftest(Services(cfg)):
            ok &= r["ok"] or r["name"] in ("Vision model", "Embeddings")
            print(f"[{'PASS' if r['ok'] else 'FAIL'}] {r['name']:<32} {r['seconds']:>6.2f}s  {r['detail']}")
        return 0 if ok else 1

    handler = logging.handlers.RotatingFileHandler(cfg.log_dir / "reel-intelligence.log", maxBytes=5_000_000, backupCount=3,
                                                   encoding="utf-8")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s",
                        handlers=[handler, logging.StreamHandler(sys.stdout)])
    import uvicorn
    from .api import create_app
    app = create_app(cfg)
    print("\n  Reel Intelligence")
    print(f"  Data folder : {cfg.data_dir}")
    print(f"  Local URL   : http://127.0.0.1:{args.port}")
    if args.host in ("0.0.0.0", "::"):
        for ip in _lan_ips():
            print(f"  Network URL : http://{ip}:{args.port}")
    print(f"  Access token: {cfg.access_token}\n")
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning", proxy_headers=True,
                forwarded_allow_ips="127.0.0.1")
    return 0


if __name__ == "__main__":
    sys.exit(main())
