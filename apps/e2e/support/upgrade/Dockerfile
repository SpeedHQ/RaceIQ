ARG PLAYWRIGHT_VERSION=1.62.1
ARG BUN_VERSION=1.4.4
FROM oven/bun:${BUN_VERSION} AS bun
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble
ARG PLAYWRIGHT_VERSION

COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update \
    && apt-get install -y --no-install-recommends git gh ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /smoke
RUN npm init -y \
    && npm pkg set type=module \
    && npm install --no-package-lock --ignore-scripts --save-exact "@playwright/test@${PLAYWRIGHT_VERSION}" \
    && git config --global credential.helper '!gh auth git-credential'
RUN ln -s /usr/local/bin/bun /usr/local/bin/bunx

WORKDIR /smoke/harness
COPY apps/e2e/upgrade-smoke.config.ts ./apps/e2e/upgrade-smoke.config.ts
COPY apps/e2e/support/upgrade/source-release.ts ./apps/e2e/support/upgrade/source-release.ts
COPY apps/e2e/tests/upgrade/source-release.spec.ts ./apps/e2e/tests/upgrade/source-release.spec.ts
COPY apps/backend/scripts/data/split-seed-recordings.ts ./split-seed-recordings.ts

ENV CI=true \
    RACEIQ_APP_ROOT=/smoke/harness \
    RACEIQ_UPGRADE_ARTIFACTS_DIR=/artifacts
ENTRYPOINT ["/smoke/node_modules/.bin/playwright", "test", "--config=apps/e2e/upgrade-smoke.config.ts"]
