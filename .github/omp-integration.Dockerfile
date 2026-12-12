# The image `bun scripts/omp-integration.ts --docker` runs the omp integration checks in: Debian with bun, git, uv and
# omp. Shared, byte for byte, by the four mort-sh omp extensions; each one's .config/omp-integration.json `setup` installs
# the tools it wraps.
FROM oven/bun:1

RUN apt-get update \
	&& apt-get install --yes --no-install-recommends ca-certificates git python3 \
	&& rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /usr/local/bin/
# uv puts tools in ~/.local/bin; bun puts global bins in /usr/local/bin (BUN_INSTALL_BIN).
ENV PATH=/root/.local/bin:$PATH
# The checkout is mounted read-only and owned by another user.
RUN git config --system --add safe.directory '*'

ARG OMP_VERSION=latest
RUN bun add --global "@oh-my-pi/pi-coding-agent@${OMP_VERSION}" && omp --version

ARG SETUP=
RUN if [ -n "$SETUP" ]; then sh -c "$SETUP"; fi
