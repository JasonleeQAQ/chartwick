package logos

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"math"
	"strings"
	"testing"
)

// paint is a picture of w by h with a disc of c in it, on back.
func paint(w, h int, back, c color.Color, radius float64) *image.NRGBA {
	p := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			p.Set(x, y, back)
			if math.Hypot(float64(x)+0.5-float64(w)/2, float64(y)+0.5-float64(h)/2) <= radius {
				p.Set(x, y, c)
			}
		}
	}
	return p
}

// cross is a drawing with arms as long as r, on nothing or on back.
func cross(w, h, r int, back, c color.Color) *image.NRGBA {
	p := paint(w, h, back, back, 0)
	for i := -r; i < r; i++ {
		for j := -5; j < 5; j++ {
			p.Set(w/2+i, h/2+j, c)
			p.Set(w/2+j, h/2+i, c)
		}
	}
	return p
}

func pngOf(t testing.TB, p image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, p); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// claims has the header of a PNG say another size than it has.
func claims(data []byte, w, h uint32) []byte {
	out := bytes.Clone(data)
	binary.BigEndian.PutUint32(out[16:], w)
	binary.BigEndian.PutUint32(out[20:], h)
	binary.BigEndian.PutUint32(out[29:], crc32.ChecksumIEEE(out[12:29]))
	return out
}

// ico packs parts into an icon file.
func ico(parts ...[]byte) []byte {
	out := []byte{0, 0, 1, 0, byte(len(parts)), 0}
	at := 6 + 16*len(parts)
	for _, p := range parts {
		e := make([]byte, 16)
		binary.LittleEndian.PutUint32(e[8:], uint32(len(p)))
		binary.LittleEndian.PutUint32(e[12:], uint32(at))
		out, at = append(out, e...), at+len(p)
	}
	return append(out, bytes.Join(parts, nil)...)
}

// dib is a bitmap as it lies in an icon: of 32 bits, with an empty mask.
func dib(p *image.NRGBA) []byte {
	w, h := p.Rect.Dx(), p.Rect.Dy()
	out := make([]byte, 40)
	binary.LittleEndian.PutUint32(out, 40)
	binary.LittleEndian.PutUint32(out[4:], uint32(w))
	binary.LittleEndian.PutUint32(out[8:], uint32(2*h))
	binary.LittleEndian.PutUint16(out[12:], 1)
	binary.LittleEndian.PutUint16(out[14:], 32)
	for y := h - 1; y >= 0; y-- {
		for x := range w {
			c := p.NRGBAAt(x, y)
			out = append(out, c.B, c.G, c.R, c.A)
		}
	}
	return append(out, make([]byte, (w+31)/32*4*h)...)
}

var (
	red     = color.NRGBA{200, 20, 20, 255}
	nothing = color.NRGBA{}
)

