package company

import "strings"

// A sheet is one period's figures; filed is the day by which all that were
// asked for were known.
type sheet struct {
	of    func(name string) (Dated, bool)
	year  func(name string) (Dated, bool) // of the twelve months to the period's end
	ago   func(name string) (Dated, bool) // what of was a year before
	filed string
}

func (s *sheet) get(name string) (float64, bool) {
	d, ok := s.of(name)
	if ok {
		s.filed = max(s.filed, d.Filed)
	}
	return d.V, ok
}

type formula func(*sheet) (float64, bool)

// yearly is f of twelve months: what a quarter earned says little beside what
// the company owns.
func yearly(f formula) formula {
	return func(s *sheet) (float64, bool) {
		long := &sheet{of: s.year, year: s.year, ago: s.ago, filed: s.filed}
		v, ok := f(long)
		s.filed = long.filed
		return v, ok
	}
}

// mean is that of f on the last day of the twelve months and on the day before
// their first: what earned them.
func mean(f formula) formula {
	return func(s *sheet) (float64, bool) {
		now, ok := f(s)
		before := &sheet{of: s.ago, year: s.year, ago: s.ago, filed: s.filed}
		then, ok2 := f(before)
		s.filed = before.filed
		return (now + then) / 2, ok && ok2
	}
}

// above is f where it is more than nothing: a ratio to less has no meaning.
func above(f formula) formula {
	return func(s *sheet) (float64, bool) {
		v, ok := f(s)
		return v, ok && v > 0
	}
}

// paid is what went out, as a statement of cash flows writes it.
func paid(name string) formula {
	return func(s *sheet) (float64, bool) {
		v, ok := s.get(name)
		return 0 - v, ok
	}
}

func just(name string) formula {
	return func(s *sheet) (float64, bool) { return s.get(name) }
}

// both combines two figures that must be there.
func both(a, b formula, f func(a, b float64) float64) formula {
	return func(s *sheet) (float64, bool) {
		x, ok := a(s)
		y, ok2 := b(s)
		return f(x, y), ok && ok2
	}
}

func minus(a, b float64) float64   { return a - b }
func plus(a, b float64) float64    { return a + b }
func percent(a, b float64) float64 { return a / b * 100 }
func ratio(a, b float64) float64   { return a / b }

// either is the first of list that can be told.
func either(list ...formula) formula {
	return func(s *sheet) (float64, bool) {
		before := s.filed
		for _, f := range list {
			s.filed = before
			if v, ok := f(s); ok {
				return v, true
			}
		}
		s.filed = before
		return 0, false
	}
}

// cash is money and, where there are any, papers sold within a year.
func cash(s *sheet) (float64, bool) {
	money, ok := s.get("money")
	paper, _ := s.get("paper")
	return money + paper, ok
}

// debt is what is owed on loans and bonds, without the leases that a company
// lists by themselves.
func debt(s *sheet) (float64, bool) {
	_, parted := s.of("longDebt")
	long, ok := either(just("longDebt"), just("allLong"))(s)
	if parted || !ok { // the whole of the long debt has the part that is due in it
		if now, have := s.get("nowDebt"); have {
			return long + now, true
		}
	}
	if !ok {
		return 0, false
	}
	due := 0.0
	if parted {
		due, _ = s.get("dueDebt")
	}
	loans, _ := s.get("loans")
	return long + due + loans, true
}

var (
	gross  = either(just("gross"), both(just("revenue"), just("cost"), minus))
	ebitda = both(just("operating"), just("wear"), plus)
	free   = both(just("cash"), just("invested"), minus)
	// What is owed is all that does not belong to the owners, where a company
	// does not add it up.
	owed = either(just("debts"), both(just("assets"), just("allEquity"), minus))
	// Of companies with several classes of shares only the mean is told.
	perShare = both(just("equity"), above(either(just("outstanding"), just("shares"))), ratio)
	quick    = both(cash, just("receivable"), plus)
	// What is left of the owners' part without what cannot be sold by itself. Where
	// a company does not tell one of them it is not known whether it has any.
	tangible = both(both(just("equity"), just("goodwill"), minus), just("intangible"), minus)
)

