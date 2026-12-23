package fixture

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"net/http"
	"sync"
	"time"

	"chartwick/internal/logos"
)

// LogoSource draws pictures of its own: nearly black ones, nearly white ones and
// colourful ones, the same for a symbol on every run.
type LogoSource struct {
	mu    sync.Mutex
	asked map[string]int
}

// What the page has to cope with. The last three are in no list, so that only a
// test that asks for them meets them.
const (
	LogoNone   = "US:TEST" // and every seventh of the others
	LogoSlow   = "US:SLOW" // two seconds
	LogoLater  = "US:LATE" // not the first time
	LogoBreaks = "US:GONE" // the connection ends without an answer
)

func (l *LogoSource) Logo(ctx context.Context, symbol string) logos.Answer {
	l.mu.Lock()
	if l.asked == nil {
		l.asked = map[string]int{}
	}
	l.asked[symbol]++
	n := l.asked[symbol]
	l.mu.Unlock()
	switch symbol {
	case LogoNone:
		return logos.Answer{State: logos.None}
	case LogoBreaks:
		panic(http.ErrAbortHandler)
	case LogoLater:
		if n == 1 {
			return logos.Answer{}
		}
	case LogoSlow:
		select {
		case <-time.After(2 * time.Second):
		case <-ctx.Done():
			return logos.Answer{}
		}
	case "US:AAPL", "US:MSFT", "US:NVDA":
	default:
		if seedOf(symbol)%7 == 0 {
			return logos.Answer{State: logos.None}
		}
	}
	return logos.Answer{State: logos.Found, PNG: drawLogo(symbol), Tag: fmt.Sprintf("%x", seedOf(symbol))}
}

func drawLogo(symbol string) []byte {
	seed := seedOf(symbol)
	black, white := color.RGBA{12, 12, 14, 255}, color.RGBA{255, 255, 255, 255}
	bright := []color.RGBA{{214, 40, 57, 255}, {24, 119, 242, 255}, {18, 140, 90, 255}, {245, 166, 35, 255}, {110, 64, 201, 255}}[seed/16%5]
	look := [][2]color.RGBA{{black, white}, {white, black}, {bright, white}, {white, bright}, {black, bright}}[seed%5]
	back, front := look[0], look[1]
	img := image.NewRGBA(image.Rect(0, 0, logos.Size, logos.Size))
	draw.Draw(img, img.Bounds(), image.NewUniform(back), image.Point{}, draw.Src)
	inside := []func(x, y int) bool{
		func(x, y int) bool { return x*x+y*y < 24*24 && x*x+y*y > 13*13 },                    // a ring
		func(x, y int) bool { return y > -24 && y < 20 && 2*max(x, -x) < y+26 },              // a triangle
		func(x, y int) bool { return max(x, -x) < 26 && y > -22 && y < 22 && (y+22)%16 < 9 }, // three bars
		func(x, y int) bool { return max(x, -x)+max(y, -y) < 28 },                            // a diamond
	}[seed/8%4]
	for y := range logos.Size {
		for x := range logos.Size {
			if inside(x-logos.Size/2, y-logos.Size/2) {
				img.SetRGBA(x, y, front)
			}
		}
	}
	var out bytes.Buffer
	_ = png.Encode(&out, img)
	return out.Bytes()
}
