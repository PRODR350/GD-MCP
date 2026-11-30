#!/usr/bin/env python3
"""Keeps mod/mod.json on the latest stable Geode release.

  check  -> compares mod.json with https://api.geode-sdk.org and writes step outputs
  apply  -> rewrites mod.json (geode, gd versions, mod version) and the changelog
"""
import argparse
import json
import os
import re
import subprocess
import sys
import urllib.request

API = "https://api.geode-sdk.org/v1/loader/versions/latest"
MOD_JSON = "mod/mod.json"
CHANGELOG = "mod/changelog.md"
LABEL = "geode-update"
# Geode API platform -> mod.json "gd" key
GD_KEYS = {"win": "win", "mac": "mac-arm", "android": "android64", "ios": "ios"}


def semver(v: str) -> tuple:
    m = re.match(r"^v?(\d+)\.(\d+)\.(\d+)", v)
    if not m:
        raise ValueError(f"not a version: {v}")
    return tuple(int(x) for x in m.groups())


def latest_geode() -> dict:
    req = urllib.request.Request(API, headers={"User-Agent": "gd-mcp-ci"})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = json.load(r)
    payload = data.get("payload")
    if not payload or payload.get("prerelease"):
        raise RuntimeError(f"unexpected answer from {API}: {data}")
    return payload


def read_mod() -> dict:
    with open(MOD_JSON, encoding="utf-8") as f:
        return json.load(f)


def git_tags() -> set:
    out = subprocess.run(["git", "tag", "-l", "v*"], capture_output=True, text=True, check=True).stdout
    return set(out.split())


def next_version(current: str, taken: set) -> str:
    major, minor, patch = semver(current)
    while True:
        patch += 1
        candidate = f"v{major}.{minor}.{patch}"
        if candidate not in taken:
            return candidate


def open_failure_issue(geode: str) -> bool:
    """An open issue means this Geode version already failed to build: wait until it is closed."""
    try:
        out = subprocess.run(
            ["gh", "issue", "list", "--label", LABEL, "--state", "open", "--json", "title", "--jq", ".[].title"],
            capture_output=True, text=True, check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return False
    return any(f"Geode v{geode}" in t for t in out.splitlines())


def set_outputs(**values: str) -> None:
    path = os.environ.get("GITHUB_OUTPUT")
    lines = [f"{k}={v}" for k, v in values.items()]
    if path:
        with open(path, "a", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
    print("\n".join(lines))


def cmd_check(force: bool) -> None:
    latest = latest_geode()
    mod = read_mod()
    geode, current = latest["version"], mod["geode"]
    gd = {k: latest["gd"][src] for k, src in GD_KEYS.items()}
    newer = semver(geode) > semver(current)
    gd_changed = any(mod.get("gd", {}).get(k) != v for k, v in gd.items())
    update = newer or gd_changed or force
    reason = "forced" if force and not (newer or gd_changed) else ("new Geode release" if update else "up to date")
    if update and not force and open_failure_issue(geode):
        update, reason = False, f"Geode v{geode} already failed to build (open '{LABEL}' issue)"
    set_outputs(
        update="true" if update else "false",
        reason=reason,
        geode=geode,
        current=current,
        gd=json.dumps(gd, separators=(",", ":")),
        gd_text=", ".join(f"{k} {v}" for k, v in gd.items()),
        version=next_version(mod["version"], git_tags()),
        branch=f"geode-update/v{geode}",
    )


def cmd_apply(geode: str, gd: dict, version: str) -> None:
    with open(MOD_JSON, encoding="utf-8") as f:
        text = f.read()
    # Targeted replacements keep the file's formatting (tabs, inline arrays) untouched.
    text, n = re.subn(r'("geode"\s*:\s*")[^"]*(")', rf"\g<1>{geode}\g<2>", text, count=1)
    if n != 1:
        sys.exit("mod.json: no \"geode\" key")
    text, n = re.subn(r'("version"\s*:\s*")[^"]*(")', rf"\g<1>{version}\g<2>", text, count=1)
    if n != 1:
        sys.exit("mod.json: no \"version\" key")
    block = re.search(r'"gd"\s*:\s*\{[^}]*\}', text)
    if not block:
        sys.exit("mod.json: no \"gd\" object")
    inner = block.group(0)
    for key, value in gd.items():
        inner = re.sub(rf'("{key}"\s*:\s*")[^"]*(")', rf"\g<1>{value}\g<2>", inner)
    text = text[: block.start()] + inner + text[block.end():]
    json.loads(text)
    with open(MOD_JSON, "w", encoding="utf-8", newline="") as f:
        f.write(text)

    gd_text = ", ".join(f"{k} {v}" for k, v in gd.items())
    entry = f"# {version}\n- Rebuilt for Geode v{geode} (GD {gd_text}).\n\n"
    with open(CHANGELOG, encoding="utf-8") as f:
        old = f.read()
    with open(CHANGELOG, "w", encoding="utf-8", newline="") as f:
        f.write(entry + old)
    print(f"mod.json -> geode {geode}, version {version}, gd {gd_text}")


def main() -> None:
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("check")
    c.add_argument("--force", default="false")
    a = sub.add_parser("apply")
    a.add_argument("--geode", required=True)
    a.add_argument("--gd", required=True, help="JSON object {win, mac, android, ios}")
    a.add_argument("--version", required=True)
    args = p.parse_args()
    if args.cmd == "check":
        cmd_check(str(args.force).lower() == "true")
    else:
        cmd_apply(args.geode, json.loads(args.gd), args.version)


if __name__ == "__main__":
    main()
