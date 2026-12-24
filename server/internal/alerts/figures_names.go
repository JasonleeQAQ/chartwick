package alerts

import (
	"cmp"
	"fmt"
	"math"
	"strings"
)

// Units of figures.
const (
	unitTimes = ""      // a plain number: a ratio
	unitPart  = "%"     // percent
	unitMoney = "$"     // dollars, large
	unitShare = "share" // dollars a share
	unitYears = "years"
	unitDays  = "days"
)

type figureName struct{ name, unit string }

// figureNames are the figures there are alerts on, by the ids of the columns
// of the package markets.
var figureNames = func() map[string]figureName {
	out := map[string]figureName{
		"pe": {"P/E", unitTimes}, "cap": {"market value", unitMoney},
		"ps": {"P/S", unitTimes}, "pb": {"P/B", unitTimes}, "ptb": {"P/tangible book", unitTimes}, "pfcf": {"P/FCF", unitTimes}, "evEbitda": {"EV/EBITDA", unitTimes}, "peg": {"PEG", unitTimes}, "ev": {"enterprise value", unitMoney},
		"earnYield": {"earnings yield", unitPart}, "buyYield": {"buyback yield", unitPart},
		"divYield": {"dividend yield", unitPart}, "divShare": {"dividends a share", unitShare}, "divYears": {"years of raised dividends", unitYears}, "exDays": {"days to the ex-date", unitDays},
		"fromHigh": {"distance from the 52-week high", unitPart}, "fromLow": {"distance from the 52-week low", unitPart},
	}
	periods := map[rune]string{'q': "of the quarter", 'y': "of the year", 't': "of 12 months"}
	for _, f := range []struct{ id, periods, name, unit string }{
		{"grossM", "qyt", "gross margin", unitPart}, {"operM", "qyt", "operating margin", unitPart}, {"ebitdaM", "qyt", "EBITDA margin", unitPart},
		{"netM", "qyt", "net margin", unitPart}, {"fcfM", "qyt", "free cash flow margin", unitPart},
		{"roe", "yt", "return on equity", unitPart}, {"roa", "yt", "return on assets", unitPart}, {"roic", "yt", "return on invested capital", unitPart},
		{"revenueG", "qyt", "revenue growth", unitPart}, {"incomeG", "qyt", "net income growth", unitPart}, {"epsG", "qyt", "EPS growth", unitPart},
		{"ebitdaG", "qyt", "EBITDA growth", unitPart}, {"fcfG", "qyt", "free cash flow growth", unitPart},
		{"revenue", "qyt", "revenue", unitMoney}, {"gross", "qyt", "gross profit", unitMoney}, {"oper", "qyt", "operating income", unitMoney},
		{"ebitda", "qyt", "EBITDA", unitMoney}, {"income", "qyt", "net income", unitMoney}, {"research", "qyt", "research and development", unitMoney},
		{"epsD", "qyt", "EPS", unitShare},
		{"cash", "qy", "cash", unitMoney}, {"assets", "qy", "assets", unitMoney}, {"owed", "qy", "liabilities", unitMoney}, {"debt", "qy", "debt", unitMoney},
		{"netDebt", "qy", "net debt", unitMoney}, {"equity", "qy", "equity", unitMoney}, {"book", "qy", "book value a share", unitShare},
		{"current", "qy", "current ratio", unitTimes}, {"quick", "qy", "quick ratio", unitTimes}, {"debtEquity", "qy", "debt to equity", unitTimes},
		{"debtEbitda", "yt", "debt to EBITDA", unitTimes}, {"cover", "yt", "interest cover", unitTimes},
		{"cashOper", "qyt", "operating cash flow", unitMoney}, {"capex", "qyt", "capital expenditure", unitMoney}, {"fcf", "qyt", "free cash flow", unitMoney},
		{"paidOut", "qyt", "dividends paid", unitMoney}, {"buyback", "qyt", "buybacks", unitMoney}, {"payout", "yt", "payout ratio", unitPart},
	} {
		for _, p := range f.periods {
			out[f.id+"."+string(p)] = figureName{f.name + " " + periods[p], f.unit}
		}
	}
	return out
}()

