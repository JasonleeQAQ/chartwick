package hub

import (
	"encoding/json"
	"fmt"
	"runtime"
	"strings"
	"testing"
)

// give hands c a message as the connection does.
func give(t *testing.T, c *client, text string) error {
	t.Helper()
	msg, err := readMessage([]byte(text))
	if err == nil {
		setIndicators(c, msg.Chart, msg.Indicators, msg.size)
	}
	return err
}

func (c *client) told() string {
	var out strings.Builder
	for len(c.send) > 0 {
		out.Write(<-c.send)
	}
	return out.String()
}

func newClient() *client {
	return &client{send: make(chan []byte, 1000), closed: make(chan struct{}), charts: map[string]*clientChart{}}
}

func TestInputsOfAConnectionAreLimited(t *testing.T) {
	c := newClient()
	full := func(id int, part string, n int) string {
		return fmt.Sprintf(`{"type":"sub_indicators","chart":"c%d","indicators":[{"key":"k","id":"x","inputs":{"a":[%s1]}}]}`, id, strings.Repeat(part+",", n))
	}
	if err := give(t, c, full(0, "{}", 100_000)); err == nil || !strings.Contains(err.Error(), "too many entries") {
		t.Errorf("a message of 100,000 maps: %v", err)
	}
	heap := func() uint64 {
		var m runtime.MemStats
		runtime.GC()
		runtime.ReadMemStats(&m)
		return m.HeapAlloc
	}
	before := heap()
	for i := range maxClientChartIDs {
		if err := give(t, c, full(i, "{}", 4_000)); err != nil {
			t.Fatal(err)
		}
	}
	if said := c.told(); !strings.Contains(said, "too large together") {
		t.Errorf("nothing said: %.200s", said)
	}
	if kept := (heap() - before) >> 20; kept > 8 {
		t.Errorf("%d MB kept", kept)
	}
	// What a chart had stays when the new ones are refused, and less is always taken.
	if ch := c.charts["c0"]; ch == nil || len(ch.subs) != 1 {
		t.Fatalf("%+v", ch)
	}
	_ = give(t, c, full(40, "{}", 1_900))
	c.told()
	if _ = give(t, c, full(0, "[]", 4_900)); len(c.charts["c0"].subs) != 1 || !strings.Contains(c.told(), "too large together") {
		t.Error("one that is refused took the others away")
	}
	if _ = give(t, c, `{"type":"sub_indicators","chart":"c0","indicators":[]}`); len(c.charts["c0"].subs) != 0 || c.told() != "" {
		t.Error("the indicators cannot be taken off")
	}
	c = newClient()
	for i := range 20 {
		_ = give(t, c, full(i, `"`+strings.Repeat("x", 1000)+`"`, 250))
	}
	if said := c.told(); !strings.Contains(said, "too large together") || len(c.charts) > 16 {
		t.Errorf("5 MB of text: %d charts, %.100s", len(c.charts), said)
	}
}

// Sixteen charts with 25 indicators each and many inputs are far from it.
func TestAFullPageIsTaken(t *testing.T) {
	c := newClient()
	inputs := map[string]any{}
	for i := range 40 {
		inputs[fmt.Sprintf("in_%d", i)] = "some text"
	}
	var subs []IndicatorSub
	for i := range maxChartIndicators {
		subs = append(subs, IndicatorSub{Key: fmt.Sprint(i), ID: "lib:sma", Inputs: inputs})
	}
	for i := range 16 {
		text, _ := json.Marshal(ClientMsg{Type: "sub_indicators", Chart: fmt.Sprint(i), Indicators: subs})
		if err := give(t, c, string(text)); err != nil {
			t.Fatal(err)
		}
	}
	if said := c.told(); said != "" || len(c.charts) != 16 || len(c.charts["15"].subs) != maxChartIndicators {
		t.Errorf("%d charts, %s", len(c.charts), said)
	}
}
