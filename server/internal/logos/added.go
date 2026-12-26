package logos

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"unicode"

	"chartwick/internal/extras"
)

// The pictures of the folder of extras, logos/, go before all others, also on a
// server that fetches none. They are as untrusted as those from outside: a
// picture of pixels is made anew by Make, and a drawing (SVG) is taken only
// when nothing in it can run or load anything. It then goes to the page as it
// is, to be shown as an image and as nothing else: see routes_logo.go.

const (
	maxAdded    = 1000
	maxDrawing  = 64 << 10 // an SVG; a logo that is larger holds a picture of pixels
	maxAllAdded = 16 << 20 // of what is kept in memory of all of them
	maxElements = 2000     // of one SVG
	maxUses     = 16       // a few that use each other are as many as thousands
	maxBlur     = 100      // of a filter, in the units of the drawing: a larger one leaves nothing to see
	addedFolder = "logos"
)

var addedEndings = []string{".svg", ".png", ".webp", ".jpg", ".jpeg", ".ico"}

// coinName is the short name of a coin, which its picture goes by on every
// exchange.
var coinName = regexp.MustCompile(`^[A-Z0-9]{1,20}$`)

// Added are the pictures of the folder of extras.
type Added struct {
	folder *extras.Folder
	by     map[string]*added // by symbol, or by the name of a coin

	mu   sync.Mutex
	size int
}

type added struct {
	file, tag string
	once      sync.Once
	png, svg  []byte
}

// OpenAdded looks at the files. Those of pixels are read again and made into
// pictures when they are first asked for: that takes a moment for each.
func OpenAdded(f *extras.Folder, normalize func(string) (string, bool)) *Added {
	a := &Added{folder: f, by: map[string]*added{}}
	left := maxAdded
	for _, ending := range addedEndings {
		files, err := f.List(addedFolder, ending, left)
		if err != nil {
			f.Problem(addedFolder, err)
		}
		left -= len(files)
		for _, file := range files {
			if err := a.add(file, ending, normalize); err != nil {
				f.Problem(file, err)
			}
		}
	}
	return a
}

// add takes one file. Whatever a decoder makes of it, the start goes on.
func (a *Added) add(file, ending string, normalize func(string) (string, bool)) (err error) {
	defer func() {
		if p := recover(); p != nil {
			err = fmt.Errorf("cannot be read: %v", p)
		}
	}()
	key, ok := keyOf(file[len(addedFolder)+1:len(file)-len(ending)], normalize)
	if !ok {
		return errors.New("the name is neither a coin (BTC) nor an exchange and a symbol (US_AAPL)")
	}
	if other := a.by[key]; other != nil {
		return fmt.Errorf("%s has %s already", path.Base(other.file), key)
	}
	limit := int64(maxBytes)
	if ending == ".svg" {
		limit = maxDrawing
	}
	data, ok, err := a.folder.File(file, limit)
	if err != nil || !ok {
		return err
	}
	x := &added{file: file}
	if ending == ".svg" {
		if err := checkDrawing(data); err != nil {
			return err
		}
		if !a.room(len(data)) {
			return errRoom
		}
		x.svg = data
	} else if _, err := reader(data); err != nil {
		return err
	}
	sum := sha256.Sum256(fmt.Appendf(data, "\x00%d", edition))
	x.tag = hex.EncodeToString(sum[:8])
	a.by[key] = x
	return nil
}

var errRoom = fmt.Errorf("the pictures together take more than %d MB", maxAllAdded>>20)

func (a *Added) room(n int) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.size+n > maxAllAdded {
		return false
	}
	a.size += n
	return true
}

// keyOf is what a file is for: "BTC" a coin, "US_AAPL" or "US:AAPL" a symbol,
// by any name that is understood elsewhere (NASDAQ_AAPL).
func keyOf(name string, normalize func(string) (string, bool)) (string, bool) {
	if !strings.Contains(name, ":") {
		exchange, code, ok := strings.Cut(name, "_")
		if !ok {
			name = strings.ToUpper(name)
			return name, coinName.MatchString(name)
		}
		// Some exchanges have the sign in their own name: CME_MINI_ES1!
		if more, rest, ok := strings.Cut(code, "_"); ok && more == "MINI" {
			exchange, code = exchange+"_"+more, rest
		}
		name = exchange + ":" + code
	}
	key, ok := normalize(name)
	return key, ok && strings.Contains(key, ":") && !strings.ContainsAny(key, "/*+ ")
}

// Tags are the names of what there are pictures of, a symbol or a coin, each
// with a tag that changes with the picture.
func (a *Added) Tags() map[string]string {
	out := map[string]string{}
	if a != nil {
		for key, x := range a.by {
			out[key] = x.tag
		}
	}
	return out
}

// Logo is the picture of a symbol, or of a coin by its short name. It is not
// Found where there is none.
func (a *Added) Logo(key string) Answer {
	if a == nil || a.by[key] == nil {
		return Answer{State: None}
	}
	x := a.by[key]
	x.once.Do(func() {
		if x.svg != nil {
			return
		}
		data, ok, err := a.folder.File(x.file, maxBytes)
		if err == nil && !ok {
			err = errors.New("it is no longer there")
		}
		var made []byte
		if err == nil {
			made, err = Make(data)
		}
		if err == nil && !a.room(len(made)) {
			err = errRoom
		}
		if err != nil {
			a.folder.Problem(x.file, err)
			return
		}
		x.png = made
	})
	if x.png == nil && x.svg == nil {
		return Answer{State: None}
	}
	return Answer{State: Found, PNG: x.png, SVG: x.svg, Tag: x.tag}
}