// FigureIDs are the figures there are alerts on.
func FigureIDs() []string {
	out := make([]string, 0, len(figureNames))
	for id := range figureNames {
		out = append(out, id)
	}
	return out
}

// priced are the figures that change with the price; the others only with a
// report or a day.
var priced = map[string]bool{
	"pe": true, "cap": true, "ps": true, "pb": true, "pfcf": true, "evEbitda": true, "peg": true, "ev": true, "divYield": true, "ptb": true, "earnYield": true, "buyYield": true, "fromHigh": true, "fromLow": true,
}

// Why a figure is not known.
const (
	whyReading = "reading" // the reports are still to be read
	whyLoss    = "loss"
)

// whyNot is what each reason is called, in English and in Chinese. The code of
// one that is not here is that of a figure the company does not report.
var whyNot = map[string][2]string{
	whyLoss:    {"it lost money over the last four quarters", "过去四个季度亏损"},
	"few":      {"fewer than four quarters are known", "已知的季度不足四个"},
	"unfiled":  {"it files no earnings that can be read", "没有可读取的盈利申报"},
	"unsure":   {"the sources contradict each other", "各来源互相矛盾"},
	"none":     {"it files nothing with the SEC that can be read", "没有可读取的 SEC 申报"},
	"currency": {"it does not report in dollars", "不以美元申报"},
	"old":      {"its last report is more than 15 months old", "最近一期报告已超过 15 个月"},
	"blank":    {"the company reports none, or none above zero", "公司没有这一项，或者不大于零"},
}

func codeOf(symbol string) string {
	if _, code, ok := strings.Cut(symbol, ":"); ok {
		return code
	}
	return symbol
}

func missing(symbol, id, why string) (problem, hint *Problem) {
	if why == whyReading {
		return nil, reading(symbol, id)
	}
	words, ok := whyNot[why]
	if !ok {
		words = whyNot["blank"]
	}
	return &Problem{
		Code: ErrNoFigure, Message: codeOf(symbol) + " has no " + figureNames[id].name + " now: " + words[0] + ". The alert goes on when there is one",
		Zh: codeOf(symbol) + " 现在没有这个数值：" + words[1] + "。有了之后提醒会继续",
	}, nil
}

func reading(symbol, _ string) *Problem {
	return &Problem{Code: HintReading, Message: "The reports of " + codeOf(symbol) + " are still being read", Zh: codeOf(symbol) + " 的财报还在读取"}
}

func noForecastYet(symbol string) *Problem {
	return &Problem{
		Code:    HintNoForecast,
		Message: "No forecast for the next report of " + codeOf(symbol) + " is known yet. The alert compares with the one the report comes with, and says so if there is none",
		Zh:      "目前还没有 " + codeOf(symbol) + " 下一期财报的预期。提醒会与财报附带的预期比较；如果到时仍没有，会在这里说明",
	}
}

func noValue(symbol, id, date string) *Problem {
	name := map[string]string{ReportEPS: "EPS", ReportRevenue: "revenue"}[id]
	return &Problem{
		Code:    ErrNoFigure,
		Message: "The " + name + " of the quarter " + codeOf(symbol) + " reported on " + date + " cannot be read. The alert waits for the next report",
		Zh:      "读不到 " + codeOf(symbol) + " " + date + " 财报的季度" + map[string]string{ReportEPS: "每股收益", ReportRevenue: "营收"}[id] + "。提醒等待下一期",
	}
}

func noForecast(symbol, date string) *Problem {
	return &Problem{
		Code:    ErrNoForecast,
		Message: "The report of " + codeOf(symbol) + " of " + date + " came without a forecast to compare with. The alert waits for the next one",
		Zh:      codeOf(symbol) + " " + date + " 的财报没有可比较的预期。提醒等待下一期",
	}
}

func noCompany(symbol string) *Problem {
	return &Problem{Code: ErrNoCompany, Message: codeOf(symbol) + " is no US stock: the figures of its company are not known", Zh: codeOf(symbol) + " 不是美股，没有公司数据"}
}

