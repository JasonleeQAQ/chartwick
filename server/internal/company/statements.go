package company

import (
	"context"
	"maps"
	"slices"
	"strings"
)

// Statements are the figures of a company with the days they were published
// on: what a bar shows of a day must have been known by then. V is the figure
// of the first filing that has it, Last that of the newest where it differs.
type Statements struct {
	Currency string             `json:"currency"`
	Years    map[string][]Dated `json:"years"` // by metric, oldest first
	Quarters map[string][]Dated `json:"quarters"`
	// SoFar are earnings a share of the first six or nine months of a year.
	SoFar    map[string][]Dated `json:"soFar"`
	Restated []Restated         `json:"restated,omitempty"`

	// SplitsUnknown is set when no source told of any: then figures a share
	// are as filed.
	SplitsUnknown bool `json:"-"`
	splits        steps
}

// Dated is a figure of the period that ends on End, or of that day. The
// letters are short because a company has thousands of them.
type Dated struct {
	End       string   `json:"e"`
	Filed     string   `json:"f"`
	V         float64  `json:"v"`
	Last      *float64 `json:"l,omitempty"`
	LastFiled string   `json:"lf,omitempty"`
}

// moreTags are those of the metrics that the summary (Financials) does without.
var moreTags = map[string][]string{
	"cost":     {"us-gaap:CostOfRevenue", "us-gaap:CostOfGoodsAndServicesSold", "us-gaap:CostOfGoodsSold", "ifrs-full:CostOfSales"},
	"gross":    {"us-gaap:GrossProfit", "ifrs-full:GrossProfit"},
	"research": {"us-gaap:ResearchAndDevelopmentExpense", "ifrs-full:ResearchAndDevelopmentExpense"},
	"selling":  {"us-gaap:SellingGeneralAndAdministrativeExpense", "ifrs-full:SellingGeneralAndAdministrativeExpense"},
	"interest": {"us-gaap:InterestExpenseNonoperating", "us-gaap:InterestExpense", "us-gaap:InterestExpenseDebt", "ifrs-full:FinanceCosts"},
	"pretax": {
		"us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
		"us-gaap:IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
		"ifrs-full:ProfitLossBeforeTax",
	},
	"tax": {"us-gaap:IncomeTaxExpenseBenefit", "ifrs-full:IncomeTaxExpenseContinuingOperations"},
	"wear": { // depreciation and amortisation
		"us-gaap:DepreciationDepletionAndAmortization", "us-gaap:DepreciationAmortizationAndAccretionNet", "us-gaap:DepreciationAndAmortization", "us-gaap:Depreciation",
	},
	"stockPay": {"us-gaap:ShareBasedCompensation", "us-gaap:AllocatedShareBasedCompensationExpense"},
	"basic":    {"us-gaap:EarningsPerShareBasic", "us-gaap:EarningsPerShareBasicAndDiluted", "ifrs-full:BasicEarningsLossPerShare"},
	"invested": { // in property and equipment
		"us-gaap:PaymentsToAcquirePropertyPlantAndEquipment", "us-gaap:PaymentsToAcquireProductiveAssets",
		"us-gaap:PaymentsToAcquireOtherPropertyPlantAndEquipment", "us-gaap:PaymentsToAcquireOtherProductiveAssets",
		"ifrs-full:PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities",
	},
	"investing": {"us-gaap:NetCashProvidedByUsedInInvestingActivities", "ifrs-full:CashFlowsFromUsedInInvestingActivities"},
	"financing": {"us-gaap:NetCashProvidedByUsedInFinancingActivities", "ifrs-full:CashFlowsFromUsedInFinancingActivities"},
	"paidOut": {
		"us-gaap:PaymentsOfDividends", "us-gaap:PaymentsOfDividendsCommonStock", "us-gaap:PaymentsOfOrdinaryDividends",
		"ifrs-full:DividendsPaidClassifiedAsFinancingActivities",
	},
	"boughtBack":    {"us-gaap:PaymentsForRepurchaseOfCommonStock", "ifrs-full:PaymentsToAcquireOrRedeemEntitysShares"},
	"money":         {"us-gaap:CashAndCashEquivalentsAtCarryingValue", "ifrs-full:CashAndCashEquivalents"},
	"paper":         {"us-gaap:MarketableSecuritiesCurrent", "us-gaap:ShortTermInvestments", "us-gaap:AvailableForSaleSecuritiesDebtSecuritiesCurrent", "us-gaap:DebtSecuritiesCurrent"},
	"currentAssets": {"us-gaap:AssetsCurrent", "ifrs-full:CurrentAssets"},
	"currentDebts":  {"us-gaap:LiabilitiesCurrent", "ifrs-full:CurrentLiabilities"},
	"receivable":    {"us-gaap:AccountsReceivableNetCurrent", "us-gaap:ReceivablesNetCurrent", "ifrs-full:TradeAndOtherCurrentReceivables"},
	"inventory":     {"us-gaap:InventoryNet", "ifrs-full:Inventories"},
	"goodwill":      {"us-gaap:Goodwill", "ifrs-full:Goodwill"},
	"intangible":    {"us-gaap:IntangibleAssetsNetExcludingGoodwill"},
	"finite":        {"us-gaap:FiniteLivedIntangibleAssetsNet"}, // the parts of the one above: see intangibles
	"endless":       {"us-gaap:IndefiniteLivedIntangibleAssetsExcludingGoodwill"},
	"longDebt":      {"us-gaap:LongTermDebtNoncurrent", "us-gaap:LongTermDebtAndCapitalLeaseObligations", "us-gaap:LongTermNotesAndLoans", "us-gaap:ConvertibleDebtNoncurrent"},
	"dueDebt":       {"us-gaap:LongTermDebtCurrent", "us-gaap:LongTermDebtAndCapitalLeaseObligationsCurrent", "us-gaap:NotesPayableCurrent", "us-gaap:ConvertibleDebtCurrent"},
	"allLong":       {"us-gaap:LongTermDebt", "us-gaap:LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities"},
	"nowDebt":       {"us-gaap:DebtCurrent"},
	"allEquity": { // with that of others in daughters of the company
		"us-gaap:StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest", "us-gaap:StockholdersEquity", "ifrs-full:Equity",
	},
	"loans":       {"us-gaap:ShortTermBorrowings", "us-gaap:CommercialPaper", "us-gaap:OtherShortTermBorrowings"},
	"outstanding": {"us-gaap:CommonStockSharesOutstanding", "ifrs-full:NumberOfSharesOutstanding"},
	"cover":       {"dei:EntityCommonStockSharesOutstanding"},
}

