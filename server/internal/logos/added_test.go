package logos

import (
	"bytes"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"chartwick/internal/extras"
	"chartwick/internal/provider"
)

func addedOf(t *testing.T, files map[string]string) (*Added, *extras.Folder) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "logos"), 0o700); err != nil {
		t.Fatal(err)
	}
	for name, text := range files {
		if err := os.WriteFile(filepath.Join(dir, "logos", name), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	f, err := extras.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	mapper, _ := provider.LoadMapper("")
	return OpenAdded(f, mapper.Normalize), f
}

const plainSVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>`

func TestAdded(t *testing.T) {
	square := string(pngOf(t, paint(64, 64, color.NRGBA{20, 90, 200, 255}, color.White, 20)))
	a, f := addedOf(t, map[string]string{
		"BTC.svg": plainSVG, "eth.PNG": square, "US_AAPL.svg": plainSVG, "NASDAQ_MSFT.png": square, "HKEX_00700.png": square, "CME_MINI_ES1!.svg": plainSVG,
		"US_BRK-B.svg": plainSVG, "US:NVDA.svg": plainSVG, "FX_EURUSD.svg": plainSVG,
		"NYSE_AAPL.png": square, "a b.svg": plainSVG, "US_A+US_B.svg": plainSVG, "US_BAD.png": "not a picture", "US_BIG.svg": strings.Repeat(" ", maxDrawing) + plainSVG,
		"US_HEAD.png": square[:60], "readme.txt": "x", ".DS_Store.png": "x",
	})
	tags := a.Tags()
	var keys []string
	for key := range tags {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	want := []string{"BTC", "CME:ES", "ETH", "FX:EURUSD", "HKEX:00700", "US:AAPL", "US:BRK-B", "US:HEAD", "US:MSFT", "US:NVDA"}
	if !slices.Equal(keys, want) {
		t.Errorf("%q\nwant %q", keys, want)
	}
	if tags["BTC"] != tags["US:AAPL"] || tags["BTC"] == tags["ETH"] || len(tags["BTC"]) != 16 {
		t.Errorf("tags: %v", tags)
	}
	if got := a.Logo("BTC"); got.State != Found || string(got.SVG) != plainSVG || got.PNG != nil || got.Tag != tags["BTC"] {
		t.Errorf("an SVG: %+v", got)
	}
	got := a.Logo("US:MSFT")
	if got.State != Found || got.SVG != nil || got.PNG == nil {
		t.Fatalf("a PNG: %v", got.State)
	}
	if c, err := png.DecodeConfig(bytes.NewReader(got.PNG)); err != nil || c.Width != Size || c.Height != Size || string(got.PNG) == square {
		t.Errorf("not made anew: %+v %v", c, err)
	}
	// Broken inside: that shows when it is made.
	for _, key := range []string{"US:HEAD", "US:BAD", "US:NONE", "", "BTCUSDT"} {
		if got := a.Logo(key); got.State != None || got.PNG != nil || got.SVG != nil {
			t.Errorf("%q: %v", key, got.State)
		}
	}
	all := strings.Join(f.Problems(), "\n")
	for _, file := range []string{"NYSE_AAPL.png", "a b.svg", "US_A+US_B.svg", "US_BAD.png", "US_BIG.svg", "US_HEAD.png"} {
		if strings.Count(all, "logos/"+file+": ") != 1 {
			t.Errorf("%s is not among the problems once:\n%s", file, all)
		}
	}
	if len(f.Problems()) != 6 {
		t.Errorf("problems:\n%s", all)
	}
	var none *Added
	if none.Logo("BTC").State != None || len(none.Tags()) != 0 {
		t.Error("without a folder")
	}
}

func TestAFileThatBreaksItsReader(t *testing.T) {
	_, f := addedOf(t, map[string]string{"A.svg": plainSVG, "US_BAD.svg": plainSVG, "Z.svg": plainSVG})
	a := OpenAdded(f, func(string) (string, bool) { panic("out of range") })
	if tags := a.Tags(); len(tags) != 2 || tags["A"] == "" || tags["Z"] == "" {
		t.Errorf("%v", tags)
	}
	if p := f.Problems(); len(p) != 1 || p[0] != "logos/US_BAD.svg: cannot be read: out of range" {
		t.Errorf("%q", p)
	}
}

func TestDrawingsThatAreMore(t *testing.T) {
	svg := func(inner string) string {
		return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 24 24">` + inner + `</svg>`
	}
	blurred := func(by string) string {
		return svg(`<filter id="a"><feGaussianBlur stdDeviation="` + by + `"/></filter>`)
	}
	for _, good := range []string{
		plainSVG,
		"\ufeff" + plainSVG,
		`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><!-- a program --> ` + plainSVG,
		svg(`<defs><clipPath id="a"><path d="M0 0h24v24H0z"/></clipPath></defs><g clip-path="url(#a)" style="fill:url('#b')"><use xlink:href="#c"/><use href="#c"/></g>`),
		blurred("2"), blurred(" 0.5, 100 "), blurred(""),
		svg(`<style>.a{fill:#fff}</style><path class="a" d="M0 0"/><title>Curly &amp; Name</title>`),
		`<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="http://example.com/editor" x:version="1"><x:view zoom="2"/><path d="M0 0"/></svg>`,
	} {
		if err := checkDrawing([]byte(good)); err != nil {
			t.Errorf("%v: %s", err, good)
		}
	}
	for _, bad := range []string{
		"", "x", "<svg/>", "<html/>", plainSVG[:50],
		svg(`<script>alert(1)</script>`), svg(`<SCRIPT>alert(1)</SCRIPT>`), svg(`<x:script xmlns:x="http://www.w3.org/2000/svg">alert(1)</x:script>`),
		svg(`<g onload="alert(1)"/>`), svg(`<g ONCLICK="alert(1)"/>`),
		`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>`,
		svg(`<foreignObject><p/></foreignObject>`), svg(`<iframe xmlns="http://www.w3.org/1999/xhtml" src="x"/>`), svg(`<b xmlns="http://www.w3.org/1999/xhtml">x</b>`),
		svg(`<image href="https://example.com/a.png"/>`), svg(`<image href="data:image/png;base64,AAAA"/>`), svg(`<a href="#x"><path/></a>`),
		svg(`<use href="https://example.com/a.svg#b"/>`), svg(`<use xlink:href="data:image/svg+xml,x"/>`), svg(`<use xlink:href="//example.com/a.svg#b"/>`),
		svg(`<animate attributeName="href" to="javascript:alert(1)"/>`), svg(`<set attributeName="onload" to="alert(1)"/>`),
		svg(`<path fill="url(https://example.com/a)"/>`), svg(`<path style="fill:url( 'https://example.com/a' )"/>`), svg(`<path style="fill:\75rl(https://example.com/a)"/>`),
		svg(`<style>@import "https://example.com/a.css";</style>`), svg(`<style>@IMPORT 'x'</style>`), svg(`<style>@imp<!-- -->ort 'x'</style>`), svg(`<style>@imp<![CDATA[ort 'x']]></style>`), svg(`<style>&#64;import 'x'</style>`), svg(`<style>@\69mport 'x'</style>`),
		svg(`<g xml:base="https://example.com/a.svg"><use href="#b"/></g>`), svg(`<style>g{background:image-set("https://example.com/a" 1x)}</style>`),
		svg(`<style>g{background:image("http://example.com/a")}</style>`), svg(`<g style="mask-image:Image( 'http://example.com/a' )"/>`),
		svg(`<style>g{background:cross-fade("http://example.com/a", "b", 50%)}</style>`), svg(`<g style="background:-webkit-cross-fade('http://example.com/a', 'b', 50%)"/>`),
		svg(`<style>@namespace "http://www.w3.org/1999/xhtml";</style>`), svg(`<style>@NameSpace x url(#a);</style>`),
		blurred("101"), blurred("1e9"), blurred("2 1e9"), blurred("NaN"), blurred("Inf"), blurred("-1"), blurred("1 1 1"), blurred("9em"),
		svg(`<g style="filter:blur(99999px)"/>`), svg(`<g filter="drop-shadow(0 0 99999px red)"/>`),
		`<?xml-stylesheet href="https://example.com/a.css"?>` + plainSVG,
		`<!DOCTYPE svg [<!ENTITY a "b">]>` + plainSVG, `<!DOCTYPE svg [<!ENTITY a SYSTEM "file:///etc/passwd">]>` + svg(`<text>&a;</text>`),
		svg(strings.Repeat(`<use href="#a"/>`, maxUses+1)), svg(strings.Repeat(`<g/>`, maxElements)), svg(strings.Repeat(`<g>`, 101) + strings.Repeat(`</g>`, 101)),
	} {
		if err := checkDrawing([]byte(bad)); err == nil {
			t.Errorf("taken: %.200s", bad)
		}
	}
}
