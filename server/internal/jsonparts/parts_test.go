package jsonparts

import "testing"

func TestWithin(t *testing.T) {
	for text, parts := range map[string]int{
		``: 0, `{}`: 1, `[[],{"a":1}]`: 4, `{"a":"x,[{,","b":"\\\",,","c":"\\\\"}`: 3, `"never ends ,,,`: 0, `,,,`: 3, `"\`: 0,
	} {
		if !Within([]byte(text), parts) || parts > 0 && Within([]byte(text), parts-1) {
			t.Errorf("%s has not %d parts", text, parts)
		}
	}
}
