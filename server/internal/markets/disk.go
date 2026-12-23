package markets

import (
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"

	"chartwick/internal/fsutil"
)

const (
	stocksFile = "us-stocks.json"
	fundsFile  = "us-funds.json"
)

func readKept(dir, name string) (kept, error) {
	k := kept{}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return k, err
	}
	if err := readJSON(filepath.Join(dir, name), &k); err != nil {
		log.Printf("warn read %s err=%v: begins anew", name, err)
		k = kept{}
	}
	if k.Quotes == nil {
		k.Quotes = map[string]Quote{}
	}
	if k.Down == nil {
		k.Down = map[string]Outage{}
	}
	return k, nil
}

// readJSON leaves v as it is where there is no file.
func readJSON(file string, v any) error {
	data, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err == nil {
		err = json.Unmarshal(data, v)
	}
	return err
}

// write saves what is kept. The quotes, the filings and the counts end at the
// same time now and then: one at a time, so that an older state does not
// replace a newer one.
func (s *Store) write() {
	s.disk.Lock()
	defer s.disk.Unlock()
	s.mu.Lock()
	data, err := json.Marshal(s.kept)
	s.mu.Unlock()
	if err == nil {
		err = fsutil.WriteFileAtomic(filepath.Join(s.dir, s.name), data)
	}
	if err != nil {
		log.Printf("warn write %s err=%v", s.name, err)
	}
}
