package app

import (
	"os"
	"path/filepath"

	"chartwick/internal/extras"
)

// The files of the extras for a first start, in the formats of the folder seed.
const (
	ownList   = "seed/watchlist.txt"
	ownAlerts = "seed/alerts.json"
	maxOwn    = 256 << 10 // many times what the limits of lists and alerts allow
)

// own is what the extras have for a first start.
type own struct {
	folder       *extras.Folder
	list, alerts []byte
}

// firstStart reads it, and only where there is no data yet: a server that has
// either lists or alerts keeps what it has and gets nothing.
func firstStart(o Options) own {
	out := own{folder: o.Extras}
	for _, name := range []string{"state.json", "alerts.json"} {
		if _, err := os.Lstat(filepath.Join(o.DataDir, name)); !os.IsNotExist(err) {
			return out
		}
	}
	out.list, out.alerts = out.read(ownList), out.read(ownAlerts)
	return out
}

func (s own) read(name string) []byte {
	data, _, err := s.folder.File(name, maxOwn)
	s.folder.Problem(name, err)
	return data
}

func (s own) problem(name string) func(error) {
	return func(err error) { s.folder.Problem(name, err) }
}
