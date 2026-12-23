package state

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"chartwick/internal/provider"
)

const (
	// PrefFlags is the preference with the flagged symbols: colour → symbols
	// in the order they were flagged. It is a preference, not a field of
	// State, so that the release before, which keeps preferences it does not
	// know, loses no flags when it runs again.
	PrefFlags = "watch.flags"
	// MaxFlagged is how many symbols can have one colour.
	MaxFlagged = MaxSymbolsPerList
	// flagList begins the id of the list a colour makes: "flag:red".
	flagList = "flag:"
)

// FlagColors are the colours a symbol can be flagged with.
var FlagColors = []string{"red", "blue", "green", "orange", "purple", "cyan", "pink"}

func checkFlags(raw json.RawMessage) error {
	if len(raw) == 0 || string(raw) == "null" {
		return nil
	}
	var flags map[string][]string
	if json.Unmarshal(raw, &flags) != nil {
		return errors.New("invalid flags")
	}
	seen := map[string]bool{}
	for color, symbols := range flags {
		if !slices.Contains(FlagColors, color) {
			return errors.New("unknown flag colour")
		}
		if len(symbols) > MaxFlagged {
			return fmt.Errorf("more than %d symbols with one flag", MaxFlagged)
		}
		for _, s := range symbols {
			if !provider.ValidSymbol(s) {
				return errors.New("invalid flagged symbol")
			}
			if seen[s] {
				return errors.New("a symbol has two flags")
			}
			seen[s] = true
		}
	}
	return nil
}

// flagged are the symbols of the list id if it is that of a colour.
func flagged(prefs Prefs, id string) ([]string, bool) {
	color, ok := strings.CutPrefix(id, flagList)
	if !ok || !slices.Contains(FlagColors, color) {
		return nil, false
	}
	var flags map[string][]string
	_ = json.Unmarshal(prefs[PrefFlags], &flags)
	return flags[color], true
}
