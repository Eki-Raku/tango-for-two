#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd -P)"
exec python3 /dev/fd/3 "$repo" "$@" 3<<'PY'
import argparse
from contextlib import ExitStack
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile


STAMP = ".t2-rust-artifacts.json"
STAMP_FIELDS = ("commit", "rustc", "rustc_commit", "profile", "target", "target_layout")
TAG = "CACHEDIR.TAG"
TAG_CONTENT = "Signature: 8a477f597d28d172789f06886806bc55\n"
PROFILE_DIRS = {"dev": "debug", "release": "release", "debugging": "debugging"}
TRIPLE = re.compile(r"[A-Za-z0-9_.]+(?:-[A-Za-z0-9_.]+)+")


def output(args, cwd):
    return subprocess.check_output(args, cwd=cwd, text=True).strip()


def present(path):
    return path.exists() or path.is_symlink()


def checked_target(workspace):
    target = workspace / "target"
    if target.resolve() != target or (present(target) and not target.is_dir()):
        raise ValueError(f"构建目录必须是仓库内的实际 target 目录：{target}")
    if target.is_dir() and any(target.iterdir()):
        tag = target / TAG
        if not tag.is_file() or tag.is_symlink():
            raise ValueError(f"构建目录缺少普通 {TAG} 文件：{target}")
    return target


def current_stamp(repo, profile):
    version = output([os.environ.get("RUSTC") or "rustc", "-vV"], repo).splitlines()
    fields = dict(line.split(": ", 1) for line in version[1:] if ": " in line)
    requested = os.environ.get("CARGO_BUILD_TARGET")
    triple = fields["host"] if requested in (None, "", "host-tuple") else requested
    if not TRIPLE.fullmatch(triple):
        raise ValueError("CARGO_BUILD_TARGET 必须是单个 Rust 目标三元组或 host-tuple")
    return {
        "commit": output(["git", "rev-parse", "--verify", "HEAD"], repo),
        "rustc": version[0],
        "rustc_commit": fields["commit-hash"],
        "profile": profile,
        "target": triple,
        "target_layout": "explicit" if requested else "host",
    }


def read_stamp(target):
    path = target / STAMP
    if not present(path):
        return None
    if not path.is_file() or path.is_symlink():
        raise ValueError(f"stamp 必须是普通文件：{path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or any(
        not isinstance(data.get(field), str) or not data[field] for field in STAMP_FIELDS
    ):
        raise ValueError(f"stamp 缺少构建信息：{path}")
    return data


def lock(stack, path, flags=0):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | flags, 0o600)
    stack.callback(os.close, fd)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise BlockingIOError(f"构建目录正在使用：{path}") from None
    return fd


def cargo_paths(target):
    """分开 Cargo profile 目录与可整体清理的项目，保留锁文件及其父目录。"""
    profiles, payload = [], []

    def partition(folder, root=False):
        if not root and present(folder / TAG):
            raise ValueError(f"构建目录含嵌套缓存目录：{folder}")
        for path in sorted(folder.iterdir()):
            if root and path.name in (STAMP, TAG):
                continue
            if path.is_symlink():
                raise ValueError(f"构建目录布局含符号链接：{path}")
            if path.is_dir() and (path.name in PROFILE_DIRS.values() or present(path / ".cargo-lock")):
                if present(path / TAG):
                    raise ValueError(f"构建目录含嵌套缓存目录：{path}")
                profiles.append(path)
            elif root and path.is_dir() and TRIPLE.fullmatch(path.name) and path.name != "cargo-timings":
                partition(path)
            else:
                payload.append(path)

    if target.is_dir():
        if present(target / ".cargo-lock"):
            raise BlockingIOError(f"检测到根级 Cargo 锁：{target / '.cargo-lock'}")
        partition(target, root=True)
    return profiles, payload


def lock_existing_profiles(locks, profiles):
    missing_locks = []
    for profile in profiles:
        path = profile / ".cargo-lock"
        if present(path):
            if not path.is_file() or path.is_symlink():
                raise ValueError(f"Cargo 锁必须是普通文件：{path}")
            lock(locks, path)
        else:
            missing_locks.append(path)
    return missing_locks


def deletion_plan(target, stamp, apply, locks):
    old = read_stamp(target)
    profiles, payload = cargo_paths(target)
    missing_locks = lock_existing_profiles(locks, profiles)

    if old and all(old[key] == value for key, value in stamp.items() if key != "commit"):
        if old["commit"] == stamp["commit"]:
            return old, []
        paths = [profile / "incremental" for profile in profiles]
    else:
        paths = payload + [
            item for profile in profiles for item in sorted(profile.iterdir())
            if item.name != ".cargo-lock"
        ]

    paths = [path for path in paths if present(path)]
    if paths and apply:
        for path in missing_locks:
            lock(locks, path, os.O_CREAT)
    for path in paths:
        if path.resolve() != path:
            raise ValueError(f"拒绝清理符号链接指向的路径：{path}")
        if path.is_dir():
            for directory, _, _ in os.walk(path, followlinks=False, onerror=raise_error):
                if present(Path(directory) / TAG):
                    raise ValueError(f"拒绝清理嵌套缓存目录：{directory}")
    return old, paths


