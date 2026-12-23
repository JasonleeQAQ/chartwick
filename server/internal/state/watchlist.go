package state

// WatchlistSymbols are the symbols of a list in its order, false if there is
// none with that id. "flag:red" is the list of the symbols flagged red.
func (s *Store) WatchlistSymbols(id string) ([]string, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if symbols, ok := flagged(s.state.Prefs, id); ok {
		return symbols, true
	}
	for _, wl := range s.state.Watchlists {
		if wl.ID != id {
			continue
		}
		var out []string
		for _, sec := range wl.Sections {
			for _, sym := range sec.Symbols {
				out = append(out, sym.Symbol)
			}
		}
		return out, true
	}
	return nil, false
}

// AllSymbols are the symbols of all watchlists, each once.
func (s *Store) AllSymbols() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	seen := map[string]bool{}
	var out []string
	for _, wl := range s.state.Watchlists {
		for _, sec := range wl.Sections {
			for _, sym := range sec.Symbols {
				if !seen[sym.Symbol] {
					seen[sym.Symbol] = true
					out = append(out, sym.Symbol)
				}
			}
		}
	}
	return out
}