// aShare are the metrics that a split divides, inShares those it multiplies.
var (
	aShare   = map[string]bool{"eps": true, "basic": true}
	inShares = map[string]bool{"shares": true, "outstanding": true}
)

// atDay are those of a day and not of a period.
var atDay = map[string]bool{
	"assets": true, "debts": true, "equity": true, "money": true, "paper": true, "outstanding": true, "currentAssets": true, "currentDebts": true,
	"receivable": true, "inventory": true, "goodwill": true, "longDebt": true, "dueDebt": true, "allLong": true, "nowDebt": true, "loans": true,
	"allEquity": true, "intangible": true,
}

// statements puts the figures of all quarters and years together.
func (all facts) statements() Statements {
	unit := all.currency()
	out := Statements{Currency: unit, Years: map[string][]Dated{}, Quarters: map[string][]Dated{}, SoFar: map[string][]Dated{}}
	if unit == "" {
		return out
	}
	out.Restated = all.restated()
	first, last := map[string]series{}, map[string]series{}
	for _, table := range []map[string][]string{tags, moreTags} {
		for name, list := range table {
			in, derive := unit, true
			if name == "cover" {
				continue
			}
			switch { // the parts of a year's earnings a share do not add up, nor do shares
			case aShare[name]:
				in, derive = unit+"/shares", false
				out.SoFar[name] = dated(all.soFar(list, in, true), all.soFar(list, in, false), nil)
			case inShares[name]:
				in, derive = "shares", false
			}
			first[name], last[name] = all.series(list, in, derive, true), all.series(list, in, derive, false)
		}
	}
	years := fiscalYears(first["revenue"], first["income"])
	quarters := maps.Clone(years)
	for _, name := range []string{"revenue", "income"} {
		for end := range first[name].quarters {
			quarters[end] = true
		}
	}
	for _, m := range []map[string]series{first, last} {
		all.fromCovers(m["outstanding"].days, quarters)
		intangibles(m)
	}
	for name, a := range first {
		b := last[name]
		if atDay[name] {
			a.years, a.quarters, b.years, b.quarters = a.days, a.days, b.days, b.days
		}
		if list := dated(a.years, b.years, years); list != nil {
			out.Years[name] = list
		}
		if list := dated(a.quarters, b.quarters, quarters); list != nil {
			out.Quarters[name] = list
		}
	}
	return out
}