def raise_error(error):
    raise error


def report_size(path):
    kib = output(["du", "-skP", str(path)], path.parent).split(maxsplit=1)[0]
    print(f"{kib} KiB\t{path}", flush=True)


def report_status(target):
    if not target.is_dir():
        print(f"尚无构建目录\t{target}")
        return
    try:
        with ExitStack() as locks:
            lock(locks, target.parent, os.O_DIRECTORY)
            profiles, _ = cargo_paths(target)
            lock_existing_profiles(locks, profiles)
            report_size(target)
    except BlockingIOError as error:
        print(error)
    previous = read_stamp(target)
    print(json.dumps(previous, ensure_ascii=False) if previous else "尚无 stamp")


def write_stamp(target, stamp):
    target.mkdir(exist_ok=True)
    tag = target / TAG
    if not present(tag):
        with tag.open("x", encoding="utf-8") as handle:
            handle.write(TAG_CONTENT)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=target, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            json.dump(stamp, handle, ensure_ascii=False, indent=2)
            handle.write("\n")
            handle.close()
            temporary.replace(target / STAMP)
        finally:
            temporary.unlink(missing_ok=True)


def main():
    repo = Path(sys.argv[1]).resolve(strict=True)
    args = sys.argv[2:]
    command = []
    if "--" in args:
        separator = args.index("--")
        command, args = args[separator + 1:], args[:separator]
        if not command:
            raise ValueError("-- 后须提供构建命令")

    parser = argparse.ArgumentParser(prog="manage-rust-artifacts.sh")
    parser.add_argument("action", choices=["status", "prune"])
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true")
    mode.add_argument("--apply", action="store_true")
    parser.add_argument("--workspace", choices=["root", "server", "all"], default="all")
    parser.add_argument("--profile", choices=PROFILE_DIRS, default="dev")
    options = parser.parse_args(args)
    if (options.action == "prune") != (options.dry_run or options.apply):
        parser.error("prune 须指定 --dry-run 或 --apply")
    if command and (not options.apply or options.workspace == "all"):
        parser.error("跟随的构建命令须使用 prune --apply 并指定单个 --workspace")
    if options.profile == "debugging" and options.workspace != "root":
        parser.error("debugging profile 仅适用于 --workspace root")

    if Path(output(["git", "rev-parse", "--show-toplevel"], repo)).resolve() != repo:
        raise ValueError(f"无法确认仓库根目录：{repo}")
    workspaces = {"root": [repo], "server": [repo / "server"], "all": [repo, repo / "server"]}
    workspaces = workspaces[options.workspace]
    with ExitStack() as managed_locks:
        targets = [checked_target(workspace) for workspace in workspaces]
        if options.action == "status":
            for target in targets:
                report_status(target)
            return 0

        for variable in ("CARGO_TARGET_DIR", "CARGO_BUILD_TARGET_DIR", "CARGO_BUILD_BUILD_DIR"):
            value = os.environ.get(variable)
            if value and (
                len(targets) != 1 or Path(os.path.abspath(value)) != targets[0]
                or Path(value).resolve() != targets[0]
            ):
                raise ValueError(f"{variable} 超出本次管理范围：{value}")

        leases = [lock(managed_locks, workspace, os.O_DIRECTORY) for workspace in workspaces]
        stamp = current_stamp(repo, options.profile)
        with ExitStack() as cargo_locks:
            plans = [deletion_plan(target, stamp, options.apply, cargo_locks) for target in targets]
            for target, (old, paths) in zip(targets, plans):
                for path in paths:
                    report_size(path)
                    if options.apply:
                        if stat.S_ISDIR(path.lstat().st_mode):
                            shutil.rmtree(path)
                        else:
                            path.unlink()
                if options.apply and old != stamp:
                    write_stamp(target, stamp)

        if command:
            # Cargo acquires its own profile locks. Keep our workspace lock across the command.
            env = {**os.environ, "CARGO_TARGET_DIR": str(targets[0]), "CARGO_BUILD_BUILD_DIR": str(targets[0])}
            code = subprocess.run(command, env=env, pass_fds=tuple(leases)).returncode
            return code if code >= 0 else 128 - code
    return 0


try:
    sys.exit(main())
except (OSError, ValueError, KeyError, RuntimeError, subprocess.CalledProcessError) as error:
    sys.exit(f"Rust 构建产物管理失败：{error}")
PY
