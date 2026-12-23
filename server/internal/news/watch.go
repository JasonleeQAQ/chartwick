package news

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"chartwick/internal/calendar"
	"chartwick/internal/company"
	"chartwick/internal/events"
	"chartwick/internal/happening"
)

const (
	tellFor  = 48 * 3600 // seconds after which a story is no news any more
	mostTold = 400       // stories looked at for one alert
	mostKeys = 4         // papers of one story that are remembered
	mostKept = 200       // answers kept
)

// told is the last answer about an alert, good until one of its feeds has
// another.
type told struct {
	count int
	found happening.Found
}

// Happened is what there is of what an alert waits for. It has what is old
// asked for and waits for nothing.
func (s *Service) Happened(_ context.Context, w happening.Watch) (found happening.Found) {
	f, wants, p := s.needs(w)
	if p != nil {
		return happening.Found{Problem: p}
	}
	switch w.Kind {
	case happening.Story:
		found = s.newStories(w, f, wants)
	case happening.Filing:
		found = s.newFilings(w, wants)
	case happening.Earnings:
		return s.reportsAhead(w)
	case happening.Results:
		return s.results(w, wants)
	}
	found.Problem = s.silent(wants)
	return found
}

// needs are the feeds an alert waits for, or why there can be none.
func (s *Service) needs(w happening.Watch) (f Flow, wants []want, p *happening.Problem) {
	if w.Kind != happening.Story {
		if !slices.ContainsFunc(w.Symbols, func(sym string) bool { return company.Code(sym) != "" }) {
			return f, nil, problem(happening.NoCompany, "only US companies report and file here, and there is none among the symbols", "这里只有美国公司的财报和公告，所选品种里没有")
		}
		if w.Kind != happening.Earnings {
			wants = s.paced(s.of(w.Symbols, false, true, nil, 0))
		}
		return f, wants, nil
	}
	f = Flow{Langs: []string{"en", "zh"}, What: OnlyNews}
	if w.Flow == "" {
		if w.Lang != "" {
			f.Langs = []string{w.Lang}
		}
		age := s.c.Ages.List
		if len(w.Symbols) == 1 {
			age = max(s.c.Ages.Symbol, age/2)
		}
		return f, s.paced(s.of(w.Symbols, true, false, f.Langs, age)), nil
	}
	data, ok := s.c.Flow(w.Flow)
	if !ok {
		return f, nil, problem(happening.NoFlow, "the saved news flow was deleted", "已存的新闻流被删除了")
	}
	unread := problem(happening.NoFlow, "the saved news flow cannot be read", "已存的新闻流读不出来")
	var err error
	if _, f, err = ReadFlow(data); err != nil {
		return f, nil, unread
	}
	if f.Symbol == ChartSymbol {
		return f, nil, problem(happening.ChartFlow, "the news flow follows the symbol of the chart, which only a page knows", "这个新闻流跟随图表上的品种，服务器不知道是哪个")
	}
	if f.Symbol != "" && s.c.Normalize != nil {
		if f.Symbol, ok = s.c.Normalize(f.Symbol); !ok {
			return f, nil, unread
		}
	}
	if wants, _, err = s.wants(f); errors.Is(err, ErrList) {
		return f, nil, problem(happening.NoList, "the watchlist of the news flow was deleted", "新闻流用的自选列表被删除了")
	}
	return f, s.paced(wants), nil
}

// silentFor is after what time without an answer an alert says so.
const silentFor = 2 * time.Hour

// silent is the problem of an alert none of whose sources answers.
func (s *Service) silent(wants []want) *happening.Problem {
	now := s.c.Now().Unix()
	var names []string
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, w := range wants {
		f := s.feeds[w.key]
		if f == nil || !f.failed || f.asOf > now-int64(silentFor/time.Second) {
			return nil
		}
		if !slices.Contains(names, w.lane()) {
			names = append(names, w.lane())
		}
	}
	if len(names) == 0 {
		return nil
	}
	list := strings.Join(names, ", ")
	return problem(happening.NoAnswer, "no answer now from "+list+"; asked again later", list+" 现在没有回应，稍后会再查询")
}

func problem(code, message, zh string) *happening.Problem {
	return &happening.Problem{Code: code, Message: message, Zh: zh}
}

