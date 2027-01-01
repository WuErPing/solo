BINS    := solo solo-relay solo-cli solo-usage solo-supervisor
OUTPUT  := output
APP_DIR := app
RELAY_NODEJS_DIR := relay-nodejs
DAEMON_PORT := 17612
APP_PORT := 19000
# Production relay endpoint (policy: domain + 443, never raw IP:8081).
# Override for local experiments: make use-solo-relay SOLO_RELAY_ENDPOINT=host:port
SOLO_RELAY_ENDPOINT ?= solo.up2ai.top:443

GO_MODULES := protocol cli daemon relay-go supervisor usage
GO_TEST_FLAGS := -short -v -race -count=1 -timeout=10m -tags external_api

# Version injection: release builds use git tag, dev builds use {tag}-dev-{datetime}
GIT_TAG := $(shell git describe --tags --abbrev=0 2>/dev/null || echo "v0.0.0")
GIT_DIRTY := $(shell git diff --quiet 2>/dev/null && echo "" || echo "-dirty")
# Simply-expanded on purpose: one timestamp per make invocation, so the
# ldflags-embedded version and the versions-dir filename (make restart) match.
ifeq ($(origin VERSION), undefined)
VERSION := $(GIT_TAG)-dev-$(shell date +%Y%m%d%H%M%S)$(GIT_DIRTY)
endif
GO_LDFLAGS := -X github.com/WuErPing/solo/daemon/internal/config.Version=$(VERSION)
CLI_GO_LDFLAGS := -X github.com/WuErPing/solo/cli/internal/config.Version=$(VERSION)

.PHONY: all darwin linux clean dev dev-web dev-daemon run-daemon stop stop-all restart ci test test-go test-app typecheck lint check-schema-duplication check-arch-boundaries $(BINS)

all: darwin linux

darwin: solo solo-relay solo-cli solo-usage solo-supervisor

linux: solo-linux-amd64 solo-relay-linux-amd64 solo-cli-linux-amd64 solo-supervisor-linux-amd64

solo:
	GOOS=darwin GOARCH=arm64 go build -ldflags "$(GO_LDFLAGS)" -o $(OUTPUT)/darwin/$@ ./daemon

solo-relay:
	GOOS=darwin GOARCH=arm64 go build -ldflags "$(GO_LDFLAGS)" -o $(OUTPUT)/darwin/$@ ./relay-go/cmd/relay

solo-cli:
	GOOS=darwin GOARCH=arm64 go build -ldflags "$(CLI_GO_LDFLAGS)" -o $(OUTPUT)/darwin/$@ ./cli

solo-usage:
	GOOS=darwin GOARCH=arm64 go build -o $(OUTPUT)/darwin/$@ ./usage

solo-supervisor:
	GOOS=darwin GOARCH=arm64 go build -o $(OUTPUT)/darwin/$@ ./supervisor

solo-linux-amd64:
	GOOS=linux GOARCH=amd64 go build -ldflags "$(GO_LDFLAGS)" -o $(OUTPUT)/linux/solo ./daemon

solo-relay-linux-amd64:
	GOOS=linux GOARCH=amd64 go build -ldflags "$(GO_LDFLAGS)" -o $(OUTPUT)/linux/solo-relay ./relay-go/cmd/relay

solo-supervisor-linux-amd64:
	GOOS=linux GOARCH=amd64 go build -o $(OUTPUT)/linux/solo-supervisor ./supervisor

# Node.js relay (self-hosted, from Solo)
solo-relay-nodejs:
	cd $(RELAY_NODEJS_DIR) && npm ci --ignore-scripts && npm run build:nodejs

solo-relay-nodejs-docker:
	docker build -t solo-relay:latest $(RELAY_NODEJS_DIR)

solo-cli-linux-amd64:
	GOOS=linux GOARCH=amd64 go build -ldflags "$(CLI_GO_LDFLAGS)" -o $(OUTPUT)/linux/solo-cli ./cli

# Development targets

