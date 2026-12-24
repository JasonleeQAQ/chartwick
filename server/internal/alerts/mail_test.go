package alerts

import "testing"

func TestAlertsByMail(t *testing.T) {
	b := newBench(t)
	a := b.create(on("US:SPY", "", TriggerEvery, cond(OpCrossing, 100)))
	if _, err := b.Bulk(ActionEmail, []string{a.ID}); err != nil || !b.get(a.ID).Notify.Email {
		t.Fatalf("not marked: %v", err)
	}
	b.OnQuote("US:SPY", 99)
	if e := b.OnQuote("US:SPY", 101); len(e) != 1 || e[0].Email != nil || e[0].Notify.Email {
		t.Fatalf("without a mail server: %+v", e)
	}
	var told []LogEntry
	var done []func(WebhookResult)
	b.Manager.email = func(l []LogEntry, f func(WebhookResult)) { told, done = append(told, l...), append(done, f) }
	b.OnQuote("US:SPY", 99)
	b.OnQuote("US:SPY", 101)
	if len(told) != 2 || told[0].Email == nil || told[0].Email.Status != webhookPending {
		t.Fatalf("told %+v", told)
	}
	done[0](WebhookResult{Status: webhookOK, Code: 250})
	if l := b.Log(10); l[1].Email.Status != webhookOK || l[0].Email.Status != webhookPending || told[0].Email.Status != webhookPending {
		t.Errorf("log %+v", l)
	}
	b.reopen() // the second one was on its way
	if l := b.Log(10); l[0].Email.Status != webhookFailed || l[0].Email.Error != "interrupted" || l[1].Email.Status != webhookOK {
		t.Errorf("after a restart %+v %+v", l[0].Email, l[1].Email)
	}
}
