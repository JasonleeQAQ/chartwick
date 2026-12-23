package indicators

import (
	"math"

	"candle/pine"
)

// barTimes finds the times of bars by their index, Unix seconds. A bar beyond
// the last, or before the first, is that one and dx bars from it.
type barTimes []int64

func (at barTimes) of(x int) (t int64, dx int) {
	n := len(at)
	switch {
	case x >= 0 && x < n:
		return at[x], 0
	case x < 0:
		return at[0], x
	}
	return at[n-1], x - (n - 1)
}

func (at barTimes) line(seg pine.Segment) (LineObject, bool) {
	if len(at) == 0 || !seg.HasEndpoints() {
		return LineObject{}, false
	}
	t1, dx1 := at.of(seg.X1)
	t2, dx2 := at.of(seg.X2)
	w := seg.Width
	if w <= 0 {
		w = 1
	}
	return LineObject{
		T1:      t1,
		DX1:     dx1,
		Y1:      seg.Y1,
		T2:      t2,
		DX2:     dx2,
		Y2:      seg.Y2,
		Color:   packFloatToCSS(seg.Color, false),
		Style:   lineStyleName(seg.Style),
		Width:   w,
		Extend:  extendName(seg.Extend),
		Overlay: seg.Overlay,
	}, true
}

func (at barTimes) lines(m *pine.Machine) (lines []LineObject) {
	for _, seg := range m.Lines() {
		if l, ok := at.line(seg); ok {
			lines = append(lines, l)
		}
	}
	return lines
}

func (at barTimes) labels(m *pine.Machine) (labels []LabelObject) {
	for _, lb := range m.Labels() {
		if lb.YLoc == pine.LocAbsolute && (math.IsNaN(lb.Y) || math.IsInf(lb.Y, 0)) {
			continue
		}
		t, dx := at.of(lb.X)
		labels = append(labels, LabelObject{
			T:         t,
			DX:        dx,
			Y:         finite(lb.Y),
			YLoc:      locationName(lb.YLoc),
			Text:      lb.Text,
			Style:     labelStyleName(lb.Style),
			Color:     packFloatToCSS(lb.Color, false),
			TextColor: packFloatToCSS(lb.TextColor, false),
			Size:      sizeName(lb.Size),
			TextAlign: textAlign(lb.TextAlign),
			Overlay:   lb.Overlay,
			TextLook:  textLook(lb.TextLook),
		})
	}
	return labels
}

func (at barTimes) boxes(m *pine.Machine) (boxes []BoxObject) {
	for _, bx := range m.Boxes() {
		if math.IsInf(bx.Top, 0) || math.IsInf(bx.Bottom, 0) {
			continue
		}
		t1, dx1 := at.of(bx.Left)
		t2, dx2 := at.of(bx.Right)
		o := BoxObject{
			T1:          t1,
			DX1:         dx1,
			T2:          t2,
			DX2:         dx2,
			Top:         bx.Top,
			Bottom:      bx.Bottom,
			Border:      packFloatToCSS(bx.Border, false),
			Bg:          packFloatToCSS(bx.Bg, false),
			BorderWidth: bx.BorderWidth,
			BorderStyle: lineStyleName(bx.BorderStyle),
			Overlay:     bx.Overlay,
			TextLook:    textLook(bx.TextLook),
		}
		if bx.Extend != pine.ExtendNone {
			o.Extend = extendName(bx.Extend)
		}
		if bx.Text != "" {
			o.Text, o.Wrap = bx.Text, bx.Wrap
			o.TextColor = packFloatToCSS(bx.TextColor, false)
			o.TextSize = sizeName(bx.TextSize)
			o.HAlign, o.VAlign = alignName(bx.HAlign), vAlignName(bx.VAlign)
		}
		boxes = append(boxes, o)
	}
	return boxes
}

func textLook(l pine.TextLook) TextLook {
	return TextLook{Tooltip: l.Tooltip, Mono: l.Mono, Bold: l.Format&pine.FormatBold != 0, Italic: l.Format&pine.FormatItalic != 0}
}

// textAlign is "" for the usual, the center.
func textAlign(a int) string {
	if name := alignName(a); name != "center" {
		return name
	}
	return ""
}
