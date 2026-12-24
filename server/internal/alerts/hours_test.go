package alerts

import (
	"encoding/json"
	"math"
	"os"
	"reflect"
	"testing"

	"chartwick/internal/provider"
)

// testdata/hours.json is the clock of holidays that the page is tested with too
// (chart/hours.test.ts): both must know the same.
func TestHoursOnHolidays(t *testing.T) {
	raw, err := os.ReadFile("testdata/hours.json")
	if err != nil {
		t.Fatal(err)
	}
	var want struct {
		First string
		Infos map[string]struct {
			Kind, DefaultSession string
			Hours                provider.Hours
		}
		Moments []struct {
			At, What string
			Is       map[string]struct {
				State string
				Bars  *float64
			}
		}
	}
	if err := json.Unmarshal(raw, &want); err != nil || len(want.Moments) < 20 {
		t.Fatal(len(want.Moments), err)
	}
	for sym, in := range want.Infos {
		info, err := provider.StaticInfo(sym)
		if err != nil || info.Kind != in.Kind || info.DefaultSession != in.DefaultSession || !reflect.DeepEqual(info.Hours, in.Hours) {
			t.Errorf("%s: %+v, %v; the table has %+v", sym, info.Hours, err, in.Hours)
		}
		if info.Kind == "crypto" {
			continue
		}
		regular, all, bars := openingsOf(sym, "15m+rth"), openingsOf(sym, "15m+eth"), openingsOf(sym, "15m")
		in15 := func(o *openings, at int64) bool {
			for _, day := range []int{o.dayAt(at), o.dayAt(at) + 1} {
				for _, w := range o.windows(day) {
					if at >= w.from && at < w.to {
						return true
					}
				}
			}
			return false
		}
		for _, m := range want.Moments {
			at, is := utcMs(m.At), m.Is[sym]
			if got := in15(all, at); got != (is.State != "closed") {
				t.Errorf("%s, %s (%s): open %v, want %s", sym, m.At, m.What, got, is.State)
			}
			if got := in15(regular, at); got != (is.State == "regular") && is.State != "holiday" {
				t.Errorf("%s, %s (%s): in regular hours %v, want %s", sym, m.At, m.What, got, is.State)
			}
			if n, ok := bars.from(utcMs(want.First), at); !ok || math.Floor(n) != *is.Bars {
				t.Errorf("%s, %s (%s): %v bars later, want %v", sym, m.At, m.What, n, *is.Bars)
			}
		}
	}
}
