package logos

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"math"
	"sync"

	xdraw "golang.org/x/image/draw"
	"golang.org/x/image/webp"
)

const (
	maxBytes = 512 << 10
	maxSide  = 1024 // of a picture from outside, looked at before it is decoded
	// maxScans is how often a JPEG may go over its picture. Ten are usual; a few
	// bytes are enough for one, and thousands of them take a minute.
	maxScans = 100
	minSide  = 32
	// room is how much of the circle's radius a drawing takes that does not
	// fill its square.
	room = 0.84
	// wide is how much longer than high a drawing may be: "intel" can be read in
	// the circle, "unitedhealthcare" cannot.
	wide = 2.7
)

var (
	errKind  = errors.New("not a PNG, JPEG, WebP or icon")
	errSmall = fmt.Errorf("smaller than %d pixels", minSide)
	errLarge = fmt.Errorf("larger than %d pixels", maxSide)
	errScans = fmt.Errorf("a JPEG of more than %d scans", maxScans)
	errWide  = errors.New("not a square one: letters would be too small to read")
	errPlain = errors.New("of one colour")
)

// decode reads an untrusted picture by its content, whatever its name or the
// header say. Vector pictures are not read at all.
func decode(data []byte) (image.Image, error) {
	read, err := reader(data)
	if err != nil {
		return nil, err
	}
	return read()
}

// reader looks at the kind and the size of a picture and gives what decodes it.
func reader(data []byte) (func() (image.Image, error), error) {
	if len(data) > maxBytes {
		return nil, errLarge
	}
	var config func() (image.Config, error)
	var read func() (image.Image, error)
	r := func() *bytes.Reader { return bytes.NewReader(data) }
	switch {
	case isPNG(data):
		config, read = func() (image.Config, error) { return png.DecodeConfig(r()) }, func() (image.Image, error) { return png.Decode(r()) }
	case bytes.HasPrefix(data, []byte("\xff\xd8\xff")):
		if bytes.Count(data, []byte("\xff\xda")) > maxScans {
			return nil, errScans
		}
		config, read = func() (image.Config, error) { return jpeg.DecodeConfig(r()) }, func() (image.Image, error) { return jpeg.Decode(r()) }
	case len(data) > 12 && string(data[:4]) == "RIFF" && string(data[8:12]) == "WEBP":
		config, read = func() (image.Config, error) { return webp.DecodeConfig(r()) }, func() (image.Image, error) { return webp.Decode(r()) }
	case bytes.HasPrefix(data, []byte{0, 0, 1, 0}):
		return func() (image.Image, error) { return icon(data) }, nil
	default:
		return nil, errKind
	}
	c, err := config()
	if err != nil {
		return nil, err
	}
	if c.Width < 1 || c.Height < 1 || c.Width > maxSide || c.Height > maxSide {
		return nil, errLarge
	}
	return read, nil
}

// drawing is a picture cut to what is drawn.
type drawing struct {
	*image.NRGBA
}

func (d drawing) at(x, y int) color.NRGBA { return d.NRGBAAt(d.Rect.Min.X+x, d.Rect.Min.Y+y) }

// each runs with every pixel and its distance from the middle, 1 being half
// of the longer side.
func (d drawing) each(f func(c color.NRGBA, far float64)) {
	w, h := d.Rect.Dx(), d.Rect.Dy()
	half := float64(max(w, h)) / 2
	for y := range h {
		for x := range w {
			f(d.at(x, y), math.Hypot(float64(x)+0.5-float64(w)/2, float64(y)+0.5-float64(h)/2)/half)
		}
	}
}

func (d drawing) cut(drawn func(color.NRGBA) bool) (drawing, bool) {
	w, h := d.Rect.Dx(), d.Rect.Dy()
	box := image.Rectangle{Min: image.Pt(w, h)}
	for y := range h {
		for x := range w {
			if drawn(d.at(x, y)) {
				box.Min.X, box.Min.Y = min(box.Min.X, x), min(box.Min.Y, y)
				box.Max.X, box.Max.Y = max(box.Max.X, x+1), max(box.Max.Y, y+1)
			}
		}
	}
	if box.Empty() {
		return d, false
	}
	return drawing{d.SubImage(box.Add(d.Rect.Min)).(*image.NRGBA)}, true
}

func gap(a, b color.NRGBA) int {
	d := func(x, y uint8) int { return max(int(x)-int(y), int(y)-int(x)) }
	return max(d(a.R, b.R), d(a.G, b.G), d(a.B, b.B))
}

// Behind drawings that do not bring a ground of their own.
var (
	white = color.NRGBA{255, 255, 255, 255}
	night = color.NRGBA{22, 24, 29, 255}
)

// making is held while a picture is made: one takes megabytes, and hundreds may
// be asked for at once.
var making sync.Mutex

