//go:build embedweb

package chartwick

import (
	"embed"
	"io/fs"
)

//go:embed all:ind-dist
var rawIndDist embed.FS

// UpstreamIndicatorsFS returns the embedded upstream OpenBar Pine indicators.
func UpstreamIndicatorsFS() fs.FS {
	sub, err := fs.Sub(rawIndDist, "ind-dist/upstream")
	if err != nil {
		return nil
	}
	return sub
}

// SeedDataFS returns embedded seed data files (watchlist.txt,
// symbol_map.json) as a fallback when -seed is not present on disk.
func SeedDataFS() fs.FS {
	sub, err := fs.Sub(rawIndDist, "ind-dist/seed-data")
	if err != nil {
		return nil
	}
	return sub
}