func (s *Service) newStories(w happening.Watch, f Flow, wants []want) happening.Found {
	in := titles(w.Words, w.Not)
	return s.remember(w, f, wants, func(list []Story) (out happening.Found) {
		now := s.c.Now().Unix()
		for _, x := range s.pick(f, list, nil) {
			title := x.Title
			if x.Kind == "filing" {
				title = strings.TrimSpace(x.Form + " " + x.Title)
			}
			if len(out.List) >= mostTold || x.Time < now-tellFor || x.DayOnly || !in.has(title) {
				continue
			}
			h := happening.Happening{Keys: []string{x.ID}, At: x.Time, Fresh: true, Title: title, Paper: x.Paper, URL: x.URL, Text: "News: " + title}
			if x.Kind == "filing" {
				h.Text = "Filing: " + title
			} else {
				h.Names = []string{idOf(x.Paper, x.Title)}
			}
			for _, c := range x.More[:min(len(x.More), mostKeys-1)] {
				h.Keys, h.Names = append(h.Keys, idOf(c.URL)), append(h.Names, idOf(c.Paper, c.Title))
			}
			if len(x.Symbols) > 0 {
				h.Symbol = x.Symbols[0]
			}
			if x.Paper != "" {
				h.Text += " (" + x.Paper + ")"
			}
			out.List = append(out.List, h)
		}
		return out
	})
}

// remember answers from the last time while nothing new has come.
func (s *Service) remember(w happening.Watch, f Flow, wants []want, work func([]Story) happening.Found) happening.Found {
	s.ask(wants)
	name, _ := json.Marshal([]any{w, f})
	s.mu.Lock()
	count := 0
	for _, x := range wants {
		if feed := s.feeds[x.key]; feed != nil {
			count = max(count, feed.count)
		}
	}
	last, ok := s.told[string(name)]
	s.mu.Unlock()
	if ok && last.count == count {
		return last.found
	}
	_, list := s.gather(wants)
	found := work(list)
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.told) >= mostKept {
		clear(s.told)
	}
	s.told[string(name)] = told{count, found}
	return found
}

// answered are those of symbols whose filings have been read.
func (s *Service) answered(symbols []string) (out []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, sym := range symbols {
		if f := s.feeds[key{"filings", sym, "", false}]; f != nil && (f.asOf > 0 || f.none) {
			out = append(out, sym)
		}
	}
	return out
}

// ofForm takes an amendment for the form it amends.
func ofForm(forms []string, form string) bool {
	return len(forms) == 0 || slices.Contains(forms, form) || slices.Contains(forms, strings.TrimSuffix(form, "/A"))
}

func (s *Service) newFilings(w happening.Watch, wants []want) happening.Found {
	return s.remember(w, Flow{}, wants, func(list []Story) (out happening.Found) {
		out.Known = s.answered(w.Symbols)
		for _, x := range list {
			if !ofForm(w.Forms, x.Form) {
				continue
			}
			h := happening.Happening{Symbol: x.Symbols[0], Keys: []string{x.ID}, At: x.Time, Fresh: !x.DayOnly, Title: strings.TrimSpace(x.Form + " " + x.Title), Paper: x.Source, URL: x.URL, Date: x.Of}
			h.Text = codeOf(h.Symbol) + " filed " + h.Title + about(x.Items)
			out.List = append(out.List, h)
		}
		return out
	})
}

func codeOf(symbol string) string {
	_, code, ok := strings.Cut(symbol, ":")
	if !ok {
		return symbol
	}
	return code
}

// about says what an 8-K tells, in few words.
func about(items []string) string {
	var out []string
	for _, i := range items {
		if text := items8K[i]; text != "" {
			out = append(out, text)
		}
	}
	if len(out) == 0 {
		return ""
	}
	return ": " + strings.Join(out[:min(len(out), 3)], ", ")
}

// items8K are the more telling of the numbers of the form.
var items8K = map[string]string{
	"1.01": "material agreement", "1.02": "agreement ended", "1.03": "bankruptcy", "1.05": "cybersecurity incident",
	"2.01": "acquisition or sale completed", "2.02": "results", "2.03": "new debt", "2.05": "restructuring", "2.06": "impairment",
	"3.01": "listing notice", "3.02": "unregistered sale of shares", "4.01": "change of auditor", "4.02": "earlier reports not reliable",
	"5.01": "change of control", "5.02": "change of directors or officers", "5.03": "change of bylaws", "5.07": "votes of shareholders",
	"7.01": "disclosure", "8.01": "other events",
}

