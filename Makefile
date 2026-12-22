# Shortcuts for the commands in CONTRIBUTING.md, shared word for word by the mort-sh omp extensions. The package
# directory comes from .config/release.json, as in CI.
PKG := $(shell jq -r .packageDir .config/release.json 2>/dev/null)
ifeq ($(PKG),)
$(error could not read packageDir from .config/release.json; is jq installed?)
endif
VERSION ?= patch
COMMIT ?= HEAD

.DEFAULT_GOAL := help
.PHONY: help setup build test all ci ci-conventions ci-gate ci-integration ship deploy

help: ## List the targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z-]+:.*## / {printf "  make %-15s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

setup: ## Install dependencies from the lockfile (bun ci) and switch on the git hooks in .githooks
	cd "$(PKG)" && bun ci
	@sh scripts/setup-hooks.sh

build: ## Typecheck (there is no build step: omp loads the TypeScript sources)
	cd "$(PKG)" && node_modules/.bin/tsc --noEmit

test: ## Run the tests
	cd "$(PKG)" && bun run test
ifneq ($(PKG),.)
	bun test ./scripts/
endif

all: ## Run the release gate on the working tree (bun scripts/release.ts check)
	bun scripts/release.ts check

ci: ## Run every CI job here, on a clean copy of the last commit (QUICK=1 leaves out the omp integration)
	@sh scripts/ci.sh "$(COMMIT)" ci-conventions ci-gate $(if $(QUICK),,ci-integration)

# One target per CI job. The release workflow runs the last two.
ci-conventions: ## CI job: the commit subjects, and a pull request's title, are Conventional Commits
	@sh scripts/check-commits.sh

ci-gate: ## CI job: install from the lockfile, then the release gate
	cd "$(PKG)" && bun ci
	bun scripts/release.ts check

ci-integration: ## CI job: real omp sessions, in Docker with the newest omp (or OMP=<version>), else the omp here
	@if docker info > /dev/null 2>&1; then bun scripts/omp-integration.ts --docker --omp "$(or $(OMP),latest)"; \
	else echo "Docker is not running, so this tests the omp installed here"; bun scripts/omp-integration.ts; fi

ship: ## Run every CI job on a pull request merged with main, then merge it (PR=12; DRY=1 stops before the merge)
	@DRY="$(DRY)" FORK="$(FORK)" sh scripts/ship.sh "$(PR)"

deploy: ## Open the release pull request; merging it releases (VERSION=patch|minor|major|x.y.z, default patch)
	bun scripts/release.ts prepare $(VERSION)