func TestMakeRefuses(t *testing.T) {
	good := pngOf(t, paint(64, 64, white, red, 20))
	var g, j bytes.Buffer
	_ = gif.Encode(&g, paint(64, 64, white, red, 20), nil)
	_ = jpeg.Encode(&j, paint(64, 64, white, red, 20), nil)
	bigJPEG := j.Bytes()
	at := bytes.Index(bigJPEG, []byte{0xff, 0xc0})
	binary.BigEndian.PutUint16(bigJPEG[at+5:], 60000)
	binary.BigEndian.PutUint16(bigJPEG[at+7:], 60000)
	webp := append([]byte("RIFF\x16\x00\x00\x00WEBPVP8L\x0a\x00\x00\x00\x2f"), 0xff, 0xff, 0xff, 0x0f, 0, 0, 0, 0, 0) // 16384 by 16384
	outside := ico(good)
	binary.LittleEndian.PutUint32(outside[6+12:], 0xfffffff0)
	hugeDIB := dib(paint(32, 32, white, red, 10))
	binary.LittleEndian.PutUint32(hugeDIB[4:], 1<<30)
	short := dib(paint(32, 32, white, red, 10))[:200]
	for name, data := range map[string][]byte{
		"empty":                   nil,
		"html":                    []byte("<!doctype html><title>Not here</title>"),
		"svg":                     []byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle r="20"/></svg>`),
		"gif":                     g.Bytes(),
		"cut off":                 good[:len(good)/2],
		"bomb":                    claims(good, 50000, 50000),
		"a little too large":      claims(good, maxSide+1, 64),
		"no size":                 claims(good, 0, 64),
		"large JPEG":              bigJPEG,
		"large WebP":              webp,
		"too long":                append(bytes.Clone(good), make([]byte, maxBytes)...),
		"icon with a bomb":        ico(claims(good, 50000, 50000)),
		"icon, part outside":      outside,
		"icon, huge bitmap":       ico(hugeDIB),
		"icon, bitmap cut off":    ico(short),
		"icon with many":          {0, 0, 1, 0, 255, 255},
		"icon with none":          {0, 0, 1, 0, 0, 0},
		"small":                   pngOf(t, paint(16, 16, white, red, 5)),
		"nothing drawn":           pngOf(t, paint(64, 64, nothing, nothing, 5)),
		"one colour":              pngOf(t, paint(64, 64, red, red, 5)),
		"a dot in a large square": pngOf(t, paint(200, 200, nothing, red, 8)),
		"long lettering":          pngOf(t, paint(200, 40, red, white, 15)),
	} {
		if out, err := Make(data); err == nil {
			t.Errorf("%s: made %d bytes of it", name, len(out))
		}
	}
}

func TestMake(t *testing.T) {
	light := color.NRGBA{250, 250, 250, 255}
	for _, c := range []struct {
		name   string
		data   []byte
		corner color.NRGBA
	}{
		{"dark drawing on nothing", pngOf(t, cross(64, 40, 18, nothing, color.NRGBA{10, 10, 10, 255})), white},
		{"light drawing on nothing", pngOf(t, cross(64, 40, 18, nothing, light)), night},
		{"its own ground stays", pngOf(t, paint(64, 64, red, white, 20)), red},
		{"a white square is a ground", pngOf(t, cross(64, 64, 31, white, red)), white},
		{"icon with PNG", ico(pngOf(t, paint(16, 16, red, white, 5)), pngOf(t, paint(48, 48, red, white, 15))), red},
		{"icon with bitmap", ico(dib(paint(48, 48, red, white, 15)), dib(paint(16, 16, white, red, 5))), red},
	} {
		out, err := Make(c.data)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		p, err := png.Decode(bytes.NewReader(out))
		if err != nil || p.Bounds() != image.Rect(0, 0, Size, Size) {
			t.Fatalf("%s: %v %v", c.name, err, p.Bounds())
		}
		if got := color.NRGBAModel.Convert(p.At(0, 0)).(color.NRGBA); gap(got, c.corner) > 3 {
			t.Errorf("%s: the corner is %v, want %v", c.name, got, c.corner)
		}
		for y := range Size {
			for x := range Size {
				if _, _, _, a := p.At(x, y).RGBA(); a != 0xffff {
					t.Fatalf("%s: not opaque at %d, %d", c.name, x, y)
				}
				// Nothing but the ground where the circle cuts.
				if far := math.Hypot(float64(x)+0.5-Size/2, float64(y)+0.5-Size/2); far > Size/2-1 {
					if got := color.NRGBAModel.Convert(p.At(x, y)).(color.NRGBA); gap(got, c.corner) > 24 {
						t.Fatalf("%s: the circle cuts %v at %d, %d", c.name, got, x, y)
					}
				}
			}
		}
	}
}

func FuzzMake(f *testing.F) {
	f.Add(pngOf(f, paint(40, 40, white, red, 12)))
	f.Add(ico(dib(paint(32, 32, nothing, red, 12))))
	f.Add(ico(pngOf(f, paint(32, 32, nothing, red, 12))))
	f.Add([]byte("\xff\xd8\xff" + strings.Repeat("\x00", 40)))
	f.Add([]byte("RIFF\x16\x00\x00\x00WEBPVP8L\x0a\x00\x00\x00\x2f\x1f\xc0\x07\x00\x00\x00\x00\x00\x00"))
	f.Fuzz(func(t *testing.T, data []byte) {
		if out, err := Make(data); err == nil {
			if p, err := png.Decode(bytes.NewReader(out)); err != nil || p.Bounds().Dx() != Size {
				t.Fatal(err)
			}
		}
	})
}
