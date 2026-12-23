package server

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"chartwick/internal/news"
)

func init() { register((*Server).routesNews) }

func (s *Server) routesNews() {
	s.handle("GET /api/news/stories", s.handleStories)
}

const (
	usualStories = 60
	mostStories  = 400
)

// flowOf reads what the page asks for. Papers have commas in their names: the
// parameter is given once for each.
func (s *Server) flowOf(v url.Values) (news.Flow, error) {
	list := func(name string) []string {
		if text := v.Get(name); text != "" {
			return strings.Split(text, ",")
		}
		return nil
	}
	f := news.Flow{
		Symbol: v.Get("symbol"), Watchlist: v.Get("watchlist"), Markets: list("market"), What: v.Get("what"), Langs: list("lang"),
		Papers: v["paper"], Without: v["without"], Words: v.Get("words"), Not: v.Get("not"),
	}
	if err := f.Check(); err != nil {
		return f, err
	}
	if f.Symbol != "" {
		sym, ok := s.deps.Mapper.Normalize(f.Symbol)
		if !ok {
			return f, news.ErrFlow
		}
		f.Symbol = sym
	}
	return f, nil
}

func (s *Server) handleStories(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	f, err := s.flowOf(v)
	n := usualStories
	if text := v.Get("limit"); err == nil && text != "" {
		if n, err = strconv.Atoi(text); err == nil && (n < 1 || n > mostStories) {
			err = news.ErrFlow
		}
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, news.ErrFlow.Error())
		return
	}
	if s.deps.News == nil {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	out, err := s.deps.News.Stories(r.Context(), f, n)
	if errors.Is(err, news.ErrList) {
		writeError(w, http.StatusNotFound, "unknown watchlist")
		return
	}
	answerIf(w, r, true, func() any { return out })
}