dev-web:
	@echo "Starting Expo web dev server on port $(APP_PORT)..."
	cd $(APP_DIR) && npx expo start --web --port $(APP_PORT)

dev-web-relay:
	@echo "Starting Expo web dev server (relay mode via $(SOLO_RELAY_ENDPOINT)) on port $(APP_PORT)..."
	cd $(APP_DIR) && \
	EXPO_PUBLIC_RELAY_ENDPOINT=$(SOLO_RELAY_ENDPOINT) \
	EXPO_PUBLIC_RELAY_SERVER_ID=75df32ee \
	EXPO_PUBLIC_RELAY_PUBLIC_KEY=LbDipkESA0+8Mzs57k0EnIW8wvFLaZ95MxhOHEqWNXs= \
	npx expo start --web --port $(APP_PORT)

dev-daemon:
	@echo "Starting solo daemon on port $(DAEMON_PORT)..."
	$(OUTPUT)/darwin/solo

run-daemon: solo
	@echo "Starting solo daemon in background on port $(DAEMON_PORT)..."
	$(OUTPUT)/darwin/solo > /tmp/solo-daemon.log 2>&1 &
	@echo "Daemon started, logs at /tmp/solo-daemon.log"

dev: stop solo
	@echo "Starting solo daemon + Expo web dev server..."
	$(OUTPUT)/darwin/solo > /tmp/solo-daemon.log 2>&1 &
	@echo "Daemon PID: $$!"
	@sleep 2
	cd $(APP_DIR) && EXPO_PUBLIC_LOCAL_DAEMON=localhost:$(DAEMON_PORT) npx expo start --web --port $(APP_PORT)

stop:
	@echo "Stopping dev processes..."
	-pkill -f "expo start --web" 2>/dev/null || true
	-pkill -f "output/darwin/solo$$" 2>/dev/null || true
	@sleep 1
	-pkill -9 -f "output/darwin/solo$$" 2>/dev/null || true
	@echo "Done."

stop-all:
	@echo "Deleting all agent sessions..."
	$(OUTPUT)/darwin/solo-cli delete --all

restart: darwin
	@echo "Restarting solo daemon (supervised)..."
	@mkdir -p $(HOME)/.solo/versions
	@cp $(OUTPUT)/darwin/solo $(HOME)/.solo/versions/solo-$(VERSION)
	@chmod +x $(HOME)/.solo/versions/solo-$(VERSION)
	@printf '%s\n' "solo-$(VERSION)" > $(HOME)/.solo/versions/current
	-pkill -f "output/darwin/solo-supervisor" 2>/dev/null || true
	-pkill -f "output/darwin/solo$$" 2>/dev/null || true
	-pkill -f "^$(HOME)/.solo/versions/solo-[^[:space:]]+$$" 2>/dev/null || true
	@sleep 1
	-pkill -9 -f "output/darwin/solo-supervisor" 2>/dev/null || true
	-pkill -9 -f "output/darwin/solo$$" 2>/dev/null || true
	-pkill -9 -f "^$(HOME)/.solo/versions/solo-[^[:space:]]+$$" 2>/dev/null || true
	@sleep 1
	@$(OUTPUT)/darwin/solo-supervisor > /tmp/solo-supervisor.log 2>&1 & \
	echo "Supervisor started (PID: $$!), running solo-$(VERSION); daemon logs at $(HOME)/.solo/logs/daemon.log"

# CI targets (mirror GitHub Actions)

ci: lint test typecheck

.PHONY: perf-check
perf-check:
	bash scripts/tmux-performance.sh

lint: check-schema-duplication check-arch-boundaries
	@printf '%s\n' \
		'cd packages/highlight && npx eslint src/' \
		'cd app-bridge && npx eslint src/' \
		'cd $(APP_DIR) && npx expo lint --max-warnings 0' \
	| xargs -P0 -I{} sh -c '{}'
	@echo "=== All lint passed ==="

check-schema-duplication:
	@bash scripts/check-schema-duplication.sh

