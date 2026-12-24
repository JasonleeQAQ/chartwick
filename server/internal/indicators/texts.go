package indicators

import (
	"slices"
	"strings"
	"unicode/utf8"
)

// A script holds a long text once and can name it ten thousand times, in the
// cells of a table or the comments of its orders. As JSON it would be there
// as often, and take gigabytes that no limit of the run counts.
const (
	maxShownText   = 16 << 10 // bytes of one text
	maxShownTexts  = 8 << 20  // of all in a result
	maxInputsTexts = 1 << 20  // of all of a script's inputs
)

// room is how many bytes of texts still fit.
type room int

// cut shortens s to what may be shown; it is empty once there is no room.
func (r *room) cut(s *string) {
	n := min(maxShownText, int(*r))
	if len(*s) > n {
		for n > 0 && !utf8.RuneStart((*s)[n]) {
			n--
		}
		*s = strings.Clone((*s)[:n]) // else the whole of it stays
	}
	*r -= room(len(*s))
}

func (l *TextLook) bound(r *room) { r.cut(&l.Tooltip) }

// boundTexts cuts the texts of a new result.
func (res *RunResult) boundTexts() {
	r := room(maxShownTexts)
	r.cut(&res.Title)
	r.cut(&res.Short)
	for i := range res.Plots {
		r.cut(&res.Plots[i].Title)
	}
	for i := range res.Candles {
		r.cut(&res.Candles[i].Title)
	}
	for i := range res.Hlines {
		r.cut(&res.Hlines[i].Title)
	}
	for i := range res.Fills {
		r.cut(&res.Fills[i].Title)
	}
	for _, set := range [][]ColorRuns{res.BgColors, res.BarColors} {
		for i := range set {
			r.cut(&set[i].Title)
		}
	}
	for i := range res.AlertConditions {
		r.cut(&res.AlertConditions[i].Title)
		r.cut(&res.AlertConditions[i].Message)
	}
	for i := range res.Shapes {
		s := &res.Shapes[i]
		r.cut(&s.Title)
		r.cut(&s.Char)
		r.cut(&s.Text)
	}
	if s := res.Strategy; s != nil {
		if s.Open != nil {
			r.cut(&s.Open.EntryID)
		}
		for i := len(s.Orders) - 1; i >= 0; i-- { // the newest first
			r.cut(&s.Orders[i].ID)
			r.cut(&s.Orders[i].Comment)
		}
	}
	for i := range res.Labels {
		r.cut(&res.Labels[i].Text)
		res.Labels[i].bound(&r)
	}
	for i := range res.Boxes {
		r.cut(&res.Boxes[i].Text)
		res.Boxes[i].bound(&r)
	}
	for _, t := range res.Tables {
		for i := range t.Cells {
			r.cut(&t.Cells[i].Text)
			t.Cells[i].bound(&r)
		}
	}
	for i := range res.Tiles {
		res.Tiles[i].bound(&r)
	}
	for i := len(res.AlertEvents) - 1; i >= 0; i-- {
		r.cut(&res.AlertEvents[i].Title)
		r.cut(&res.AlertEvents[i].Message)
	}
	for i := len(res.Logs) - 1; i >= 0; i-- {
		r.cut(&res.Logs[i].Msg)
	}
	res.texts = int64(maxShownTexts - r)
}

func inputTexts(list []InputSpec) (n int64) {
	for i := range list {
		in := &list[i]
		n += int64(256 + len(in.Title) + len(in.Group) + len(in.Inline) + len(in.Tooltip))
		for _, v := range []any{in.Default, in.Value} {
			if s, ok := v.(string); ok {
				n += int64(len(s))
			}
		}
		for _, o := range in.Options {
			n += int64(16 + len(o))
		}
	}
	return n
}

// boundInputs cuts the texts of a script's inputs.
func boundInputs(list []InputSpec) {
	r := room(maxInputsTexts)
	for i := range list {
		in := &list[i]
		for _, s := range []*string{&in.Title, &in.Group, &in.Inline, &in.Tooltip} {
			r.cut(s)
		}
		for _, v := range []*any{&in.Default, &in.Value} {
			if s, ok := (*v).(string); ok {
				r.cut(&s)
				*v = s
			}
		}
		if len(in.Options) > 0 && in.Kind != "source" {
			in.Options = slices.Clone(in.Options) // they are the script's
			for k := range in.Options {
				r.cut(&in.Options[k])
			}
		}
	}
}
