package segments

import (
	"bufio"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"strings"
)

// What no filing has. The bytes of a file are counted by who fetches it, but a
// small file can take much memory: the decoder makes an element or a text whole
// before anyone sees it, and remembers all it is within. In parentheses is the
// most of 282 files of 20 large companies.
const (
	mostElements   = 3_000_000 // (27,000)
	mostDepth      = 100       // (9)
	mostAttributes = 200       // of one element (18)
	mostTag        = 64 << 10  // bytes from < to >, a comment too (934)
	mostText       = 8 << 20   // bytes up to the next < (1.5 MB)
)

var errMany = errors.New("segments: more than any filing has")

// reader goes through a file piece by piece.
type reader struct {
	src          *pieces
	dec          *xml.Decoder
	count, depth int
}

func newReader(r io.Reader) *reader {
	src := &pieces{r: bufio.NewReader(r)}
	dec := xml.NewDecoder(src)
	dec.CharsetReader = func(name string, in io.Reader) (io.Reader, error) { // the few there are in filings
		switch strings.ToLower(name) {
		case "us-ascii", "ascii", "utf-8":
			return in, nil
		}
		return nil, fmt.Errorf("segments: encoding %.20q", name)
	}
	return &reader{src: src, dec: dec}
}

// token is the next piece, io.EOF at the end.
func (r *reader) token() (xml.Token, error) {
	r.src.next()
	tok, err := r.dec.Token()
	if err == io.EOF {
		return nil, err
	}
	if err != nil {
		return nil, fmt.Errorf("segments: %w", err)
	}
	switch el := tok.(type) {
	case xml.StartElement:
		r.count++
		r.depth++
		if r.count > mostElements || r.depth > mostDepth || len(el.Attr) > mostAttributes {
			return nil, errMany
		}
	case xml.EndElement:
		r.depth--
	}
	return tok, nil
}

// within is token for what has to have an end first.
func (r *reader) within() (xml.Token, error) {
	tok, err := r.token()
	if err == io.EOF {
		err = io.ErrUnexpectedEOF
	}
	return tok, err
}

// pieces gives a decoder its bytes one by one, as it asks for them, and ends
// where a single piece is too long. It has no opinion of what a tag is: it only
// counts what the decoder reads for one.
type pieces struct {
	r     *bufio.Reader
	last  byte
	begun bool // it is known whether the piece is a text
	left  int
}

// next begins a piece. A text ends with the < of what follows, which the
// decoder has then read already.
func (p *pieces) next() { p.begun, p.left = p.last == '<', mostTag }

func (p *pieces) ReadByte() (byte, error) {
	b, err := p.r.ReadByte()
	if err != nil {
		return 0, err
	}
	if !p.begun {
		p.begun = true
		if b != '<' {
			p.left = mostText
		}
	}
	if p.left--; p.left < 0 {
		return 0, errMany
	}
	p.last = b
	return b, nil
}

func (p *pieces) Read(to []byte) (int, error) {
	if len(to) == 0 {
		return 0, nil
	}
	b, err := p.ReadByte()
	if err != nil {
		return 0, err
	}
	to[0] = b
	return 1, nil
}
