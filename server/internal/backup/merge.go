package backup

import (
	"bytes"
	"encoding/json"
	"maps"
	"slices"

	"chartwick/internal/state"
)

func mergePrefs(now, in state.Prefs, exact bool) state.Prefs {
	out := maps.Clone(now)
	if exact {
		out = state.Prefs{}
		if f, ok := now[state.PrefFlags]; ok {
			out[state.PrefFlags] = f
		}
	}
	maps.Copy(out, in)
	return out
}

// mergeLists puts the lists of a file in the places of those with their ids,
// and the others after them.
func mergeLists(now, in []state.Watchlist, exact bool) []state.Watchlist {
	if exact && len(in) > 0 {
		return slices.Clone(in)
	}
	out := slices.Clone(now)
	for _, l := range in {
		if at := slices.IndexFunc(out, func(w state.Watchlist) bool { return w.ID == l.ID }); at >= 0 {
			out[at] = l
		} else {
			out = append(out, l)
		}
	}
	return out
}

func sameJSON(a, b json.RawMessage) bool {
	var x, y any
	if json.Unmarshal(a, &x) != nil || json.Unmarshal(b, &y) != nil {
		return false
	}
	p, _ := json.Marshal(x)
	q, _ := json.Marshal(y)
	return bytes.Equal(p, q)
}
