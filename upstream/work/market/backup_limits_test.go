package market

import (
	"context"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestAnEmptyListOfCboeIsNoCrash(t *testing.T) {
	for _, body := range []string{"\n", "DATE,OPEN,HIGH,LOW,CLOSE\n", "<html>"} {
		s := &sources{t: t, now: recorded, over: map[string]string{"naver.com": "", "sinajs": "", "cboe.com": body}}
		if bars, _ := s.backup().Klines(context.Background(), "CBOE:VIX", "1d", 0, 10); len(bars) > 0 {
			t.Errorf("%q: %+v", body, bars)
		}
	}
}

// endless is an answer that never stops; read counts what was taken of it.
type endless struct{ read int }

func (e *endless) Read(p []byte) (int, error) {
	if e.read > 10*backupMost {
		return 0, io.EOF
	}
	e.read += len(p)
	return len(p), nil
}

func (e *endless) Close() error { return nil }

func TestAnAnswerWithoutEndIsCutOff(t *testing.T) {
	body := &endless{}
	b := NewBackup(backupClient(t, func(r *http.Request) (*http.Response, error) {
		res := backupReply(200, nil)
		res.Body = body
		return res, nil
	}))
	if _, err := b.get(context.Background(), "https://finance.sina.com.cn/x", ""); err == nil || body.read > 2*backupMost {
		t.Errorf("%v after %d bytes", err, body.read)
	}
}

func TestKeptAnswersAreBounded(t *testing.T) {
	now := recorded
	b := NewBackup(nil)
	b.Clock = func() time.Time { return now }
	asked := map[string]int{}
	ask := func(key string) {
		_, _ = kept(b, key, time.Hour, func() (int, error) { asked[key]++; return 1, nil })
	}
	for i := range 3 * keptMost {
		now = now.Add(time.Millisecond)
		ask(fmt.Sprint(i))
		ask("in use")
	}
	if n := len(b.now.kept); n > keptMost {
		t.Errorf("%d answers kept", n)
	}
	if asked["in use"] != 1 {
		t.Errorf("what is in use was asked for %d times", asked["in use"])
	}
}

func TestNumbersThatAreNone(t *testing.T) {
	for _, s := range []string{"NaN", "Inf", "-inf", "1e999", "", "x"} {
		if v := backupNum(s); v != 0 {
			t.Errorf("%q: %v", s, v)
		}
	}
	if v := backupNum(" 1,234.5 "); math.Abs(v-1234.5) > 1e-9 || strings.Contains(fmt.Sprint(v), "e") {
		t.Error(v)
	}
}
