package markets

// Brief is what other pages show of a stock beside their own numbers.
type Brief struct {
	Name  string  `json:"name,omitempty"`
	Price float64 `json:"price,omitempty"`
	Cap   float64 `json:"cap,omitempty"`
}

// Briefs are those of the symbols that are in the table, which is read again
// when it is old. Nothing is waited for.
func (s *Store) Briefs(symbols []string) map[string]Brief {
	s.look()
	s.mu.Lock()
	if s.listed == nil && len(s.kept.Quotes) > 0 {
		s.mu.Unlock()
		_ = s.readList() // from the disk
		s.mu.Lock()
	}
	defer s.mu.Unlock()
	out := map[string]Brief{}
	for _, sym := range symbols {
		q, ok := s.kept.Quotes[sym]
		l, named := s.listed[sym]
		if !ok && !named {
			continue
		}
		b := Brief{Name: l.Name, Price: q.Price}
		if ok {
			b.Cap, _ = s.worth(q)
		}
		out[sym] = b
	}
	return out
}
