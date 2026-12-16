# Shortcuts for the commands in CONTRIBUTING.md, shared word for word by the mort-sh omp extensions. The package
# directory comes from .config/release.json, as in CI.
PKG := $(shell jq -r .packageDir .config/release.json 2>/dev/null)
ifeq ($(PKG),)
$(error could not read packageDir from .config/release.json; is jq installed?)
endif
VERSION ?= patch

.DEFAULT_GOAL := help
.PHONY: help setup build test all deploy

help: ## List the targets
	@awk 'BEGIN {FS = ":.*## "} /^[a-z]+:.*## / {printf "  make %-7s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

setup: ## Install dependencies from the lockfile (bun ci, as CI does)
	cd "$(PKG)" && bun ci

build: ## Typecheck (there is no build step: omp loads the TypeScript sources)
	cd "$(PKG)" && node_modules/.bin/tsc --noEmit

test: ## Run the tests
	cd "$(PKG)" && bun run test
ifneq ($(PKG),.)
	bun test ./scripts/
endif

all: ## Run the release gate CI runs (bun scripts/release.ts check)
	bun scripts/release.ts check

deploy: ## Open the release pull request; merging it releases (VERSION=patch|minor|major|x.y.z, default patch)
	bun scripts/release.ts prepare $(VERSION)