// unitText is v as a message has it: 3.41T, 29.98, 1.8%.
func unitText(v float64, unit string) string {
	if !finite(v) {
		return "NaN"
	}
	switch unit {
	case unitMoney:
		for _, s := range []struct {
			from float64
			name string
		}{{1e12, "T"}, {1e9, "B"}, {1e6, "M"}} {
			if math.Abs(v) >= s.from*0.9995 {
				return formatNumber(math.Round(v/s.from*100)/100) + s.name
			}
		}
		return formatNumber(math.Round(v))
	case unitPart:
		return formatNumber(math.Round(v*100)/100) + "%"
	case unitYears, unitDays:
		return formatNumber(math.Round(v))
	}
	return formatNumber(math.Round(v*1e4) / 1e4)
}

var figureWords = map[string]string{
	OpGreater: "above", OpLess: "below", OpCrossing: "crossing", OpCrossingUp: "crossing up", OpCrossingDown: "crossing down",
}

// figureText is "AAPL P/E 29.98, below 30 (price 183.2; to 2026-09-30; SEC, Sina)".
func figureText(symbol, op string, h *toldFigure, price float64) string {
	var notes []string
	if priced[h.id] && price > 0 {
		notes = append(notes, "price "+formatNumber(price))
	}
	if h.period != "" {
		notes = append(notes, "to "+h.period)
	}
	if h.source != "" {
		notes = append(notes, h.source)
	}
	text := codeOf(symbol) + " " + figureNames[h.id].name + " " + unitText(h.value, h.unit) + ", " + figureWords[op] + " " + levelText(h)
	if len(notes) > 0 {
		text += " (" + strings.Join(notes, "; ") + ")"
	}
	return text
}

// levelText is the level with all the digits it was given, so that 30 and
// 30.00004 are not told as the same.
func levelText(h *toldFigure) string {
	if h.unit == unitMoney {
		return unitText(h.level, h.unit)
	}
	if h.unit == unitPart {
		return formatNumber(h.level) + "%"
	}
	return formatNumber(h.level)
}

// reportText is "AAPL reported EPS 1.85 for Sep 2026: above the forecast of
// 1.77 by 4.5% (Nasdaq)".
func reportText(symbol, op string, h *toldFigure, forecast bool) string {
	name := map[string]string{ReportEPS: "EPS", ReportRevenue: "revenue"}[h.id]
	text := codeOf(symbol) + " reported " + name + " " + unitText(h.value, h.unit)
	if h.period != "" {
		text += " for " + h.period
	}
	surprise := ""
	if finite(h.surprise) {
		surprise = fmt.Sprintf("%.1f%%", math.Abs(h.surprise))
	}
	if forecast {
		text += ": " + figureWords[op] + " the forecast of " + unitText(h.forecast, h.unit)
		if surprise != "" {
			text += " by " + surprise
		}
	} else {
		text += ", " + figureWords[op] + " " + levelText(h)
		if finite(h.forecast) {
			text += "; the forecast was " + unitText(h.forecast, h.unit)
			if surprise != "" {
				text += ", surprise " + map[bool]string{true: "+", false: "-"}[h.surprise >= 0] + surprise
			}
		}
	}
	return text + " (" + cmp.Or(h.source, "unknown source") + ")"
}

// value is what a placeholder of an alert on a company stands for.
func (h *toldFigure) placeholder(key string) (v string, text, ok bool) {
	num := func(v float64) (string, bool, bool) { return formatNumber(v), false, true }
	switch key {
	case "figure.name":
		if h.report {
			return map[string]string{ReportEPS: "EPS", ReportRevenue: "revenue"}[h.id], true, true
		}
		return figureNames[h.id].name, true, true
	case "figure.value":
		return num(h.value)
	case "figure.level":
		return num(h.level)
	case "figure.forecast":
		return num(h.forecast)
	case "figure.surprise":
		return num(math.Round(h.surprise*100) / 100)
	case "figure.period":
		return h.period, true, true
	case "figure.source":
		return h.source, true, true
	case "figure.text":
		return h.text, true, true
	}
	return "", false, false
}
