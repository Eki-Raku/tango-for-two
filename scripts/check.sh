#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# 源码压缩包没有提交记录。直接执行检查，只在 Git 工作区管理按提交标记的构建缓存。
with_workspace() {
    local workspace="$1"
    shift
    if [[ -e .git ]]; then
        bash scripts/manage-rust-artifacts.sh prune --apply --workspace "$workspace" -- "$@"
    else
        "$@"
    fi
}

case "${1:-application}" in
    application)
        with_workspace root bash -euo pipefail -c '
            VITE_T2_BACKEND_URL=https://api.example.invalid npm --prefix frontend run build
            cargo test --locked --workspace
            cargo clippy --locked --workspace --all-targets -- -D clippy::correctness -D clippy::suspicious
            npm --prefix frontend run lint
            npm --prefix frontend test
            npm --prefix frontend run test:browser
            npm --prefix app test
        '
        ;;
    postgres)
        with_workspace server bash -euo pipefail -c '
            cargo test --locked --manifest-path server/Cargo.toml --lib
            cargo clippy --locked --manifest-path server/Cargo.toml --all-targets -- -D clippy::correctness -D clippy::suspicious
            bash server/tests/run_local.sh
        '
        ;;
    dependencies)
        failed=0
        npm --prefix frontend audit --registry=https://registry.npmjs.org/ || failed=1
        npm --prefix app audit --registry=https://registry.npmjs.org/ || failed=1
        cargo deny --locked check advisories bans licenses sources || failed=1
        (cd server && cargo deny --locked --config ../deny.toml check advisories bans licenses sources) || failed=1
        exit "$failed"
        ;;
    *)
        printf '%s\n' '用法：bash scripts/check.sh [application|postgres|dependencies]' >&2
        exit 2
        ;;
esac
