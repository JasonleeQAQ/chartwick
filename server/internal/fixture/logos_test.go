package fixture

import (
	"bytes"
	"image"
	"image/png"
	"testing"
	"time"

	"chartwick/internal/logos"
)

func TestLogos(t *testing.T) {
	var l LogoSource
	for _, sym := range []string{"US:AAPL", "US:MSFT", "US:NVDA", "US:Q1", "US:Q2"} {
		a := l.Logo(t.Context(), sym)
		if a.State == logos.None && sym[3] == 'Q' {
			continue
		}
		img, err := png.Decode(bytes.NewReader(a.PNG))
		if err != nil || img.Bounds() != image.Rect(0, 0, logos.Size, logos.Size) || !img.(interface{ Opaque() bool }).Opaque() {
			t.Fatalf("%s: %v, not an opaque picture of the size agreed", sym, err)
		}
		if b := new(LogoSource).Logo(t.Context(), sym); !bytes.Equal(a.PNG, b.PNG) || a.Tag != b.Tag {
			t.Errorf("%s: another picture in another run", sym)
		}
	}
	if a := l.Logo(t.Context(), LogoNone); a.State != logos.None {
		t.Errorf("%s: %v", LogoNone, a.State)
	}
	if a, b := l.Logo(t.Context(), LogoLater), l.Logo(t.Context(), LogoLater); a.State != logos.Later || b.State != logos.Found {
		t.Errorf("%s: %v, then %v", LogoLater, a.State, b.State)
	}
	start := time.Now()
	if a := l.Logo(t.Context(), LogoSlow); a.State != logos.Found || time.Since(start) < time.Second {
		t.Errorf("%s: %v after %v", LogoSlow, a.State, time.Since(start))
	}
}
