package backup

import (
	"testing"

	"chartwick/internal/docs"
)

// A new kind of document that is in no part would be missing in every backup without a word.
func TestEveryKindOfDocumentIsInABackup(t *testing.T) {
	for kind := range docs.Kinds {
		if partOf(kind) == "" {
			t.Errorf("documents of the kind %q are in no part of a backup", kind)
		}
	}
	for part, kinds := range kindsOf {
		for _, kind := range kinds {
			if _, ok := docs.Kinds[kind]; !ok {
				t.Errorf("%s: no such kind %q", part, kind)
			}
		}
	}
}
