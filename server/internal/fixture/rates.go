package fixture

import (
	"context"

	"chartwick/internal/fxrates"
)

// OldRates has nothing: the pairs here go back as far as the stocks do.
func OldRates(context.Context, []string) (map[string]fxrates.Series, error) {
	return map[string]fxrates.Series{}, nil
}
