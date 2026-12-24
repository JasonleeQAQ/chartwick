package server

import (
	"fmt"
	"strings"
	"testing"

	"chartwick/internal/alerts"
)

func TestOneLetterForManyShares(t *testing.T) {
	one := alerts.LogEntry{ID: "ev_1", Symbol: "US:SPY", TF: "1D", Message: "SPY moving up\nsecond line", FiredAt: 1_797_000_000}
	if m := AlertMail([]alerts.LogEntry{one}); m.ID != "ev_1" || m.Subject != "US:SPY, 1D: SPY moving up" || !strings.HasPrefix(m.Text, one.Message+"\n\nUS:SPY, 1D\n") {
		t.Errorf("one: %+v", m)
	}
	two := one
	two.ID, two.Symbol, two.Message = "ev_2", "US:META", "META moving down"
	m := AlertMail([]alerts.LogEntry{one, two})
	if m.Subject != "2 alerts: SPY, META" || !strings.Contains(m.Text, "second line\n\nUS:META, ") || !strings.HasSuffix(m.Text, "META moving down") {
		t.Errorf("two: %+v", m)
	}
	var many []alerts.LogEntry
	for i := range maxMailed + 5 {
		e := one
		e.Name, e.Symbol = "Mine", fmt.Sprint("US:S", i)
		many = append(many, e)
	}
	if m := AlertMail(many); m.Subject != "Mine: 205 alerts: S0, S1, S2, S3, S4, S5, S6, S7, …" || !strings.HasSuffix(m.Text, "\n\n… and 5 more") {
		t.Errorf("many: %s … %s", m.Subject, m.Text[len(m.Text)-40:])
	}
}
