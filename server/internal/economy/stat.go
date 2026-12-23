package economy

import (
	"context"
	"encoding/json"
	"math"
	"slices"
	"strconv"

	"chartwick/internal/fetch"
)

const (
	mostGeo   = 400  // names of countries and groups; there are some 40
	mostTime  = 1000 // months; since 1990 there are 440
	mostDims  = 20
	mostNames = 100 // of the table itself and of its dimensions
)

// parseStat reads JSON-stat, which numbers the cells of a table with many
// dimensions one after the other. Each value is looked at once, and the names
// are only as many as the table says it has.
func parseStat(ctx context.Context, b *builder, body []byte) error {
	var value, dimension, ids, sizes json.RawMessage
	if err := fetch.Object(body, mostNames, func(name string, dec *json.Decoder) error {
		var skipped json.RawMessage
		to := any(&skipped)
		switch name {
		case "value":
			to = &value
		case "dimension":
			to = &dimension
		case "id":
			to = &ids
		case "size":
			to = &sizes
		}
		return known(dec.Decode(to))
	}); err != nil {
		return err
	}
	id, err := fetch.List[string](ids, mostDims)
	if err != nil {
		return known(err)
	}
	size, err := fetch.List[int](sizes, mostDims)
	if err != nil {
		return known(err)
	}
	if len(id) != len(size) {
		return fetch.Broken("not the table that is known")
	}
	stride, long := map[string]int{}, map[string]int{}
	all := 1
	for i := len(id) - 1; i >= 0; i-- {
		most := 1
		switch id[i] {
		case "geo":
			most = mostGeo
		case "time":
			most = mostTime
		}
		if size[i] < 1 || size[i] > most || stride[id[i]] > 0 {
			return fetch.Broken("more than was asked for")
		}
		stride[id[i]], long[id[i]] = all, size[i]
		all *= size[i]
	}
	if stride["geo"] == 0 || stride["time"] == 0 {
		return fetch.Broken("neither countries nor months")
	}
	places := map[string]map[string]int{}
	if err := fetch.Object(dimension, mostNames, func(name string, dec *json.Decoder) error {
		var d struct {
			Category struct {
				Index json.RawMessage `json:"index"`
			} `json:"category"`
		}
		if err := dec.Decode(&d); err != nil {
			return known(err)
		}
		if name != "geo" && name != "time" {
			return nil
		}
		at := map[string]int{}
		places[name] = at
		return fetch.Object(d.Category.Index, long[name], func(of string, dec *json.Decoder) error {
			var i int
			if err := dec.Decode(&i); err != nil || i < 0 || i >= long[name] {
				return fetch.Broken("a place that is not in the table")
			}
			at[of] = i
			return nil
		})
	}); err != nil {
		return err
	}
	cells := make([]float64, all)
	for i := range cells {
		cells[i] = math.NaN()
	}
	if err := fetch.Object(value, all, func(name string, dec *json.Decoder) error {
		var v *float64
		if err := dec.Decode(&v); err != nil {
			return known(err)
		}
		if i, err := strconv.Atoi(name); err == nil && i >= 0 && i < all && v != nil {
			cells[i] = *v
		}
		return nil
	}); err != nil {
		return err
	}
	// The euro area as it is now, EA21, comes last and stands for the older ones.
	areas := make([]string, 0, len(places["geo"]))
	for area := range places["geo"] {
		areas = append(areas, area)
	}
	slices.Sort(areas)
	for _, area := range areas {
		if err := ctx.Err(); err != nil {
			return err
		}
		for month, j := range places["time"] {
			b.add(area, month, cells[places["geo"][area]*stride["geo"]+j*stride["time"]])
		}
	}
	if len(b.values) == 0 {
		return fetch.Broken("no values")
	}
	return nil
}

func known(err error) error {
	if err != nil {
		return fetch.Broken("not the table that is known")
	}
	return nil
}