// fiscalYears are the ends of a company's years. Some report the last twelve
// months each quarter too: those are of no year. Of several days of the year
// it is the one that revenue has, or whose quarter is told least by itself.
func fiscalYears(revenue, income series) map[string]bool {
	// The work must not grow with the square of the years an answer has.
	const days = 366
	inYear := func(day string) int { return daysBetween(day[:4]+"-01-01", day) }
	near := func(a, b int) bool { return abs(a-b) <= 20 || abs(a-b) >= 345 }
	of := revenue
	if len(of.years) == 0 {
		of = income
	}
	var told [days]int // by the day of the year, how many ends no quarter is told by itself for
	for end := range of.years {
		if q, ok := of.quarters[end]; !ok || q.derived {
			told[inYear(end)]++
		}
	}
	var around [days]int
	for a := range around {
		for b, n := range told {
			if near(a, b) {
				around[a] += n
			}
		}
	}
	best, most := 0, -1
	for _, day := range slices.Sorted(maps.Keys(of.years)) {
		if d := inYear(day); around[d] >= most {
			best, most = d, around[d]
		}
	}
	out := map[string]bool{}
	for _, m := range []map[string]figure{revenue.years, income.years} {
		for end := range m {
			if near(best, inYear(end)) {
				out[end] = true
			}
		}
	}
	return out
}

// intangibles adds up what a company has beside goodwill, patents that wear and
// names that do not, where it gives no sum. One that has told of names at another
// time and not on that day leaves it open.
func intangibles(m map[string]series) {
	all, finite, endless := m["intangible"].days, m["finite"].days, m["endless"].days
	for day, f := range finite {
		if _, ok := all[day]; ok {
			continue
		}
		e, ok := endless[day]
		if !ok && len(endless) > 0 {
			continue
		}
		all[day] = figure{v: f.v + e.v, filed: max(f.filed, e.filed)}
	}
	delete(m, "finite")
	delete(m, "endless")
}

// fromCovers adds the shares on the cover of a report, which are of some weeks
// after the period, where the balance sheet does not have them.
func (all facts) fromCovers(days map[string]figure, ends map[string]bool) {
	list := slices.Sorted(maps.Keys(ends))
	covers := map[string]figure{}
	for _, x := range all[moreTags["cover"][0]]["shares"] {
		i, ok := slices.BinarySearch(list, x.End)
		if !ok {
			i--
		}
		if !usable(x) || *x.Value <= 0 || i < 0 || daysBetween(list[i], x.End) > 75 {
			continue
		}
		if old, ok := covers[list[i]]; !ok || x.Filed < old.filed {
			covers[list[i]] = figure{v: *x.Value, filed: x.Filed}
		}
	}
	for end, f := range covers {
		if _, ok := days[end]; !ok {
			days[end] = f
		}
	}
}

// dated are the figures at ends, all for nil, with the newest where it is another.
func dated(first, last map[string]figure, ends map[string]bool) (list []Dated) {
	for _, end := range slices.Sorted(maps.Keys(first)) {
		if ends != nil && !ends[end] {
			continue
		}
		d := Dated{End: end, Filed: first[end].filed, V: first[end].v}
		if f, ok := last[end]; ok && f.v != d.V {
			d.Last, d.LastFiled = &f.v, f.filed
		}
		list = append(list, d)
	}
	return list
}

// soFar are the figures of six and nine months by their end.
func (all facts) soFar(tags []string, unit string, asFiled bool) map[string]figure {
	var list []map[string]figure
	for _, tag := range tags {
		m := map[string]figure{}
		for _, x := range all[tag][unit] {
			if !usable(x) || x.Start == "" {
				continue
			}
			if d := daysBetween(x.Start, x.End); isQuarter(d) || d < 75 || d >= 340 {
				continue
			}
			if old, ok := m[x.End]; !ok || !asFiled && x.Filed >= old.filed || asFiled && x.Filed < old.filed {
				m[x.End] = figure{v: *x.Value, filed: x.Filed}
			}
		}
		list = append(list, m)
	}
	return join(list, asFiled)
}

func (w *Web) Statements(ctx context.Context, code string) (Statements, error) {
	_, all, err := w.factsOf(ctx, code, tags, moreTags)
	if err != nil {
		return Statements{}, err
	}
	s := all.statements()
	if strings.Contains(code, "-") { // figures a share are of another class
		for _, m := range []map[string][]Dated{s.Years, s.Quarters, s.SoFar} {
			for name := range m {
				if aShare[name] || inShares[name] {
					delete(m, name)
				}
			}
		}
	}
	if len(s.Years)+len(s.Quarters) == 0 {
		return Statements{}, ErrNone
	}
	return s, nil
}

// Statements are what a US company filed.
func (s *Service) Statements(ctx context.Context, symbol string) Reply[Statements] {
	code := codeOf(symbol)
	if code == "" {
		return Reply[Statements]{Symbol: symbol, Status: "none"}
	}
	divided := s.divided(ctx, symbol)
	r := s.filings.get(ctx, symbol, func(ctx context.Context) (Statements, error) { return s.src.Statements(ctx, code) })
	if r.Data != nil {
		out := r.Data.in(divided())
		r.Data = &out
		if s.Filed != nil {
			s.Filed(symbol, r.AsOf, out)
		}
	}
	return r
}
