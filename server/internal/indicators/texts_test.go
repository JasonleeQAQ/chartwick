package indicators

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// One long text, shown thousands of times, must not make a result of
// hundreds of megabytes.
func TestLongTextsInAResult(t *testing.T) {
	e := newTestEngine(t, makeOscillatingBars(3000, 1_700_000_000_000, 60_000), 30*time.Second)
	run := func(src string) *RunResult {
		t.Helper()
		res, serr, err := e.Run(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Source: src, Limit: 3000})
		if serr != nil || err != nil {
			t.Fatal(serr, err)
		}
		return res
	}
	for name, src := range map[string]string{
		"table": `//@version=6
indicator("x")
if barstate.islast
    string s = str.repeat("é", 20000)
    t = table.new(position.top_left, 100, 50)
    for i = 0 to 99
        for j = 0 to 49
            t.cell(i, j, s, tooltip = s)
`,
		"orders": `//@version=6
strategy("x", pyramiding = 0)
var string s = str.repeat("x", 40000)
if bar_index % 2 == 0
    strategy.entry("a", strategy.long, comment = s)
else
    strategy.close("a", comment = s)
`,
		"inputs": "//@version=6\nindicator(\"x\")\nconst string s = \"" + strings.Repeat("x", 100_000) + "\"\n" +
			strings.Repeat("plot(input.int(1, \"A\", tooltip = s))\n", 60),
	} {
		data, err := json.Marshal(run(src))
		if err != nil {
			t.Fatal(err)
		}
		if len(data) > 12<<20 {
			t.Errorf("%s: %d MB", name, len(data)>>20)
		}
		if !strings.Contains(string(data), strings.Repeat("x", 9999)) && !strings.Contains(string(data), strings.Repeat("é", 5000)) {
			t.Errorf("%s: nothing is left of the text", name)
		}
	}
	detail, _, err := e.StrategyDetail(t.Context(), RunRequest{Symbol: "BINANCE:BTCUSDT", TF: "1m", Limit: 3000,
		Source: "//@version=6\nstrategy(\"x\")\nif bar_index % 2 == 0\n    strategy.entry(\"a\", strategy.long, comment = str.repeat(\"x\", 15000) + str.tostring(bar_index))\nelse\n    strategy.close(\"a\")\n"})
	if err != nil || detail == nil {
		t.Fatal(detail, err)
	}
	if data, _ := json.Marshal(detail.Trades.Names); len(data) > 9<<20 || len(detail.Trades.Names) < 1000 {
		t.Errorf("%d names of %d MB", len(detail.Trades.Names), len(data)>>20)
	}
	res := run("//@version=6\nindicator(\"x\")\nlabel.new(bar_index, 1, \"as it is\", tooltip = \"this too\")\nplot(input.string(\"b\", options = [\"a\", \"b\"]) == \"b\" ? 1 : 0)\n")
	if l := res.Labels[0]; l.Text != "as it is" || l.Tooltip != "this too" || strings.Join(res.Inputs[0].Options, "") != "ab" || res.Inputs[0].Value != "b" {
		t.Errorf("%+v %+v", l, res.Inputs)
	}
	r, s := room(100), strings.Repeat("é", 80)
	if r.cut(&s); !utf8.ValidString(s) || len(s) != 100 || r != 0 {
		t.Errorf("%d bytes, %d left", len(s), r)
	}
}
