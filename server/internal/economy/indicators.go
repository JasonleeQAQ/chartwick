package economy

// Step is how long a period of an indicator is.
type Step string

const (
	Year    Step = "year"
	Quarter Step = "quarter"
	Month   Step = "month"
)

// perYear is how many periods a year has.
func (s Step) perYear() int {
	switch s {
	case Month:
		return 12
	case Quarter:
		return 4
	default:
		return 1
	}
}

// The offices that are asked, by the name the page gives them.
const (
	WorldBank    = "World Bank"
	OECD         = "OECD"
	Eurostat     = "Eurostat"
	CentralBanks = "Central banks"
)

// Indicator is one figure that is known of many countries.
type Indicator struct {
	ID    string `json:"id"`
	Topic string `json:"topic"`
	Step  Step   `json:"step"`
	// Unit is usd, intl (dollars of the same purchasing power), percent, gdp
	// (percent of it), people, years, children or index.
	Unit string `json:"unit"`
	// Source is the office that is asked first, Code its name of the figure.
	Source string `json:"source"`
	Code   string `json:"code"`
	// also is what Eurostat calls it, whose figures are taken for the members of
	// the Union and its neighbours.
	also string
}

// Indicators are all there are, in the order of the page.
var Indicators = []Indicator{
	{ID: "gdp", Topic: "output", Step: Year, Unit: "usd", Source: WorldBank, Code: "NY.GDP.MKTP.CD"},
	{ID: "growth", Topic: "output", Step: Year, Unit: "percent", Source: WorldBank, Code: "NY.GDP.MKTP.KD.ZG"},
	{ID: "growth-q", Topic: "output", Step: Quarter, Unit: "percent", Source: OECD, Code: "Q.B1GQ_Q.GR._T.Y.GY"},
	{ID: "gdp-head", Topic: "output", Step: Year, Unit: "usd", Source: WorldBank, Code: "NY.GDP.PCAP.CD"},
	{ID: "gdp-ppp", Topic: "output", Step: Year, Unit: "intl", Source: WorldBank, Code: "NY.GDP.MKTP.PP.CD"},
	{ID: "gdp-head-ppp", Topic: "output", Step: Year, Unit: "intl", Source: WorldBank, Code: "NY.GDP.PCAP.PP.CD"},
	{ID: "industry-m", Topic: "output", Step: Month, Unit: "percent", Source: OECD, Code: "M.PRVM.GR.BTE.Y.GY"},
	{ID: "retail-m", Topic: "output", Step: Month, Unit: "percent", Source: OECD, Code: "M.TOVM.GR.G47.Y.GY"},
	{ID: "investment", Topic: "output", Step: Year, Unit: "gdp", Source: WorldBank, Code: "NE.GDI.TOTL.ZS"},
	{ID: "savings", Topic: "output", Step: Year, Unit: "gdp", Source: WorldBank, Code: "NY.GNS.ICTR.ZS"},
	{ID: "research", Topic: "output", Step: Year, Unit: "gdp", Source: WorldBank, Code: "GB.XPD.RSDV.GD.ZS"},

	{ID: "inflation", Topic: "prices", Step: Year, Unit: "percent", Source: WorldBank, Code: "FP.CPI.TOTL.ZG"},
	{ID: "inflation-m", Topic: "prices", Step: Month, Unit: "percent", Source: OECD, Code: "M.CP.GR._Z._Z.GY", also: "prc_hicp_minr?unit=RCH_A&coicop18=TOTAL"},

	{ID: "policy", Topic: "rates", Step: Month, Unit: "percent", Source: CentralBanks, Code: ""},
	{ID: "overnight", Topic: "rates", Step: Month, Unit: "percent", Source: OECD, Code: "M.IRSTCI.PA._Z._Z._Z"},
	{ID: "rate-3m", Topic: "rates", Step: Month, Unit: "percent", Source: OECD, Code: "M.IR3TIB.PA._Z._Z._Z"},
	{ID: "rate-10y", Topic: "rates", Step: Month, Unit: "percent", Source: OECD, Code: "M.IRLT.PA._Z._Z._Z"},

	{ID: "unemployment", Topic: "jobs", Step: Year, Unit: "percent", Source: WorldBank, Code: "SL.UEM.TOTL.ZS"},
	{ID: "unemployment-m", Topic: "jobs", Step: Month, Unit: "percent", Source: OECD, Code: "M.UNEMP.PT_LF._T.Y._Z", also: "une_rt_m?s_adj=SA&age=TOTAL&unit=PC_ACT&sex=T"},
	{ID: "participation", Topic: "jobs", Step: Year, Unit: "percent", Source: WorldBank, Code: "SL.TLF.CACT.ZS"},

	{ID: "debt", Topic: "state", Step: Year, Unit: "gdp", Source: WorldBank, Code: "GC.DOD.TOTL.GD.ZS"},
	{ID: "budget", Topic: "state", Step: Year, Unit: "gdp", Source: WorldBank, Code: "GC.NLD.TOTL.GD.ZS"},
	{ID: "taxes", Topic: "state", Step: Year, Unit: "gdp", Source: WorldBank, Code: "GC.TAX.TOTL.GD.ZS"},
	{ID: "military", Topic: "state", Step: Year, Unit: "gdp", Source: WorldBank, Code: "MS.MIL.XPND.GD.ZS"},

	{ID: "account", Topic: "trade", Step: Year, Unit: "gdp", Source: WorldBank, Code: "BN.CAB.XOKA.GD.ZS"},
	{ID: "exports", Topic: "trade", Step: Year, Unit: "gdp", Source: WorldBank, Code: "NE.EXP.GNFS.ZS"},
	{ID: "imports", Topic: "trade", Step: Year, Unit: "gdp", Source: WorldBank, Code: "NE.IMP.GNFS.ZS"},
	{ID: "fdi", Topic: "trade", Step: Year, Unit: "gdp", Source: WorldBank, Code: "BX.KLT.DINV.WD.GD.ZS"},
	{ID: "reserves", Topic: "trade", Step: Year, Unit: "usd", Source: WorldBank, Code: "FI.RES.TOTL.CD"},
	{ID: "market-cap", Topic: "trade", Step: Year, Unit: "gdp", Source: WorldBank, Code: "CM.MKT.LCAP.GD.ZS"},

	{ID: "population", Topic: "people", Step: Year, Unit: "people", Source: WorldBank, Code: "SP.POP.TOTL"},
	{ID: "population-growth", Topic: "people", Step: Year, Unit: "percent", Source: WorldBank, Code: "SP.POP.GROW"},
	{ID: "old", Topic: "people", Step: Year, Unit: "percent", Source: WorldBank, Code: "SP.POP.65UP.TO.ZS"},
	{ID: "births", Topic: "people", Step: Year, Unit: "children", Source: WorldBank, Code: "SP.DYN.TFRT.IN"},
	{ID: "life", Topic: "people", Step: Year, Unit: "years", Source: WorldBank, Code: "SP.DYN.LE00.IN"},
	{ID: "urban", Topic: "people", Step: Year, Unit: "percent", Source: WorldBank, Code: "SP.URB.TOTL.IN.ZS"},
	{ID: "gini", Topic: "people", Step: Year, Unit: "index", Source: WorldBank, Code: "SI.POV.GINI"},
}

var byID = func() map[string]*Indicator {
	out := map[string]*Indicator{}
	for i := range Indicators {
		out[Indicators[i].ID] = &Indicators[i]
	}
	return out
}()

// Known is whether there is such an indicator.
func Known(id string) bool { return byID[id] != nil }
