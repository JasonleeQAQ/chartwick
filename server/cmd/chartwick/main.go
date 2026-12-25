// Command chartwick runs the single-binary Chartwick server.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata" // exchange time zones on minimal Linux containers

	"chartwick"
	"chartwick/internal/alerts"
	"chartwick/internal/app"
	"chartwick/internal/auth"
	"chartwick/internal/derivs"
	"chartwick/internal/extras"
	"chartwick/internal/mail"
	"chartwick/internal/provider"
	"chartwick/internal/state"
)

var version = chartwick.Version()

func main() {
	showVersion := flag.Bool("version", false, "print version and exit")
	healthcheck := flag.Bool("healthcheck", false, "probe local /api/health and exit 0 if healthy")
	resetAuth := flag.Bool("reset-auth", false, "remove password, sessions, and known-device secrets, write a new setup code, and exit")
	secondOff := flag.Bool("second-factor-off", false, "turn the two-step sign-in off (password and sessions stay), and exit")
	devMode := flag.Bool("dev", envBool("CHARTWICK_DEV", false), "development mode (disables Secure cookie default for local HTTP)")
	listen := flag.String("listen", envOr("CHARTWICK_LISTEN", "127.0.0.1:8787"), "address to listen on")
	dataDir := flag.String("data", envOr("CHARTWICK_DATA", "./data"), "runtime data directory")
	seedDir := flag.String("seed", envOr("CHARTWICK_SEED", "./seed"), "seed data directory for first-run watchlist and alerts")
	extrasDir := flag.String("extras", envOr("CHARTWICK_EXTRAS", ""), "folder of things added to this installation, only read; see docs/EXTRAS.md")
	secureCookies := flag.Bool("secure-cookies", true, "set Secure flag and __Host- prefix on cookies (default on unless -dev)")
	fetchLogos := flag.Bool("logos", envBool("CHARTWICK_LOGOS", true), "fetch the logos of shares and funds (DuckDuckGo's icon service, Wikimedia Commons)")
	indexRanges := flag.Bool("index-ranges", envBool("CHARTWICK_INDEX_RANGES", true), "put the prices seen every few seconds into the minutes of indices, whose sources have one price a minute (off: their bars stay as they come; needs a restart)")
	logOpenings := flag.Bool("log-openings", envBool("CHARTWICK_LOG_OPENINGS", false), "write to the log what the sources tell of the watchlists' indices in the first quarter of an hour of a session (with -keep-minutes and -index-ranges)")
	defiLlama := flag.Bool("defillama", false, "ask DefiLlama for fees, revenue and value locked of coins; read its terms first (or CHARTWICK_DEFILLAMA)")
	coinMetrics := flag.Bool("coin-metrics", false, "ask Coin Metrics for on-chain figures of coins, for non-commercial use (or CHARTWICK_COIN_METRICS)")
	papers := flag.Bool("news", false, "ask Google News, CoinDesk, Cointelegraph and FXStreet for the news page, alerts on news and the headlines of a symbol; read docs/DATA-SOURCES.md first (or CHARTWICK_NEWS)")
	keepMinutes := flag.Bool("keep-minutes", false, "fetch the one-minute bars of the watchlists once a day and keep them (or CHARTWICK_KEEP_MINUTES)")
	secContact := flag.String("sec-contact", "", "an address the SEC may write to about this server's requests (or CHARTWICK_SEC_CONTACT); www.sec.gov alone is told. Without it there are no segments of companies")
	trustedProxy := flag.String("trusted-proxy", envOr("CHARTWICK_TRUSTED_PROXY", ""), "comma-separated trusted proxy IPs or CIDRs for X-Forwarded-For")
	trustXRealIP := flag.Bool("trust-x-real-ip", envBool("CHARTWICK_TRUST_X_REAL_IP", false), "honor X-Real-IP fallback from trusted proxies")
	publicOrigin := flag.String("public-origin", envOr("CHARTWICK_PUBLIC_ORIGIN", ""), "comma-separated allowed origins (e.g. https://chart.example.com)")
	instance := flag.String("instance", envOr("CHARTWICK_INSTANCE", ""), "a short name (a-z, 0-9) for a second installation under the host name of another one: browsers share cookies between the ports of a host, so it gets cookies of its own")
	silent := flag.Bool("silent", false, "send nothing: alerts are judged and listed, but there is no push, no webhook and no e-mail (or CHARTWICK_SILENT)")
	checkMigration := flag.String("check-migration", "", "try the migration of state and alerts on a copy of this data directory, print counts, and exit (changes nothing)")
	flag.Parse()

	if *showVersion {
		fmt.Printf("chartwick %s\n", version)
		return
	}

	if *healthcheck {
		if err := runHealthcheck(*listen); err != nil {
			fmt.Fprintf(os.Stderr, "healthcheck failed: %v\n", err)
			os.Exit(1)
		}
		return
	}

	if *resetAuth {
		code, codePath, err := auth.Reset(*dataDir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "reset-auth failed: %v\n", err)
			os.Exit(1)
		}
		fmt.Printf("Auth reset complete.\nSetup code: %s\nSaved to:   %s (mode 0600)\n", code, codePath)
		return
	}

	if *secondOff {
		was, err := auth.SecondOff(*dataDir)
		if err != nil {
			fmt.Fprintf(os.Stderr, "second-factor-off failed: %v\n", err)
			os.Exit(1)
		}
		if was {
			fmt.Println("Two-step sign-in is off. The password is enough again once the server has started anew.")
		} else {
			fmt.Println("Two-step sign-in was off already.")
		}
		return
	}

	if *checkMigration != "" {
		mapper, failed := app.LoadMapper(*seedDir), false
		for _, check := range []func(io.Writer, string, *provider.Mapper) (bool, error){state.CheckMigration, alerts.CheckMigration} {
			ok, err := check(os.Stdout, *checkMigration, mapper)
			if err != nil {
				fmt.Fprintf(os.Stderr, "check-migration failed: %v\n", err)
			}
			failed = failed || !ok
		}
		if failed {
			os.Exit(1)
		}
		fmt.Println("check-migration: OK")
		return
	}

	// A setting that is there and not understood must not be taken for "send".
	if on, ok := envSwitch("CHARTWICK_SILENT"); !ok {
		log.Fatal("fatal CHARTWICK_SILENT must be true or false")
	} else if on {
		*silent = true
	}

	// Determine effective -secure-cookies:
	// explicit CLI flag > CHARTWICK_SECURE_COOKIES env > (!*devMode).
	secureFlagSet := false
	contact := os.Getenv("CHARTWICK_SEC_CONTACT") // no default of the flag, which -help would print
	flag.Visit(func(f *flag.Flag) {
		if f.Name == "secure-cookies" {
			secureFlagSet = true
		}
		if f.Name == "sec-contact" {
			contact = *secContact
		}
	})
	effectiveSecure := *secureCookies
	if !secureFlagSet {
		if _, hasEnv := os.LookupEnv("CHARTWICK_SECURE_COOKIES"); hasEnv {
			effectiveSecure = envBool("CHARTWICK_SECURE_COOKIES", !*devMode)
		} else {
			effectiveSecure = !*devMode
		}
	}

	// Sensible GC defaults for a small server (leaving headroom for OS cache & proxy),
	// while still honoring explicit GOMEMLIMIT / GOGC environment overrides.
	if os.Getenv("GOMEMLIMIT") == "" {
		debug.SetMemoryLimit(512 << 20) // 512 MiB
	}
	if os.Getenv("GOGC") == "" {
		debug.SetGCPercent(50)
	}

	log.SetOutput(os.Stdout)
	log.SetFlags(log.Ldate | log.Ltime | log.LUTC)

	var proxies []string
	if strings.TrimSpace(*trustedProxy) != "" {
		proxies = []string{*trustedProxy}
	}
	var origins []string
	if strings.TrimSpace(*publicOrigin) != "" {
		origins = []string{*publicOrigin}
	}

	added, err := extras.Open(*extrasDir)
	if err != nil {
		log.Print(err)
	}

	a, err := app.New(app.Options{
		CollectMinutes: *keepMinutes || envBool("CHARTWICK_KEEP_MINUTES", false),
		DataDir:        *dataDir,
		SeedDir:        *seedDir,
		Provider:       func(cacheDir string) provider.Provider { return provider.NewUpstream(cacheDir) },
		Auth: auth.Config{
			SecureCookies:  effectiveSecure,
			TrustedProxies: proxies,
			TrustXRealIP:   *trustXRealIP,
			PublicOrigins:  origins,
			Instance:       strings.TrimSpace(*instance),
		},
		WebFS:       chartwick.WebFS(),
		Derivs:      derivs.New(),
		NoLogos:     !*fetchLogos,
		NoRanges:    !*indexRanges,
		LogOpenings: *logOpenings,
		SECContact:  contact,
		Extras:      added,
		Mail: mail.Config{Settings: mail.Settings{ // the environment alone: a password is not for a command line
			Server: os.Getenv("CHARTWICK_SMTP_SERVER"), User: os.Getenv("CHARTWICK_SMTP_USER"), Password: os.Getenv("CHARTWICK_SMTP_PASSWORD"),
			From: os.Getenv("CHARTWICK_SMTP_FROM"), To: os.Getenv("CHARTWICK_SMTP_TO"),
		}},
		DefiLlama:   *defiLlama || envBool("CHARTWICK_DEFILLAMA", false),
		Silent:      *silent,
		CoinMetrics: *coinMetrics || envBool("CHARTWICK_COIN_METRICS", false),
		Papers:      *papers || envBool("CHARTWICK_NEWS", false),
	})
	if err != nil {
		log.Fatalf("fatal %v", err)
	}
	httpSrv := app.HTTPServer(a.Handler)
	httpSrv.Addr = *listen

	go func() {
		log.Printf("listening addr=http://%s version=%s data=%s dev=%v secure-cookies=%v trusted-proxy=%q public-origin=%q instance=%q",
			*listen, version, *dataDir, *devMode, effectiveSecure, *trustedProxy, *publicOrigin, *instance)
		if err := httpSrv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("fatal listen err=%v", err)
		}
	}()

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	sig := <-sigCh
	log.Printf("shutdown start signal=%s", sig)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpSrv.Shutdown(ctx)
	a.Close()
	log.Printf("shutdown complete")
}

func runHealthcheck(listenAddr string) error {
	host, port, err := net.SplitHostPort(listenAddr)
	if err != nil {
		return fmt.Errorf("invalid listen addr %q: %w", listenAddr, err)
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		host = "127.0.0.1"
	}
	u := "http://" + net.JoinHostPort(host, port) + "/api/health"
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(u)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), `"ok":true`) {
		return fmt.Errorf("status=%d body=%q", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envBool(key string, def bool) bool {
	if on, ok := envSwitch(key); ok && strings.TrimSpace(os.Getenv(key)) != "" {
		return on
	}
	return def
}

// envSwitch is off for a setting that is not there, and not ok for one that
// cannot be understood.
func envSwitch(key string) (on, ok bool) {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(key))) {
	case "1", "true", "yes", "on":
		return true, true
	case "0", "false", "no", "off", "":
		return false, true
	}
	return false, false
}