// formulas are the figures there are, by their ids in Pine.
var formulas = map[string]formula{
	"TOTAL_REVENUE":               just("revenue"),
	"COST_OF_GOODS":               just("cost"),
	"GROSS_PROFIT":                gross,
	"OPER_INCOME":                 just("operating"),
	"EBITDA":                      ebitda,
	"NET_INCOME":                  just("income"),
	"RESEARCH_AND_DEV":            just("research"),
	"EARNINGS_PER_SHARE_BASIC":    just("basic"),
	"EARNINGS_PER_SHARE_DILUTED":  just("eps"),
	"CASH_F_OPERATING_ACTIVITIES": just("cash"),
	"FREE_CASH_FLOW":              free,
	"TOTAL_ASSETS":                just("assets"),
	"TOTAL_LIABILITIES":           owed,
	"TOTAL_EQUITY":                just("equity"),
	"TOTAL_DEBT":                  debt,
	"CASH_N_SHORT_TERM_INVEST":    cash,
	"TOTAL_CURRENT_ASSETS":        just("currentAssets"),
	"TOTAL_CURRENT_LIABILITIES":   just("currentDebts"),
	"TOTAL_SHARES_OUTSTANDING":    just("outstanding"),
	"DILUTED_SHARES_OUTSTANDING":  just("shares"),
	"GROSS_MARGIN":                both(gross, just("revenue"), percent),
	"OPERATING_MARGIN":            both(just("operating"), just("revenue"), percent),
	"NET_MARGIN":                  both(just("income"), just("revenue"), percent),

	"OPERATING_EXPENSES":                   both(gross, just("operating"), minus),
	"SELL_GEN_ADMIN_EXP_TOTAL":             just("selling"),
	"INTEREST_EXPENSE_ON_DEBT":             just("interest"),
	"PRETAX_INCOME":                        just("pretax"),
	"INCOME_TAX":                           just("tax"),
	"CASH_N_EQUIVALENTS":                   just("money"),
	"ACCOUNTS_RECEIVABLES_NET":             just("receivable"),
	"TOTAL_INVENTORY":                      just("inventory"),
	"GOODWILL":                             just("goodwill"),
	"TANGIBLE_EQUITY":                      tangible, // no id of Pine
	"TOTAL_NON_CURRENT_ASSETS":             both(just("assets"), just("currentAssets"), minus),
	"TOTAL_NON_CURRENT_LIABILITIES":        both(owed, just("currentDebts"), minus),
	"NET_DEBT":                             both(debt, cash, minus),
	"BOOK_VALUE_PER_SHARE":                 perShare,
	"CASH_F_INVESTING_ACTIVITIES":          just("investing"),
	"CASH_F_FINANCING_ACTIVITIES":          just("financing"),
	"CASH_FLOW_DEPRECATION_N_AMORTIZATION": just("wear"),
	"STOCK_BASED_COMPENSATION":             just("stockPay"), // no id of Pine
	"CAPITAL_EXPENDITURES":                 paid("invested"),
	"TOTAL_CASH_DIVIDENDS_PAID":            paid("paidOut"),
	"PURCHASE_OF_STOCK":                    paid("boughtBack"),
	"EBITDA_MARGIN":                        both(ebitda, just("revenue"), percent),
	"FREE_CASH_FLOW_MARGIN":                both(free, just("revenue"), percent),
	"RETURN_ON_EQUITY":                     both(yearly(just("income")), above(mean(just("equity"))), percent),
	"RETURN_ON_ASSETS":                     both(yearly(just("income")), above(mean(just("assets"))), percent),
	"CURRENT_RATIO":                        both(just("currentAssets"), just("currentDebts"), ratio),
	"QUICK_RATIO":                          both(quick, just("currentDebts"), ratio),
	"RETURN_ON_INVESTED_CAPITAL":           both(yearly(just("income")), above(mean(both(debt, just("equity"), plus))), percent),
	"DIVIDEND_PAYOUT_RATIO":                both(yearly(just("paidOut")), above(yearly(just("income"))), percent),
	"DEBT_TO_EQUITY":                       both(debt, above(just("equity")), ratio),
	"DEBT_TO_ASSET":                        both(debt, just("assets"), ratio),
	"DEBT_TO_EBITDA":                       both(debt, above(yearly(ebitda)), ratio),
	"INTERST_COVER":                        both(yearly(just("operating")), above(yearly(just("interest"))), ratio), // as Pine writes it
}

// growths are the changes in percent against the same period a year before.
var growths = map[string]string{
	"REVENUE_ONE_YEAR_GROWTH":                    "TOTAL_REVENUE",
	"EARNINGS_PER_SHARE_DILUTED_ONE_YEAR_GROWTH": "EARNINGS_PER_SHARE_DILUTED",
	"NET_INCOME_ONE_YEAR_GROWTH":                 "NET_INCOME",
	"EBITDA_ONE_YEAR_GROWTH":                     "EBITDA",
	"FREE_CASH_FLOW_ONE_YEAR_GROWTH":             "FREE_CASH_FLOW",
}

// AShare says whether the values of an id need the company's splits.
func AShare(id string) bool {
	return strings.HasSuffix(id, "_SHARES_OUTSTANDING") || strings.HasPrefix(id, "EARNINGS_PER_SHARE_") || id == "BOOK_VALUE_PER_SHARE"
}
