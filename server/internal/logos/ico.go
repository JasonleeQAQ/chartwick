package logos

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/color"
	"image/png"
)

var errIcon = errors.New("not an icon that can be read")

// icon is the largest picture of a Windows icon file, a PNG or a bitmap.
func icon(data []byte) (image.Image, error) {
	if len(data) < 6 || !bytes.HasPrefix(data, []byte{0, 0, 1, 0}) {
		return nil, errIcon
	}
	n := int(binary.LittleEndian.Uint16(data[4:]))
	if n == 0 || n > 64 || len(data) < 6+16*n {
		return nil, errIcon
	}
	var best []byte
	most := 0
	for i := range n {
		e := data[6+16*i:]
		size, at := uint64(binary.LittleEndian.Uint32(e[8:])), uint64(binary.LittleEndian.Uint32(e[12:]))
		if at+size > uint64(len(data)) || size < 40 {
			continue
		}
		part := data[at : at+size]
		// What the directory says of size and colours is often wrong.
		w, h, bits := iconSize(part)
		if w < 1 || h < 1 || w > maxSide || h > maxSide {
			continue
		}
		if s := w*h*64 + bits; s > most {
			best, most = part, s
		}
	}
	if best == nil {
		return nil, errIcon
	}
	if isPNG(best) {
		return png.Decode(bytes.NewReader(best))
	}
	return bitmap(best)
}

func iconSize(p []byte) (w, h, bits int) {
	if isPNG(p) {
		c, err := png.DecodeConfig(bytes.NewReader(p))
		if err != nil {
			return 0, 0, 0
		}
		return c.Width, c.Height, 32
	}
	if binary.LittleEndian.Uint32(p) != 40 {
		return 0, 0, 0
	}
	return int(int32(binary.LittleEndian.Uint32(p[4:]))), int(int32(binary.LittleEndian.Uint32(p[8:]))) / 2, int(binary.LittleEndian.Uint16(p[14:]))
}

// bitmap reads one that lies in an icon: without a file header, twice as high
// as it looks, the lower half being the mask of what is not drawn.
func bitmap(p []byte) (image.Image, error) {
	w, h, bits := iconSize(p)
	if binary.LittleEndian.Uint32(p[16:]) != 0 { // compressed
		return nil, errIcon
	}
	colors := int(binary.LittleEndian.Uint32(p[32:]))
	switch bits {
	case 1, 4, 8:
		if colors == 0 {
			colors = 1 << bits
		}
	case 24, 32:
		colors = 0
	default:
		return nil, errIcon
	}
	if colors < 0 || colors > 256 {
		return nil, errIcon
	}
	row, maskRow := (w*bits+31)/32*4, (w+31)/32*4
	table := p[40:]
	if len(table) < 4*colors+row*h {
		return nil, errIcon
	}
	pixels := table[4*colors:]
	mask := pixels[row*h:]
	if len(mask) < maskRow*h {
		mask = nil
	}
	out := image.NewNRGBA(image.Rect(0, 0, w, h))
	seen := false
	for y := range h {
		line := pixels[(h-1-y)*row:]
		for x := range w {
			var c color.NRGBA
			switch bits {
			case 32:
				c = color.NRGBA{line[4*x+2], line[4*x+1], line[4*x], line[4*x+3]}
				seen = seen || c.A > 0
			case 24:
				c = color.NRGBA{line[3*x+2], line[3*x+1], line[3*x], 255}
			default:
				i := int(line[x*bits/8]>>(8-bits-x*bits%8)) & (1<<bits - 1)
				if i >= colors {
					return nil, errIcon
				}
				c = color.NRGBA{table[4*i+2], table[4*i+1], table[4*i], 255}
			}
			out.SetNRGBA(x, y, c)
		}
	}
	// Old icons of 32 bits leave the alpha empty and have the mask only.
	if bits == 32 && seen {
		return out, nil
	}
	for y := range h {
		for x := range w {
			i := out.PixOffset(x, y) + 3
			out.Pix[i] = 255
			if mask != nil && mask[(h-1-y)*maskRow+x/8]>>(7-x%8)&1 == 1 {
				out.Pix[i] = 0
			}
		}
	}
	return out, nil
}

func isPNG(p []byte) bool { return bytes.HasPrefix(p, []byte("\x89PNG\r\n\x1a\n")) }
