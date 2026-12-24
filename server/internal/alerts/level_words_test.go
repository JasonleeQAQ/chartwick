package alerts

import (
	"encoding/json"
	"strings"
	"testing"
)

const fibDoc = "layout~US:SPY"

// fibIn is a document with a drawing from 90 up to 100, whose level 0.5 is at 95.
func fibIn(mod int, data string) json.RawMessage {
	return json.RawMessage(`{"v":1,"items":[{"id":"f","tool":"fib","mod":` + string(rune('0'+mod)) + `,"points":[{"t":1,"p":90},{"t":2,"p":100}],"style":{"levels":{"l2":{"on":false}}}` + data + `}]}`)
}

func onFib(levels []float64, level float64, message string) UpsertInput {
	in := on("US:SPY", "", TriggerEvery, Condition{Left: price(), Op: OpCrossing, Right: &Operand{Type: SrcDrawing, Drawing: &Drawing{
		DocID: fibDoc, ID: "f", Tool: "fib", Shape: ShapeLevels, Mod: 1, Points: []Anchor{{T: 1, P: 90}, {T: 2, P: 100}}, Level: &level, Levels: levels,
	}}})
	in.Message = message
	return in
}

func TestWordsOfALevel(t *testing.T) {
	b := newBench(t)
	any := b.create(onFib([]float64{0, 0.5, 1}, 0.5, "{{level.text}}|{{position.level}}"))
	one := b.create(onFib(nil, 0.5, "{{level.text}}"))
	plain := b.create(func() UpsertInput {
		in := on("US:SPY", "", TriggerEvery, cond(OpCrossing, 95))
		in.Message = "{{level.text}}"
		return in
	}())
	messages := func(from, to float64) map[string]string {
		t.Helper()
		b.steps(from)
		out := map[string]string{}
		b.setClock(b.at.Add(1e9))
		for _, e := range b.OnQuote("US:SPY", to) {
			out[e.AlertID] = e.Message
		}
		return out
	}
	if got := messages(94, 96); got[any.ID] != "|0.5" || got[one.ID] != "" && !strings.Contains(got[one.ID], "crossing") || got[plain.ID] != "{{level.text}}" {
		t.Errorf("without words: %q", got)
	}
	// l2 is not shown: its words are not told either.
	b.FollowDrawings(fibDoc, 0, fibIn(2, `,"data":{"texts":{"l3":" buy \"here\" \n","l2":"hidden","l0":"top","l6":7}}`), false)
	if got := messages(94, 96); got[any.ID] != `buy "here"|0.5` || got[one.ID] != `buy "here"` {
		t.Errorf("with words: %q", got)
	}
	if got := messages(96, 101); got[any.ID] != "top|0, 0.236" {
		t.Errorf("at another level: %q", got)
	}
	b.reopen()
	if got := messages(96, 94); got[any.ID] != `buy "here"|0.5` {
		t.Errorf("after a restart: %q", got)
	}
	for _, data := range []string{`,"data":7`, `,"data":{"texts":"x"}`, ``} {
		b.FollowDrawings(fibDoc, 0, fibIn(3, data), false)
		if d := b.get(any.ID).Conditions[0].Right.Drawing; d.Texts != nil || d.Mod != 3 {
			t.Errorf("%s: %+v", data, d)
		}
	}
}

func TestWordsAreText(t *testing.T) {
	f := facts{onLevel: true, words: `buy "here"`}
	body, format := f.webhookBody(`{"at":"{{level.text}}"}`)
	var got map[string]string
	if err := json.Unmarshal([]byte(body), &got); err != nil || got["at"] != f.words || !strings.HasPrefix(format, "application/json") {
		t.Errorf("%s %s %v", body, format, err)
	}
	long := tidyWords([]Words{{0, strings.Repeat("价", 300)}, {0.5, " \n "}})
	if len(long) != 1 || len([]rune(long[0].Text)) != maxLevelText {
		t.Errorf("%+v", long)
	}
}

// New words are no other alert: a crossing that has begun is not forgotten. Where a
// version that does not know them has left them out, the next save brings them back.
func TestWordsLeaveTheAlertAsItIs(t *testing.T) {
	b := newBench(t)
	a := b.create(onFib([]float64{0, 0.5, 1}, 0.5, ""))
	b.steps(94)
	b.FollowDrawings(fibDoc, 0, fibIn(2, `,"data":{"texts":{"l3":"half"}}`), false)
	if n := b.steps(96); n != 1 {
		t.Errorf("%d fired after a word was written", n)
	}
	b.Manager.mu.Lock()
	b.Manager.alerts[0].Conditions[0].Right.Drawing.Texts = nil
	b.Manager.mu.Unlock()
	b.FollowDrawings(fibDoc, 0, fibIn(2, `,"data":{"texts":{"l3":"half"}}`), false)
	if d := b.get(a.ID).Conditions[0].Right.Drawing; len(d.Texts) != 1 || d.Texts[0].Text != "half" {
		t.Errorf("%+v", d)
	}
}