check-arch-boundaries:
	@bash scripts/check-arch-boundaries.sh

test: test-go test-app

test-go:
	@printf '%s\n' $(GO_MODULES) | xargs -P0 -I{} sh -c \
		'echo "=== Testing go/{} ===" && (cd {} && go test $(GO_TEST_FLAGS) -coverprofile=coverage.out ./...)'
	@echo "=== All Go tests passed ==="

test-app: build-workspace-deps
	@echo "=== Testing packages/highlight ==="
	cd packages/highlight && npm test
	@echo "=== Testing app (unit) ==="
	cd $(APP_DIR) && npm run test -- --coverage --project=unit
	@echo "=== Testing app-bridge ==="
	cd app-bridge && npm test -- --coverage
	@echo "=== All app tests passed ==="

build-workspace-deps:
	@echo "=== Building workspace dependencies ==="
	cd $(APP_DIR) && npm run build:workspace-deps
	@echo "=== Workspace dependencies built ==="

generate-ts-schemas:
	@echo "=== Generating TypeScript Zod schemas from Go structs ==="
	cd app-bridge && npm run generate:schemas
	@echo "=== TypeScript schemas generated ==="

typecheck: build-workspace-deps generate-ts-schemas
	@printf '%s\n' \
		'cd packages/highlight && npx tsc --noEmit' \
		'cd $(APP_DIR) && npx tsc --noEmit' \
		'cd app-bridge && npx tsc --noEmit' \
	| xargs -P0 -I{} sh -c '{}'
	@echo "=== All typecheck passed ==="

clean:
	rm -rf $(OUTPUT)/*

# Relay deployment targets

SOLO_RELAY_HOST ?= tencent_gz_6
SOLO_RELAY_PORT ?= 8081

deploy-solo-relay: solo-relay-linux-amd64
	@echo "Deploying solo relay to $(SOLO_RELAY_HOST)..."
	scp $(OUTPUT)/linux/solo-relay $(SOLO_RELAY_HOST):/opt/solo-relay/solo-relay.new
	ssh $(SOLO_RELAY_HOST) 'set -e; cd /opt/solo-relay; chmod 0755 solo-relay.new; if test -f solo-relay; then cp solo-relay solo-relay.prev; fi; mv -f solo-relay.new solo-relay; sudo systemctl restart solo-relay'
	@echo "Solo relay deployed and restarted on port $(SOLO_RELAY_PORT)"

# Relay selection targets for solo daemon

use-solo-relay:
	@echo "Configuring daemon to use solo relay ($(SOLO_RELAY_ENDPOINT))..."
	@mkdir -p ~/.solo
	@if [ -f ~/.solo/config.json ]; then \
		cat ~/.solo/config.json | python3 -c "\
import json, sys; \
config = json.load(sys.stdin); \
config.setdefault('daemon', {}).setdefault('relay', {}); \
config['daemon']['relay']['enabled'] = True; \
config['daemon']['relay']['endpoint'] = '$(SOLO_RELAY_ENDPOINT)'; \
config['daemon']['relay']['publicEndpoint'] = '$(SOLO_RELAY_ENDPOINT)'; \
json.dump(config, sys.stdout, indent=2)" > ~/.solo/config.json.tmp && mv ~/.solo/config.json.tmp ~/.solo/config.json; \
	else \
		echo '{"daemon":{"relay":{"enabled":true,"endpoint":"$(SOLO_RELAY_ENDPOINT)","publicEndpoint":"$(SOLO_RELAY_ENDPOINT)"}}}' > ~/.solo/config.json; \
	fi
	@echo "Done. Restart daemon to apply: make restart"

relay-status:
	@echo "=== Solo Relay Status ==="
	ssh $(SOLO_RELAY_HOST) "sudo systemctl status solo-relay --no-pager | head -10"
	@echo ""
	@echo "=== Current Daemon Config ==="
	@cat ~/.solo/config.json 2>/dev/null || echo "No config found"
