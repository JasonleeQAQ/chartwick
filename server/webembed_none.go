//go:build !embedweb

package chartwick

import (
	"io/fs"
	"os"
)

// WebFS falls back to a built dist directory on disk when compiled without
// -tags embedweb (for example during `go test ./...` on a fresh checkout).
func WebFS() fs.FS {
	for _, dir := range []string{"web-dist", "web/dist", "../web/dist"} {
		if fi, err := os.Stat(dir); err == nil && fi.IsDir() {
			return os.DirFS(dir)
		}
	}
	return nil
}