const (
	svgSpace   = "http://www.w3.org/2000/svg"
	linkSpace  = "http://www.w3.org/1999/xlink"
	xhtmlSpace = "http://www.w3.org/1999/xhtml"
)

// drawn are the elements that a drawing may have. What can run, load, embed
// or change others is not among them: script, foreignObject, image, a, set,
// animate and the like.
var drawn = map[string]bool{}

func init() {
	for name := range strings.FieldsSeq(`svg g defs symbol use path rect circle ellipse line polyline polygon text tspan title desc metadata style
		linearGradient radialGradient stop pattern clipPath mask filter feGaussianBlur feOffset feBlend feColorMatrix feComposite feFlood feMerge feMergeNode`) {
		drawn[name] = true
	}
}

// checkDrawing is whether an SVG is only a drawing. An image element of a page
// runs no script and loads nothing by itself, and the answer's headers forbid
// both: this is the third lock, so what it is not sure of is refused.
func checkDrawing(data []byte) error {
	d := xml.NewDecoder(bytes.NewReader(data))
	elements, uses, depth := 0, 0, 0
	var text strings.Builder // of all elements: a comment in between could part a word
	for {
		token, err := d.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("not an SVG that can be read: %w", err)
		}
		switch x := token.(type) {
		case xml.Directive:
			// A plain document type is what many programs write.
			if text := strings.ToLower(string(x)); !strings.HasPrefix(text, "doctype") || strings.ContainsAny(text, "[&%") {
				return errors.New("an SVG with entities")
			}
		case xml.ProcInst:
			if x.Target != "xml" {
				return fmt.Errorf("an SVG with an instruction %q", x.Target)
			}
		case xml.CharData:
			text.Write(x)
		case xml.EndElement:
			depth--
		case xml.StartElement:
			if elements++; elements > maxElements {
				return fmt.Errorf("an SVG of more than %d elements", maxElements)
			}
			if depth++; depth > 100 {
				return errors.New("an SVG with too many elements in one another")
			}
			if elements == 1 && (x.Name.Local != "svg" || x.Name.Space != svgSpace) {
				return errors.New("not an SVG: it has to begin with <svg xmlns=\"" + svgSpace + "\">")
			}
			if x.Name.Space == svgSpace && !drawn[x.Name.Local] || x.Name.Space == xhtmlSpace {
				return fmt.Errorf("an SVG with <%s>, which is not taken", x.Name.Local)
			}
			if x.Name.Local == "use" {
				if uses++; uses > maxUses {
					return fmt.Errorf("an SVG with more than %d <use>", maxUses)
				}
			}
			for _, at := range x.Attr {
				name := strings.ToLower(at.Name.Local)
				if at.Name.Space == "xmlns" || name == "xmlns" {
					continue // a name of a format, which nobody loads
				}
				if strings.HasPrefix(name, "on") {
					return fmt.Errorf("an SVG with %s, which would run something", at.Name.Local)
				}
				if name == "base" {
					return errors.New("an SVG with a base for its links")
				}
				if name == "href" || name == "src" || at.Name.Space == linkSpace && name != "title" {
					if !strings.HasPrefix(strings.TrimSpace(at.Value), "#") {
						return fmt.Errorf("an SVG with a link in %s", at.Name.Local)
					}
				}
				if name == "stddeviation" {
					if err := checkBlur(at.Value); err != nil {
						return err
					}
				}
				if err := checkValue(at.Name.Local, at.Value); err != nil {
					return err
				}
			}
		}
	}
	if elements == 0 {
		return errors.New("not an SVG")
	}
	return checkValue("a style or a text", text.String())
}

// checkBlur takes one number or two, none of them large.
func checkBlur(value string) error {
	numbers := strings.FieldsFunc(value, func(r rune) bool { return r == ',' || unicode.IsSpace(r) })
	if len(numbers) > 2 {
		return errBlur
	}
	for _, s := range numbers {
		if n, err := strconv.ParseFloat(s, 64); err != nil || !(n >= 0 && n <= maxBlur) {
			return errBlur
		}
	}
	return nil
}

var errBlur = fmt.Errorf("an SVG with a blur that is not a number up to %d", maxBlur)

// loads are the words of a style that load something or change what names
// mean, and those that blur without a limit.
var loads = []string{"@import", "@namespace", "javascript:", "image(", "image-set(", "cross-fade(", "src(", "blur(", "drop-shadow("}

var inside = regexp.MustCompile(`url\(\s*["']?\s*#`)

// checkValue refuses the loads and links to elsewhere. A backslash could hide
// them.
func checkValue(where, value string) error {
	value = strings.ToLower(value)
	for _, word := range loads {
		if strings.Contains(value, word) {
			return fmt.Errorf("an SVG with %s in %s, which is not taken", word, where)
		}
	}
	if strings.Contains(value, `\`) && strings.ContainsAny(value, "(@") ||
		strings.Count(value, "url(") != len(inside.FindAllString(value, -1)) {
		return fmt.Errorf("an SVG that loads something, in %s", where)
	}
	return nil
}
