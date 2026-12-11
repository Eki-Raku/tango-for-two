FROM rust:1.95-bookworm@sha256:6258907abe69656e41cd992e0b705cdcfabcbbe3db374f92ed2d47121282d4a1 AS build
WORKDIR /src/server
COPY rules/ /src/rules/
COPY server/Cargo.toml server/Cargo.lock ./
COPY server/src/ ./src/
ARG T2_BUILD_COMMIT
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/server/target \
    printf '%s\n' "$T2_BUILD_COMMIT" | grep -Eq '^[0-9a-f]{40}$' \
 && T2_BUILD_COMMIT="$T2_BUILD_COMMIT" cargo build --locked --release \
 && install -Dm755 target/release/t2-server /out/t2-server

FROM debian:bookworm-slim@sha256:734a72b3d6142a71993b4bc580ca01d8ca687f77a2c422d96a961d3376b179bc
COPY --from=build /out/t2-server /usr/local/bin/t2-server
COPY LICENSE-MIT LICENSE-APACHE NOTICE THIRD-PARTY-NOTICES.md /usr/share/doc/t2-server/
USER 10001:10001
EXPOSE 9880 9881
ENTRYPOINT ["/usr/local/bin/t2-server"]
CMD ["immediate"]
