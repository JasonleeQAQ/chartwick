package indicators

import (
	"bytes"
	"math"
	"strconv"
)

// FloatSeries marshals a float64 slice with NaN/Inf encoded as JSON null.
type FloatSeries []float64

func (fs FloatSeries) MarshalJSON() ([]byte, error) {
	if fs == nil {
		return []byte("null"), nil
	}
	var buf bytes.Buffer
	buf.Grow(len(fs)*8 + 2)
	buf.WriteByte('[')
	var tmp [32]byte
	for i, v := range fs {
		if i > 0 {
			buf.WriteByte(',')
		}
		if math.IsNaN(v) || math.IsInf(v, 0) {
			buf.WriteString("null")
			continue
		}
		if v == 0 {
			v = 0 // normalize -0
		}
		b := strconv.AppendFloat(tmp[:0], v, 'g', 10, 64)
		buf.Write(b)
	}
	buf.WriteByte(']')
	return buf.Bytes(), nil
}

// ColorSeries marshals a color string slice with empty strings encoded as JSON null.
type ColorSeries []string

func (cs ColorSeries) MarshalJSON() ([]byte, error) {
	if cs == nil {
		return []byte("null"), nil
	}
	var buf bytes.Buffer
	buf.Grow(len(cs)*12 + 2)
	buf.WriteByte('[')
	for i, c := range cs {
		if i > 0 {
			buf.WriteByte(',')
		}
		if c == "" {
			buf.WriteString("null")
		} else {
			buf.WriteByte('"')
			buf.WriteString(c)
			buf.WriteByte('"')
		}
	}
	buf.WriteByte(']')
	return buf.Bytes(), nil
}