// near are two keys of a day, of which days closer than 15 days share at least
// one and reports of two quarters none.
func near(kind, date string) []string {
	t, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return []string{kind + date}
	}
	day := t.Unix() / 86_400
	return []string{kind + "a" + strconv.FormatInt(day/30, 10), kind + "b" + strconv.FormatInt((day+15)/30, 10)}
}

func keysOf(symbol string, keys []string) []string {
	for i := range keys {
		keys[i] = symbol + " " + keys[i]
	}
	return keys
}

var newYork = func() *time.Location {
	l, err := time.LoadLocation("America/New_York")
	if err != nil {
		return time.UTC
	}
	return l
}()

// reportsAhead are the reports that are at most so many days away.
func (s *Service) reportsAhead(w happening.Watch) (out happening.Found) {
	now := s.c.Now()
	today, _ := time.Parse(time.DateOnly, now.In(newYork).Format(time.DateOnly))
	for _, c := range s.c.Reports(w.Symbols).Companies {
		if c.Next == nil {
			continue
		}
		day, err := time.Parse(time.DateOnly, c.Next.Date)
		days := int(day.Sub(today) / (24 * time.Hour))
		if err != nil || days < 0 || days > w.Days {
			continue
		}
		when := "in " + strconv.Itoa(days) + " days"
		switch days {
		case 0:
			when = "today"
		case 1:
			when = "tomorrow"
		}
		// A guess is told of, and once more the day a company has named.
		kind, text := "next ", fmt.Sprintf("%s reports earnings %s, on %s", codeOf(c.Symbol), when, c.Next.Date)
		if c.Next.Guessed {
			kind, text = "guess ", fmt.Sprintf("%s may report earnings %s, about %s (a guess from the year before)", codeOf(c.Symbol), when, c.Next.Date)
		}
		if c.Next.Forecast != nil {
			text += fmt.Sprintf("; expected EPS %.2f", *c.Next.Forecast)
		}
		out.List = append(out.List, happening.Happening{Symbol: c.Symbol, Keys: keysOf(c.Symbol, near(kind, c.Next.Date)), At: now.Unix() + 1, Fresh: true, Text: text, Title: "earnings", Date: c.Next.Date})
	}
	return out
}

// results are the reports that are out: from the filing that says so, minutes
// after it was made, and from the calendar, which has the figures a day or
// more later. Whichever is first is told of.
func (s *Service) results(w happening.Watch, wants []want) (out happening.Found) {
	s.ask(wants)
	_, list := s.gather(wants)
	for _, x := range list {
		if x.Form != "8-K" || !slices.Contains(x.Items, "2.02") {
			continue
		}
		sym := x.Symbols[0]
		date := x.Of
		if date == "" {
			date = time.Unix(x.Time, 0).In(newYork).Format(time.DateOnly)
		}
		out.List = append(out.List, happening.Happening{Symbol: sym, Keys: keysOf(sym, near("out ", date)), At: x.Time, Fresh: !x.DayOnly, Title: "results", URL: x.URL, Date: date, Paper: "SEC", Text: codeOf(sym) + " has published its results (8-K of " + date + ")"})
	}
	var in calendar.CompaniesReply
	if s.c.Reports != nil {
		in = s.c.Reports(w.Symbols)
	}
	today := s.c.Now().In(newYork).Format(time.DateOnly)
	for _, c := range in.Companies {
		out.Known = append(out.Known, c.Symbol)
		for _, e := range c.Reports {
			if e.Expected || e.Date > today {
				continue
			}
			day, err := time.Parse(time.DateOnly, e.Date)
			if err != nil {
				continue
			}
			out.List = append(out.List, happening.Happening{Symbol: c.Symbol, Keys: keysOf(c.Symbol, near("out ", e.Date)), At: day.Unix(), Title: "results", Date: e.Date, Text: codeOf(c.Symbol) + " has published its results" + figures(e)})
		}
	}
	for _, sym := range s.answered(w.Symbols) { // those the calendar knows nothing of
		if company.Code(sym) != "" && in.Left == 0 && !slices.Contains(out.Known, sym) {
			out.Known = append(out.Known, sym)
		}
	}
	return out
}

func figures(e events.Event) string {
	out := " of " + e.Date
	if e.Period != "" {
		out = " for " + e.Period
	}
	if e.EPS != nil {
		out += fmt.Sprintf(": EPS %.2f", *e.EPS)
		if e.Forecast != nil {
			out += fmt.Sprintf(", expected %.2f", *e.Forecast)
		}
	}
	return out
}
