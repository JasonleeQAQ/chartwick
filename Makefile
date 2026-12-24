BIN := bin/chartwick
DIST := dist
VERSION ?= 0.4.0
LISTEN ?= 127.0.0.1:8787
DATA ?= ./data
SEED ?= ./seed
CA_CERTS ?= /etc/ssl/certs/ca-certificates.crt

# Everything: make. To try it: make run, then http://127.0.0.1:8787
.PHONY: all build web-deps web ind-dist server fixture no-fixture dist test run clean

all: build

web-deps:
	@if [ ! -d web/node_modules ]; then \
		cd web && npm ci --no-audit --no-fund || npm install --no-audit --no-fund; \
	fi

web: web-deps
	cd web && npm run build
	rm -rf server/web-dist
	cp -R web/dist server/web-dist
	@bad=$$(find server/web-dist -mindepth 1 \( -name '*.map' -o -name '.*' \)); \
	if [ -n "$$bad" ]; then \
		echo "ERROR: forbidden files (.map or dotfiles) in server/web-dist:" >&2; \
		echo "$$bad" >&2; \
		exit 1; \
	fi

ind-dist:
	mkdir -p server/ind-dist/upstream server/ind-dist/seed-data
	rm -f server/ind-dist/upstream/*.pine server/ind-dist/seed-data/*
	cp upstream/work/indicators/*.pine server/ind-dist/upstream/
	cp seed/watchlist.txt seed/symbol_map.json server/ind-dist/seed-data/

# The offline provider of the tests must never be in what is deployed.
no-fixture:
	@if cd server && go list -deps -tags embedweb ./cmd/chartwick | grep -q '^chartwick/internal/fixture$$'; then \
		echo "ERROR: chartwick links internal/fixture" >&2; exit 1; \
	fi

# The same server on made-up markets, for browser tests: see docs/API.md.
fixture: ind-dist
	mkdir -p bin
	cd server && CGO_ENABLED=0 go build $(if $(wildcard server/web-dist/index.html),-tags embedweb) -o ../bin/chartwick-fixture ./cmd/chartwick-fixture

server: ind-dist no-fixture
	mkdir -p bin
	cd server && CGO_ENABLED=0 go build -tags embedweb -trimpath \
		-ldflags "-s -w -X main.version=$(VERSION)" \
		-o ../$(BIN) ./cmd/chartwick

build: web server

dist: web ind-dist no-fixture
	rm -rf $(DIST)
	mkdir -p $(DIST)
	cd server && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build -tags embedweb -trimpath \
		-ldflags "-s -w -X main.version=$(VERSION)" \
		-o ../$(DIST)/chartwick ./cmd/chartwick
	cp $(CA_CERTS) $(DIST)/ca-certificates.crt
	cp deploy/Dockerfile deploy/docker-compose.yml deploy/Caddyfile \
		deploy/.env.example deploy/README.md $(DIST)/
	cp deploy/chartwick.sh $(DIST)/chartwick.sh
	chmod 0755 $(DIST)/chartwick.sh

test: web-deps
	cd upstream/work && CGO_ENABLED=0 go test ./pine ./lang ./market
	cd server && CGO_ENABLED=0 go test -v ./...
	cd web && npm run typecheck && npm test

run: build
	./$(BIN) -dev -listen $(LISTEN) -data $(DATA) -seed $(SEED)

clean:
	rm -rf bin $(DIST) server/web-dist server/ind-dist web/dist