// Make turns an untrusted picture into the one that is shown: Size by Size,
// opaque, with all that matters inside the circle.
func Make(data []byte) (made []byte, err error) {
	making.Lock()
	defer making.Unlock()
	defer func() { // a file that trips a decoder must not end the server
		if p := recover(); p != nil {
			made, err = nil, fmt.Errorf("a picture that cannot be read: %v", p)
		}
	}()
	src, err := decode(data)
	if err != nil {
		return nil, err
	}
	b := src.Bounds()
	if min(b.Dx(), b.Dy()) < 1 || max(b.Dx(), b.Dy()) < minSide {
		return nil, errSmall
	}
	all := drawing{image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))}
	draw.Draw(all.NRGBA, all.Rect, src, b.Min, draw.Src)
	d, ok := all.cut(func(c color.NRGBA) bool { return c.A > 12 })
	if !ok {
		return nil, errPlain
	}
	ground, fills := groundOf(d)
	if fills {
		// A white square around a drawing is no more than its ground.
		if inner, ok := d.cut(func(c color.NRGBA) bool { return c.A > 128 && gap(c, ground) > 40 }); ok && ground.A == 255 {
			if far := reach(inner, func(c color.NRGBA) bool { return c.A > 128 && gap(c, ground) > 40 }) * float64(longer(inner)) / float64(longer(d)); far > 0.93 {
				d, fills = inner, false
			}
		}
	}
	w, h := d.Rect.Dx(), d.Rect.Dy()
	if max(w, h) < minSide*3/4 {
		return nil, errSmall
	}
	if float64(max(w, h)) > wide*float64(min(w, h)) {
		return nil, errWide
	}
	out := image.NewNRGBA(image.Rect(0, 0, Size, Size))
	if ground.A == 0 {
		ground = white
	}
	draw.Draw(out, out.Rect, image.NewUniform(ground), image.Point{}, draw.Src)
	side := float64(Size)
	if !fills {
		side *= room / reach(d, func(c color.NRGBA) bool { return c.A > 128 && gap(c, ground) > 24 })
	}
	k := side / float64(max(w, h))
	x, y := (Size-float64(w)*k)/2, (Size-float64(h)*k)/2
	to := image.Rect(round(x), round(y), round(x+float64(w)*k), round(y+float64(h)*k))
	xdraw.CatmullRom.Scale(out, to, d.NRGBA, d.Rect, xdraw.Over, nil)
	for i := 3; i < len(out.Pix); i += 4 {
		out.Pix[i] = 255
	}
	if plain(drawing{out}) {
		return nil, errPlain
	}
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.BestCompression}
	if err := enc.Encode(&buf, out); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func longer(d drawing) int { return max(d.Rect.Dx(), d.Rect.Dy()) }
func round(v float64) int  { return int(math.Round(v)) }

// reach is how far from the middle a drawing goes, 1 being half of its longer
// side.
func reach(d drawing, drawn func(color.NRGBA) bool) float64 {
	far := 0.0
	d.each(func(c color.NRGBA, at float64) {
		if at > far && drawn(c) {
			far = at
		}
	})
	return max(far, 0.5)
}

// groundOf is what lies behind a drawing: the colour of its own edge where it
// fills the circle, else white, or nearly black for a light drawing. A ground
// without alpha means that the edge has many colours.
func groundOf(d drawing) (color.NRGBA, bool) {
	in, open := 0, 0
	d.each(func(c color.NRGBA, far float64) {
		if far <= 0.96 {
			in++
			if c.A < 200 {
				open++
			}
		}
	})
	w, h := d.Rect.Dx(), d.Rect.Dy()
	if max(w, h)*100 <= min(w, h)*108 && open*200 <= in {
		return edge(d), true
	}
	// Opaque pictures that are not square are filled up with their edge.
	if solid(d) {
		if e := edge(d); e.A == 255 {
			return e, false
		}
	}
	light, dark, sum := 0.0, 0.0, 0.0
	d.each(func(c color.NRGBA, _ float64) {
		a := float64(c.A) / 255
		sum += a
		if contrast(c, white) >= 1.6 {
			light += a
		}
		if contrast(c, night) >= 1.6 {
			dark += a
		}
	})
	if light >= 0.8*sum || light >= dark {
		return white, false
	}
	return night, false
}

func solid(d drawing) bool {
	open := 0
	d.each(func(c color.NRGBA, _ float64) {
		if c.A < 250 {
			open++
		}
	})
	return open == 0
}

// edge is the colour most of the outline has, without alpha when there is none.
func edge(d drawing) color.NRGBA {
	w, h := d.Rect.Dx(), d.Rect.Dy()
	var line []color.NRGBA
	add := func(x, y int) {
		if c := d.at(x, y); c.A > 250 {
			line = append(line, c)
		}
	}
	for x := range w {
		add(x, 0)
		add(x, h-1)
	}
	for y := range h {
		add(0, y)
		add(w-1, y)
	}
	for _, c := range line {
		same := 0
		for _, o := range line {
			if gap(c, o) <= 16 {
				same++
			}
		}
		if same*10 >= len(line)*9 {
			return c
		}
		if len(line) > 400 { // a large picture's edge is one colour or it is not
			break
		}
	}
	return color.NRGBA{}
}

func contrast(a, b color.NRGBA) float64 {
	x, y := bright(a), bright(b)
	return (max(x, y) + 0.05) / (min(x, y) + 0.05)
}

// bright is the relative luminance as the web defines it.
func bright(c color.NRGBA) float64 {
	f := func(v uint8) float64 {
		s := float64(v) / 255
		if s <= 0.04045 {
			return s / 12.92
		}
		return math.Pow((s+0.055)/1.055, 2.4)
	}
	return 0.2126*f(c.R) + 0.7152*f(c.G) + 0.0722*f(c.B)
}

// plain is whether nothing can be made out inside the circle.
func plain(d drawing) bool {
	var list []color.NRGBA
	count := map[color.NRGBA]int{}
	d.each(func(c color.NRGBA, far float64) {
		if far <= 0.96 {
			list = append(list, c)
			count[color.NRGBA{c.R >> 4, c.G >> 4, c.B >> 4, 0}]++
		}
	})
	var most color.NRGBA
	for c, n := range count {
		if n > count[most] {
			most = c
		}
	}
	main := color.NRGBA{most.R<<4 + 8, most.G<<4 + 8, most.B<<4 + 8, 255}
	other := 0
	for _, c := range list {
		if gap(c, main) > 40 {
			other++
		}
	}
	return other*50 < len(list)
}
