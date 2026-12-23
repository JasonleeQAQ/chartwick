package market

import "testing"

// Naver has no index of the NSE, and Sina's stands still.
func TestIndicesWithoutABackup(t *testing.T) {
	for _, id := range []string{"NSE:NIFTY", "NSE:BANKNIFTY"} {
		if (Backup{}).Has(id) {
			t.Error(id)
		}
	}
}
