package pine

import "math"

// What a script reads of its strategy.

func initStrategyVars() {
	builtinVars["strategy.long"] = func(*compiler) cx { return konstX(1) }
	builtinVars["strategy.short"] = func(*compiler) cx { return konstX(-1) }
	for k, v := range map[string]string{
		"strategy.fixed":                        "fixed",
		"strategy.percent_of_equity":            "percent_of_equity",
		"strategy.cash":                         "cash",
		"strategy.commission.percent":           "percent",
		"strategy.commission.cash_per_order":    "cash_per_order",
		"strategy.commission.cash_per_contract": "cash_per_contract",
		"strategy.oca.cancel":                   "cancel",
		"strategy.oca.reduce":                   "reduce",
		"strategy.oca.none":                     "none",
		"strategy.direction.all":                "all",
		"strategy.direction.long":               "long",
		"strategy.direction.short":              "short",
	} {
		builtinVars[k] = func(*compiler) cx { return strX(v) }
	}

	read := func(f func(m *Machine, st *strategyState) float64) func(*compiler) cx {
		return func(*compiler) cx {
			return numX(func(m *Machine) float64 {
				if m.strat == nil {
					return 0
				}
				return f(m, m.strat)
			})
		}
	}
	// With a history of their own.
	kept := func(f func(m *Machine, st *strategyState) float64, past func(st *strategyState) []float64) func(*compiler) cx {
		return func(c *compiler) cx {
			v := read(f)(c)
			v.hist = func(m *Machine, k int) float64 {
				switch {
				case m.strat == nil:
					return 0
				case k == 0:
					return f(m, m.strat)
				case k > m.i:
					return nan
				}
				return past(m.strat)[m.i-k]
			}
			return v
		}
	}
	builtinVars["strategy.position_size"] = kept(func(_ *Machine, st *strategyState) float64 { return float64(st.posSide) * st.posQty },
		func(st *strategyState) []float64 { return st.posSizeHist })
	builtinVars["strategy.equity"] = kept(func(m *Machine, st *strategyState) float64 { return st.equity(st.price) },
		func(st *strategyState) []float64 { return st.equityCurve })

	pct := func(v float64, st *strategyState) float64 { return v / st.cfg.InitialCapital * 100 }
	for name, f := range map[string]func(m *Machine, st *strategyState) float64{
		"initial_capital": func(_ *Machine, st *strategyState) float64 { return st.cfg.InitialCapital },
		// The fee of an open entry is paid: a loss of its own until the trade closes.
		"netprofit":           func(_ *Machine, st *strategyState) float64 { return st.settled() - st.cfg.InitialCapital },
		"netprofit_percent":   func(_ *Machine, st *strategyState) float64 { return pct(st.settled()-st.cfg.InitialCapital, st) },
		"openprofit":          func(m *Machine, st *strategyState) float64 { return st.ahead(st.price) },
		"openprofit_percent":  func(m *Machine, st *strategyState) float64 { return ratio(st.ahead(st.price)*100, st.settled()) },
		"grossprofit":         func(_ *Machine, st *strategyState) float64 { return st.both().profit },
		"grossprofit_percent": func(_ *Machine, st *strategyState) float64 { return pct(st.both().profit, st) },
		"grossloss":           func(_ *Machine, st *strategyState) float64 { return st.both().loss + st.posFee },
		"grossloss_percent":   func(_ *Machine, st *strategyState) float64 { return pct(st.both().loss+st.posFee, st) },
		"closedtrades":        func(_ *Machine, st *strategyState) float64 { return float64(len(st.trades)) },
		// None are ever dropped.
		"closedtrades.first_index": func(_ *Machine, st *strategyState) float64 { return 0 },
		"opentrades":               func(_ *Machine, st *strategyState) float64 { return float64(st.openLots()) },
		"wintrades":                func(_ *Machine, st *strategyState) float64 { return float64(st.both().wins) },
		"losstrades":               func(_ *Machine, st *strategyState) float64 { return float64(st.both().losses) },
		"eventrades": func(_ *Machine, st *strategyState) float64 {
			t := st.both()
			return float64(t.trades - t.wins - t.losses)
		},
		"position_avg_price": func(_ *Machine, st *strategyState) float64 {
			if st.posSide == 0 {
				return nan
			}
			return st.posPrice
		},
		"margin_liquidation_price": func(_ *Machine, st *strategyState) float64 { return st.liquidation() },
		"opentrades.capital_held": func(m *Machine, st *strategyState) float64 {
			return st.price * st.posQty * st.point * st.margin(st.posSide)
		},
		"max_drawdown":             func(_ *Machine, st *strategyState) float64 { return st.down },
		"max_drawdown_percent":     func(_ *Machine, st *strategyState) float64 { return st.downPct },
		"max_runup":                func(_ *Machine, st *strategyState) float64 { return st.up },
		"max_runup_percent":        func(_ *Machine, st *strategyState) float64 { return st.upPct },
		"max_contracts_held_all":   func(_ *Machine, st *strategyState) float64 { return st.both().held },
		"max_contracts_held_long":  func(_ *Machine, st *strategyState) float64 { return st.sides[0].held },
		"max_contracts_held_short": func(_ *Machine, st *strategyState) float64 { return st.sides[1].held },
		"avg_trade": func(_ *Machine, st *strategyState) float64 {
			return ratio(st.settled()-st.cfg.InitialCapital, float64(len(st.trades)))
		},
		"avg_trade_percent":         stat(func(s *StrategyStats) float64 { return s.AvgTradePct }),
		"avg_winning_trade":         stat(func(s *StrategyStats) float64 { return s.AvgWin }),
		"avg_winning_trade_percent": stat(func(s *StrategyStats) float64 { return s.AvgWinPct }),
		"avg_losing_trade": func(_ *Machine, st *strategyState) float64 {
			t := st.both()
			return ratio(t.loss+st.posFee, float64(t.losses))
		},
		"avg_losing_trade_percent": stat(func(s *StrategyStats) float64 { return -s.AvgLossPct }),
	} {
		builtinVars["strategy."+name] = read(f)
	}
	builtinVars["strategy.position_entry_name"] = func(*compiler) cx {
		return cx{k: kStr, s: func(m *Machine) string {
			if m.strat != nil {
				for _, l := range m.strat.lots {
					if l.qty > 0 {
						return l.entryID
					}
				}
			}
			return ""
		}}
	}
	builtinVars["strategy.account_currency"] = func(*compiler) cx {
		return cx{k: kStr, simple: true, s: func(m *Machine) string {
			return orElse(m.root().s.config(m.root().env.Broker).Currency, m.info().Currency)
		}}
	}

	// strategy.closedtrades.profit(n) and the like: na for a trade there is
	// not.
	field := func(open bool, num func(t *StrategyTrade) float64, text func(t *StrategyTrade) string) *bfn {
		return &bfn{params: []string{"trade_num"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{"trade_num"}, "trade_num"); err != nil {
				return cx{}, err
			}
			at := a[0].f
			find := func(m *Machine) *StrategyTrade {
				n := at(m)
				if m.strat == nil || !(n >= 0) {
					return nil
				}
				if !open {
					if n >= float64(len(m.strat.trades)) {
						return nil
					}
					return &m.strat.trades[int(n)]
				}
				for k := range m.strat.lots {
					if l := &m.strat.lots[k]; l.qty > 0 {
						if n--; n < 0 {
							t := m.strat.openTrade(l, m.strat.price)
							return &t
						}
					}
				}
				return nil
			}
			if text != nil {
				return cx{k: kStr, s: func(m *Machine) string {
					if t := find(m); t != nil {
						return text(t)
					}
					return naStr
				}}, nil
			}
			return numX(func(m *Machine) float64 {
				if t := find(m); t != nil {
					return num(t)
				}
				return nan
			}), nil
		}}
	}
	for name, f := range map[string]func(t *StrategyTrade) float64{
		"commission":           func(t *StrategyTrade) float64 { return t.Fee },
		"entry_bar_index":      func(t *StrategyTrade) float64 { return float64(t.EntryBar) },
		"entry_price":          func(t *StrategyTrade) float64 { return t.Entry },
		"entry_time":           func(t *StrategyTrade) float64 { return float64(t.EntryTime) },
		"exit_bar_index":       func(t *StrategyTrade) float64 { return float64(t.ExitBar) },
		"exit_price":           func(t *StrategyTrade) float64 { return t.Exit },
		"exit_time":            func(t *StrategyTrade) float64 { return float64(t.ExitTime) },
		"max_drawdown":         func(t *StrategyTrade) float64 { return t.Drawdown },
		"max_drawdown_percent": func(t *StrategyTrade) float64 { return t.DrawdownPct },
		"max_runup":            func(t *StrategyTrade) float64 { return t.RunUp },
		"max_runup_percent":    func(t *StrategyTrade) float64 { return t.RunUpPct },
		"profit":               func(t *StrategyTrade) float64 { return t.PnL },
		"profit_percent":       func(t *StrategyTrade) float64 { return t.ReturnPct },
		"size":                 func(t *StrategyTrade) float64 { return float64(t.Side) * t.Qty },
	} {
		builtinFuncs["strategy.closedtrades."+name] = field(false, f, nil)
		if len(name) < 5 || name[:5] != "exit_" {
			builtinFuncs["strategy.opentrades."+name] = field(true, f, nil)
		}
	}
	for name, f := range map[string]func(t *StrategyTrade) string{
		"entry_id":      func(t *StrategyTrade) string { return t.EntryID },
		"entry_comment": func(t *StrategyTrade) string { return t.EntryComment },
		"exit_id":       func(t *StrategyTrade) string { return t.ExitOrder },
		"exit_comment":  func(t *StrategyTrade) string { return t.ExitComment },
	} {
		builtinFuncs["strategy.closedtrades."+name] = field(false, nil, f)
		if name[:5] != "exit_" {
			builtinFuncs["strategy.opentrades."+name] = field(true, nil, f)
		}
	}

	one := func(param string, f func(m *Machine, v float64) float64) *bfn {
		return &bfn{params: []string{param}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if err := need(x, a, []string{param}, param); err != nil {
				return cx{}, err
			}
			v := a[0].f
			return typed(numX(func(m *Machine) float64 { return f(m, v(m)) }), "float"), nil
		}}
	}
	rate := func(m *Machine) float64 { return m.root().env.Broker.rateAt(m.bars[m.i].T) }
	builtinFuncs["strategy.convert_to_account"] = one("value", func(m *Machine, v float64) float64 { return v * rate(m) })
	builtinFuncs["strategy.convert_to_symbol"] = one("value", func(m *Machine, v float64) float64 { return v / rate(m) })
	builtinFuncs["strategy.default_entry_qty"] = one("fill_price", func(m *Machine, v float64) float64 {
		if m.strat == nil || math.IsNaN(v) {
			return nan
		}
		return m.strat.defaultQty(v)
	})
}

func stat(f func(s *StrategyStats) float64) func(m *Machine, st *strategyState) float64 {
	return func(_ *Machine, st *strategyState) float64 {
		s := st.both().stats(st.cfg.InitialCapital)
		return f(&s)
	}
}
