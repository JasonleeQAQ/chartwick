// Command chartwick-fixture is the Chartwick server on made-up markets, for
// browser tests and front-end work: no network, the same bars on every run.
package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/pprof"
	"syscall"
	"time"

	"chartwick"
	"chartwick/internal/app"
	"chartwick/internal/auth"
	"chartwick/internal/extras"
	"chartwick/internal/fixture"
	"chartwick/internal/mail"
	"chartwick/internal/mail/mailtest"
	"chartwick/internal/provider"
)

func main() {
	listen := flag.String("listen", "127.0.0.1:0", "listen address, port 0 for a free one")
	dataDir := flag.String("data", "", "data directory (required); the setup code is in its file setup-code")
	seedDir := flag.String("seed", "", "seed directory, empty for the embedded seed")
	extrasDir := flag.String("extras", "", "folder of extras, as that of chartwick; empty for none")
	now := flag.Int64("now", fixture.DefaultNow.Unix(), "where the market clock begins, Unix seconds")
	tick := flag.Duration("tick", time.Second, "real time between ticks, each a second on the market clock; 0 stops it")
	paperEvery := flag.Duration("paper-every", 0, "real time between two looks at the bars and dividends of paper accounts; 0 for a minute")
	web := flag.String("web", "", "serve this built front end instead of the embedded one")
	contact := flag.String("sec-contact", "fixture", "as that of chartwick: empty for a server without segments")
	withMail := flag.Bool("mail", false, "with a mail server set, which keeps what it gets")
	tied := flag.Bool("tied", false, "end when standard input closes, as it does when the program that started this one is gone")
	instance := flag.String("instance", "", "as that of chartwick: cookies of its own beside another server on this host")
	silent := flag.Bool("silent", false, "as that of chartwick: nothing is sent")
	flag.Parse()
	log.SetFlags(log.LstdFlags)
	if *dataDir == "" {
		log.Fatal("-data is required")
	}

	var webFS fs.FS = chartwick.WebFS()
	if *web != "" {
		if _, err := os.Stat(filepath.Join(*web, "index.html")); err != nil {
			log.Fatalf("-web: %v", err)
		}
		webFS = os.DirFS(*web)
	}
	hooks, err := listenHooks()
	if err != nil {
		log.Fatal(err)
	}
	defer hooks.close()
	pushes, err := listenPush()
	if err != nil {
		log.Fatal(err)
	}
	defer pushes.close()
	mails, err := mailtest.New()
	if err != nil {
		log.Fatal(err)
	}
	defer mails.Close()
	var mailing mail.Config
	if *withMail {
		mailing = mails.Config()
	}
	added, err := extras.Open(*extrasDir)
	if err != nil {
		log.Print(err)
	}
	prov := fixture.New(time.Unix(*now, 0), *tick)
	desk := &fixture.NewsDesk{P: prov}
	a, err := app.New(app.Options{
		DataDir:      *dataDir,
		SeedDir:      *seedDir,
		Provider:     func(string) provider.Provider { return prov },
		Events:       fixture.EventSource{P: prov, Desk: desk},
		Company:      fixture.CompanySource{P: prov, Desk: desk, NoReports: *contact == ""},
		Logos:        &fixture.LogoSource{},
		Extras:       added,
		Economy:      fixture.MacroSource{P: prov},
		Markets:      fixture.StockSource{P: prov},
		Coins:        fixture.StockSource{P: prov},
		Pools:        fixture.StockSource{P: prov},
		News:         desk,
		Abroad:       fixture.StockSource{P: prov},
		Calendar:     fixture.CalendarSource{P: prov},
		Yields:       fixture.CalendarSource{P: prov}.Yields,
		World:        fixture.WorldSource{P: prov},
		Options:      fixture.OptionSource{P: prov},
		OldRates:     fixture.OldRates,
		MarketsPause: -1,
		PaperEvery:   *paperEvery,
		Auth:         auth.Config{SecureCookies: false, Instance: *instance},
		WebFS:        webFS,
		Now:          prov.Now,
		Derivs:       fixture.Derivs{},
		Webhooks:     hooks.config(),
		Push:         pushes.config(),
		Mail:         mailing,
		Silent:       *silent,
	})
	if err != nil {
		log.Fatal(err)
	}
	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		log.Fatal(err)
	}
	srv := app.HTTPServer(control(a.Handler, prov, desk, hooks, pushes, mails))
	// What every request waits for, when a browser test finds one that hangs
	stacks := make(chan os.Signal, 1)
	signal.Notify(stacks, syscall.SIGUSR1)
	go func() {
		for range stacks {
			_ = pprof.Lookup("goroutine").WriteTo(os.Stderr, 2)
		}
	}()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *tied {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			stop()
		}()
	}
	go func() {
		<-ctx.Done()
		_ = srv.Close()
	}()
	fmt.Printf("LISTENING http://%s\n", ln.Addr())
	_ = srv.Serve(ln)
	a.Close()
}
