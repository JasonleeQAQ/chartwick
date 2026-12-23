//go:build embedweb

package chartwick

import (
	"embed"
	"io/fs"
)

//go:embed web-dist
var rawWebDist embed.FS

// WebFS returns the embedded front-end build directory.
func WebFS() fs.FS {
	sub, err := fs.Sub(rawWebDist, "web-dist")
	if err != nil {
		return nil
	}
	return sub
}
