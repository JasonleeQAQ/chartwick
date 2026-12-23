//go:build !embedweb

package chartwick

import (
	"io/fs"
	"os"
)

// UpstreamIndicatorsFS falls back to upstream/work/indicators on disk when built
// without -tags embedweb (for example during `go test ./...`).
func UpstreamIndicatorsFS() fs.FS {
	for _, dir := range []string{
		"ind-dist/upstream",
		"upstream/work/indicators",
		"../upstream/work/indicators",
		"../../upstream/work/indicators",
	} {
		if fi, err := os.Stat(dir); err == nil && fi.IsDir() {
			return os.DirFS(dir)
		}
	}
	return nil
}

// SeedDataFS falls back to seed/ on disk when built without -tags embedweb.
func SeedDataFS() fs.FS {
	for _, dir := range []string{
		"ind-dist/seed-data",
		"seed",
		"../seed",
		"../../seed",
	} {
		if fi, err := os.Stat(dir); err == nil && fi.IsDir() {
			return os.DirFS(dir)
		}
	}
	return nil
}
