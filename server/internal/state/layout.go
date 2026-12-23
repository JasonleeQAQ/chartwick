package state

import "encoding/json"

// LayoutDoc is a docs-store document of kind "layout" as the server writes
// one: on first start and in the migration. After that the front end owns it.
type LayoutDoc struct {
	Name   string      `json:"name"`
	Grid   string      `json:"grid"`
	Sync   LayoutSync  `json:"sync"`
	Active int         `json:"active"`
	Charts []ChartCell `json:"charts"`
	// Theme is the theme a saved v1 layout was stored with. Themes are a
	// preference now (prefs.theme); it is kept so that nothing is lost.
	Theme string `json:"theme,omitempty"`
}

// LayoutSync is what the charts of a layout share.
type LayoutSync struct {
	Symbol    bool `json:"symbol"`
	Interval  bool `json:"interval"`
	Crosshair bool `json:"crosshair"`
	Time      bool `json:"time"`
	Range     bool `json:"range"`
	Drawings  bool `json:"drawings"`
}

// ChartCell is one chart of a layout.
type ChartCell struct {
	ID         string                       `json:"id"`
	Symbol     string                       `json:"symbol"`
	TF         string                       `json:"tf"`
	Type       string                       `json:"type"`
	Indicators []map[string]json.RawMessage `json:"indicators"`
}

func singleChart(name, symbol, tf string) LayoutDoc {
	return LayoutDoc{
		Name: name,
		Grid: "1",
		Charts: []ChartCell{{
			ID: "c1", Symbol: symbol, TF: tf, Type: "candles",
			Indicators: []map[string]json.RawMessage{},
		}},
	}
}
