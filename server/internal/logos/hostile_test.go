package logos

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"hash/crc32"
	"image/png"
	"io"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"
)

// Files no picture should be made of, and some that are pictures but cost more
// than they look.

func chunk(kind string, data []byte) []byte {
	b := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
	b = append(append(b, kind...), data...)
	return binary.BigEndian.AppendUint32(b, crc32.ChecksumIEEE(b[4:]))
}

// pngBytes is a whole picture of nothing, a thousandth of its size in memory.
func pngBytes(w, h uint32, depth, kind, interlaced byte, before ...[]byte) []byte {
	head := binary.BigEndian.AppendUint32(binary.BigEndian.AppendUint32(nil, w), h)
	b := append([]byte("\x89PNG\r\n\x1a\n"), chunk("IHDR", append(head, depth, kind, 0, 0, interlaced))...)
	for _, x := range before {
		b = append(b, x...)
	}
	channels := map[byte]int{0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[kind]
	var z bytes.Buffer
	pack := zlib.NewWriter(&z)
	_, _ = io.CopyN(pack, zeros{}, min(int64(h)*(1+(int64(w)*int64(channels)*int64(depth)+7)/8), 1<<28))
	_ = pack.Close()
	return append(append(b, chunk("IDAT", z.Bytes())...), chunk("IEND", nil)...)
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) { clear(p); return len(p), nil }

// jpegOf has a whole progressive head and as many scans as fit, each of which
// goes over all of the picture with a few bytes.
func jpegOf(w, h uint16, size int) []byte {
	seg := func(marker byte, data ...byte) []byte {
		return append([]byte{0xff, marker, byte((len(data) + 2) >> 8), byte(len(data) + 2)}, data...)
	}
	b := []byte{0xff, 0xd8}
	b = append(b, seg(0xdb, append([]byte{0}, bytes.Repeat([]byte{1}, 64)...)...)...)
	b = append(b, seg(0xc2, 8, byte(h>>8), byte(h), byte(w>>8), byte(w), 1, 1, 0x11, 0)...)
	// One code of one bit each: DC of nothing, AC "the band ends for 16384 blocks and more".
	counts := append([]byte{1}, make([]byte, 15)...)
	b = append(b, seg(0xc4, append(append([]byte{0x00}, counts...), 0)...)...)
	b = append(b, seg(0xc4, append(append([]byte{0x10}, counts...), 0xe0)...)...)
	b = append(b, seg(0xda, 1, 1, 0, 0, 0, 0)...)
	b = append(b, make([]byte, min((int(w)+7)/8*((int(h)+7)/8)/8+1, size))...)
	blocks := (int(w) + 7) / 8 * ((int(h) + 7) / 8)
	scan := append(seg(0xda, 1, 1, 0, 1, 63, 0), make([]byte, (blocks/16384+1)*2)...)
	for len(b)+len(scan)+2 < size {
		b = append(b, scan...)
	}
	return append(b, 0xff, 0xd9)
}

func riff(kind string, data []byte) []byte {
	if len(data)%2 == 1 {
		data = append(data, 0)
	}
	body := append([]byte("WEBP"+kind), binary.LittleEndian.AppendUint32(nil, uint32(len(data)))...)
	body = append(body, data...)
	return append(append([]byte("RIFF"), binary.LittleEndian.AppendUint32(nil, uint32(len(body)))...), body...)
}

// webpOf is lossless with one colour: its codes have no bits, so a picture of
// any size takes 20 bytes.
func webpOf(w, h uint32) []byte {
	var out []byte
	var acc uint64
	var n uint
	put := func(v uint64, bits uint) {
		acc |= v << n
		for n += bits; n >= 8; n -= 8 {
			out = append(out, byte(acc))
			acc >>= 8
		}
	}
	put(0x2f, 8)
	put(uint64(w-1), 14)
	put(uint64(h-1), 14)
	put(1, 1) // alpha
	put(0, 3)
	put(0, 1) // no transform
	put(0, 1) // no colour cache
	put(0, 1) // no meta codes
	for range 5 {
		put(1, 1) // a simple code
		put(0, 1) // of one symbol
		put(0, 1) // of one bit
		put(0, 1)
	}
	put(0, 32)
	return riff("VP8L", out)
}

type entry struct {
	w, h         byte
	data         []byte
	size, offset uint32 // where they are not those of data
}

func icoOf(count uint16, list ...entry) []byte {
	b := []byte{0, 0, 1, 0, byte(count), byte(count >> 8)}
	at := uint32(6 + 16*len(list))
	var bodies []byte
	for _, e := range list {
		size, offset := uint32(len(e.data)), at+uint32(len(bodies))
		if e.size != 0 {
			size = e.size
		}
		if e.offset != 0 {
			offset = e.offset
		}
		b = append(b, e.w, e.h, 0, 0, 1, 0, 32, 0)
		b = binary.LittleEndian.AppendUint32(binary.LittleEndian.AppendUint32(b, size), offset)
		bodies = append(bodies, e.data...)
	}
	return append(b, bodies...)
}

func bmpOf(w, h int32, bits uint16, compression, used uint32, body int) []byte {
	b := binary.LittleEndian.AppendUint32(nil, 40)
	b = binary.LittleEndian.AppendUint32(binary.LittleEndian.AppendUint32(b, uint32(w)), uint32(h))
	b = binary.LittleEndian.AppendUint16(binary.LittleEndian.AppendUint16(b, 1), bits)
	for _, v := range []uint32{compression, 0, 0, 0, used, 0} {
		b = binary.LittleEndian.AppendUint32(b, v)
	}
	return append(b, bytes.Repeat([]byte{0x7f}, body)...)
}

// sharedIco has as many entries as there can be, all of them the same picture.
func sharedIco(count int, data []byte) []byte {
	list := slices.Repeat([]entry{{w: 0, h: 0, size: uint32(len(data)), offset: uint32(6 + 16*count)}}, count)
	return append(icoOf(uint16(count), list...), data...)
}

func hostile(size int) map[string][]byte {
	small := pngBytes(64, 64, 8, 6, 0)
	junk := bytes.Repeat([]byte("ab\x00\xff"), 1000)
	text := func(n int) []byte {
		var z bytes.Buffer
		pack := zlib.NewWriter(&z)
		_, _ = io.CopyN(pack, zeros{}, int64(n))
		_ = pack.Close()
		return z.Bytes()
	}
	return map[string][]byte{
		"empty": {}, "one byte": {0x89}, "junk": junk,
		"html":           []byte("<!doctype html><script>alert(1)</script>"),
		"svg":            []byte(`<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" width="96" height="96"/>`),
		"svg after xml":  []byte(`<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>`),
		"gif":            append([]byte("GIF89a\xff\xff\xff\xff\x80\x00\x00"), make([]byte, 60)...),
		"html after png": append([]byte("\x89PNG\r\n\x1a\n"), "<html><script>alert(1)</script>"...),

		"png zero wide": pngBytes(0, 64, 8, 6, 0), "png zero high": pngBytes(64, 0, 8, 6, 0),
		"png widest": pngBytes(1<<31-1, 1<<31-1, 1, 0, 0)[:200], "png over int": pngBytes(1<<32-1, 1<<32-1, 1, 0, 0)[:200],
		"png 65535": pngBytes(65535, 65535, 1, 0, 0), "png 16 bit": pngBytes(5000, 5000, 16, 6, 0),
		"png interlaced": pngBytes(5000, 5000, 16, 6, 1), "png line": pngBytes(1<<24, 1, 8, 6, 0), "png column": pngBytes(1, 1<<24, 8, 6, 0),
		"png cut": small[:len(small)/2], "png no data": append(slices.Clone(small[:33]), chunk("IEND", nil)...),
		"png palette too long": pngBytes(64, 64, 8, 3, 0, chunk("PLTE", make([]byte, 3*70000))), "png no palette": pngBytes(64, 64, 8, 3, 0),
		"png chunk too long": append(slices.Clone(small[:33]), 0xff, 0xff, 0xff, 0xff, 'I', 'D', 'A', 'T'),
		"png text bomb":      pngBytes(64, 64, 8, 6, 0, chunk("zTXt", append([]byte("a\x00\x00"), text(1<<28)...))),
		"png profile bomb":   pngBytes(64, 64, 8, 6, 0, chunk("iCCP", append([]byte("a\x00\x00"), text(1<<28)...))),
		"png many chunks":    pngBytes(64, 64, 8, 6, 0, bytes.Repeat(chunk("tEXt", nil), size/12-100)),
		"png many empty":     append(append(slices.Clone(small[:33]), bytes.Repeat(chunk("IDAT", nil), size/12-100)...), small[33:]...),

		"jpeg 65535": jpegOf(65535, 65535, 2000), "jpeg zero": jpegOf(0, 0, 2000), "jpeg scans": jpegOf(2000, 2000, size), "jpeg small scans": jpegOf(1024, 1024, size),
		"jpeg largest scans": jpegOf(maxSide, maxSide, size),
		"jpeg cut":           jpegOf(512, 512, 2000)[:100], "jpeg comments": append([]byte{0xff, 0xd8}, bytes.Repeat([]byte{0xff, 0xfe, 0, 2}, size/4-10)...),

		"png largest": pngBytes(maxSide, maxSide, 16, 6, 0), "png largest interlaced": pngBytes(maxSide, maxSide, 16, 6, 1), "webp largest": webpOf(maxSide, maxSide),
		"webp 16384": webpOf(16384, 16384), "webp 5000": webpOf(5000, 5000), "webp cut": webpOf(64, 64)[:22],
		"webp lossy":    riff("VP8 ", append([]byte{0x10, 0, 0, 0x9d, 1, 0x2a, 0xff, 0x3f, 0xff, 0x3f}, make([]byte, 100)...)),
		"webp canvas":   riff("VP8X", []byte{0x10, 0, 0, 0, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff}),
		"webp too long": append([]byte("RIFF\xff\xff\xff\xffWEBPVP8L\xff\xff\xff\xff"), 0x2f, 0xff, 0xff, 0xff, 0xff),

		"ico none": icoOf(0), "ico count": icoOf(65535), "ico cut": icoOf(1, entry{16, 16, small, 0, 0})[:12],
		"ico zero sizes": icoOf(1, entry{0, 0, nil, 0, 0}), "ico offset 0": icoOf(1, entry{16, 16, small, 0, 1}),
		"ico outside":        icoOf(1, entry{16, 16, small, 0, 1 << 30}),
		"ico overflow":       icoOf(1, entry{16, 16, small, 1<<32 - 1, 1<<32 - 1}),
		"ico size overflow":  icoOf(1, entry{16, 16, small, 1<<32 - 22, 22}),
		"ico itself":         icoOf(1, entry{16, 16, icoOf(1, entry{16, 16, small, 0, 0}), 0, 0}),
		"ico huge png":       icoOf(1, entry{16, 16, pngBytes(5000, 5000, 16, 6, 0), 0, 0}),
		"ico many huge png":  sharedIco(4000, pngBytes(2048, 2048, 8, 6, 0)),
		"ico many largest":   sharedIco(64, pngBytes(maxSide, maxSide, 16, 6, 0)),
		"ico bmp zero":       icoOf(1, entry{16, 16, bmpOf(0, 0, 32, 0, 0, 100), 0, 0}),
		"ico bmp negative":   icoOf(1, entry{16, 16, bmpOf(-16, -32, 32, 0, 0, 2000), 0, 0}),
		"ico bmp lowest":     icoOf(1, entry{16, 16, bmpOf(-1<<31, -1<<31, 32, 0, 0, 2000), 0, 0}),
		"ico bmp huge":       icoOf(1, entry{16, 16, bmpOf(1<<30, 1<<30, 32, 0, 0, 2000), 0, 0}),
		"ico bmp int wraps":  icoOf(1, entry{16, 16, bmpOf(1<<31-1, 1<<31-2, 32, 0, 0, 2000), 0, 0}),
		"ico bmp short":      icoOf(1, entry{64, 64, bmpOf(64, 128, 32, 0, 0, 10), 0, 0}),
		"ico bmp palette":    icoOf(1, entry{16, 16, bmpOf(16, 32, 8, 0, 1<<32-1, 3000), 0, 0}),
		"ico bmp no palette": icoOf(1, entry{16, 16, bmpOf(16, 32, 8, 0, 0, 20), 0, 0}),
		"ico bmp 1 colour":   icoOf(1, entry{16, 16, bmpOf(16, 32, 8, 0, 1, 700), 0, 0}), // its points are colour 127
		"ico bmp 13 bits":    icoOf(1, entry{16, 16, bmpOf(16, 32, 13, 0, 0, 2000), 0, 0}),
		"ico bmp 0 bits":     icoOf(1, entry{16, 16, bmpOf(16, 32, 0, 0, 0, 2000), 0, 0}),
		"ico bmp packed":     icoOf(1, entry{16, 16, bmpOf(16, 32, 8, 1, 0, 2000), 0, 0}),
		"ico bmp odd high":   icoOf(1, entry{16, 16, bmpOf(16, 1, 32, 0, 0, 2000), 0, 0}),
		"ico bmp head 0":     icoOf(1, entry{16, 16, make([]byte, 100), 0, 0}),
		"ico bmp head long":  icoOf(1, entry{16, 16, append([]byte{0xff, 0xff, 0xff, 0xff}, bmpOf(16, 32, 32, 0, 0, 2000)[4:]...), 0, 0}),
		"long text":          []byte(strings.Repeat("<p>", size/3)),
	}
}

// Nothing of these becomes a picture, takes long or takes much.
func TestHostilePictures(t *testing.T) {
	for name, data := range hostile(maxBytes) {
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)
		began := time.Now()
		out, err := Make(data)
		took := time.Since(began)
		runtime.ReadMemStats(&after)
		if mb := (after.TotalAlloc - before.TotalAlloc) >> 20; took > 3*time.Second || mb > 200 {
			t.Errorf("%s: %v, %d MB, %v", name, took, mb, err)
		}
		if err == nil {
			c, err := png.DecodeConfig(bytes.NewReader(out))
			t.Errorf("%s: a picture of it: %v %v", name, c, err)
		}
	}
}
