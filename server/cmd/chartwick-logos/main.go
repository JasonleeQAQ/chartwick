// Command chartwick-logos fetches the logos of a list of symbols the way the
// server does, for a look at all of them: a picture for each, table.tsv with
// where it is from, and sheet.png with them at the size of a list on dark and
// on light.
package main

import (
	"bytes"
	"context"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"log"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	xdraw "golang.org/x/image/draw"

	"chartwick/internal/company"
	"chartwick/internal/logos"
	"chartwick/internal/markets"
)

func main() {
	list := flag.String("symbols", "", "codes of US shares and funds, or others with their exchange (HKEX:00700), separated by commas or spaces")
	out := flag.String("out", "", "folder for the pictures; what is fetched is kept in it")
	flag.Parse()
	symbols := strings.FieldsFunc(strings.ToUpper(*list), func(r rune) bool { return r == ',' || r == ' ' || r == '\n' })
	for i, s := range symbols {
		if !strings.Contains(s, ":") {
			symbols[i] = "US:" + s
		}
	}
	if *out == "" || len(symbols) == 0 {
		flag.Usage()
		os.Exit(2)
	}
	if err := run(symbols, *out); err != nil {
		log.Fatal(err)
	}
}

func run(symbols []string, out string) error {
	cache := filepath.Join(out, "cache")
	if err := os.MkdirAll(cache, 0o700); err != nil {
		return err
	}
	web := markets.NewWeb(cache)
	table, err := markets.Open(markets.Config{Source: web, Dir: filepath.Join(cache, "markets")})
	if err != nil {
		return err
	}
	defer table.Close()
	funds, err := markets.Open(markets.Config{Source: web, Stocks: table, Dir: filepath.Join(cache, "markets")})
	if err != nil {
		return err
	}
	defer funds.Close()
	companies, err := company.New(company.NewWeb(), filepath.Join(cache, "company"), nil)
	if err != nil {
		return err
	}
	names := logos.Names(table.Name, funds.Name)
	s, err := logos.Open(logos.Config{Dir: filepath.Join(cache, "logos"), Name: names, Website: companies.Website})
	if err != nil {
		return err
	}
	defer s.Close()

	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(len(symbols))*5*time.Second+time.Minute)
	defer cancel()
	answers := make([]logos.Answer, len(symbols))
	var wg sync.WaitGroup
	for i, code := range symbols {
		wg.Go(func() { answers[i] = s.Logo(ctx, code) })
	}
	wg.Wait()

	var rows strings.Builder
	rows.WriteString("symbol\tcompany\tstate\tsource\n")
	pictures := make([]image.Image, len(symbols))
	for i, a := range answers {
		name := ""
		if strings.HasPrefix(symbols[i], "US:") {
			name, _, _ = names(symbols[i])
		}
		fmt.Fprintf(&rows, "%s\t%s\t%s\t%s\n", symbols[i], name, [...]string{"later", "none", "found"}[a.State], strings.Join(s.Tried(symbols[i]), " | "))
		if a.State != logos.Found {
			continue
		}
		if err := os.WriteFile(filepath.Join(out, strings.NewReplacer("US:", "", ":", "_", "/", "_").Replace(symbols[i])+".png"), a.PNG, 0o600); err != nil {
			return err
		}
		if pictures[i], err = png.Decode(bytes.NewReader(a.PNG)); err != nil {
			return err
		}
	}
	if err := os.WriteFile(filepath.Join(out, "table.tsv"), []byte(rows.String()), 0o600); err != nil {
		return err
	}
	fmt.Print(rows.String())
	var buf bytes.Buffer
	if err := png.Encode(&buf, sheet(pictures)); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(out, "sheet.png"), buf.Bytes(), 0o600)
}

// sheet has ten in a row, in the order of the list: each at 72 pixels, then at
// 20 on dark and on light.
func sheet(list []image.Image) image.Image {
	const wide, high, big, small = 112, 116, 72, 20
	all := image.NewNRGBA(image.Rect(0, 0, 10*wide, (len(list)+9)/10*high))
	draw.Draw(all, all.Rect, image.NewUniform(color.Gray{128}), image.Point{}, draw.Src)
	for i, p := range list {
		x, y := i%10*wide, i/10*high
		dark, light := image.Rect(x+6, y+84, x+54, y+112), image.Rect(x+58, y+84, x+106, y+112)
		draw.Draw(all, dark, image.NewUniform(color.NRGBA{19, 23, 34, 255}), image.Point{}, draw.Src)
		draw.Draw(all, light, image.White, image.Point{}, draw.Src)
		if p == nil {
			continue
		}
		circle(all, p, x+20, y+6, big)
		circle(all, p, dark.Min.X+14, dark.Min.Y+4, small)
		circle(all, p, light.Min.X+14, light.Min.Y+4, small)
	}
	return all
}

func circle(on draw.Image, p image.Image, x, y, side int) {
	at := image.Rect(0, 0, side, side)
	scaled := image.NewNRGBA(at)
	xdraw.CatmullRom.Scale(scaled, at, p, p.Bounds(), xdraw.Src, nil)
	mask := image.NewAlpha(at)
	r := float64(side) / 2
	for v := range side {
		for u := range side {
			in := r - math.Hypot(float64(u)+0.5-r, float64(v)+0.5-r) + 0.5
			mask.SetAlpha(u, v, color.Alpha{uint8(255 * max(0, min(1, in)))})
		}
	}
	draw.DrawMask(on, at.Add(image.Pt(x, y)), scaled, image.Point{}, mask, image.Point{}, draw.Over)
}
