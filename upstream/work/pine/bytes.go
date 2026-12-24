package pine

import "reflect"

// Bytes is about what m keeps in memory: all it has by the bar, the bars,
// what its arrays, maps, objects and drawings hold with every text in them,
// its trades, and what its requests brought. What is shared may be counted
// for each that has it, but nothing is left out: a host lets go of old runs
// by it. TestBytesLeavesNothingOut looks after that.
func (m *Machine) Bytes() int64 {
	n := m.ownBytes() + m.s.Bytes()
	if m.feeds != nil {
		n += m.feeds.size()
	}
	return n
}

// Bytes is about what a compiled script keeps: a function's body is there
// once for each call of it, so that a short one can take many megabytes.
func (s *Script) Bytes() int64 {
	n := 8<<10 + 44*int64(s.spent)
	for _, f := range s.files {
		n += int64(len(f.src))
	}
	return n
}

// weight is Bytes of a run that is going on, with those it is a request of.
func (m *Machine) weight() (n int64) {
	for ; m != nil; m = m.parent {
		n += m.ownBytes()
		if fs := m.env.feeds; fs != nil && m.parent == nil {
			n += fs.size()
		}
	}
	return n
}

const (
	numberSize = 8
	textSize   = 16 // of a string, without what it says
	inMap      = 64 // a key, a number or a pointer in a map, and the room beside it
)

func sizeOf[T any]() int64 { return int64(reflect.TypeFor[T]().Size()) }

// room is what a slice takes, without what its elements lead to.
func room[T any](s []T) int64 { return int64(cap(s)) * sizeOf[T]() }

// said is what texts take.
func said(texts ...string) (n int64) {
	for _, s := range texts {
		n += textSize + int64(len(s))
	}
	return n
}

// all is s with what is left past its end, which it keeps as well.
func all[T any](s []T) []T { return s[:cap(s)] }

func (m *Machine) ownBytes() int64 {
	n := sizeOf[Machine]() + room(m.regs) + room(m.blank) + room(m.args) + room(m.bars) + m.prefix.size() + room(m.writable)
	for _, set := range [][][]float64{m.Plots, m.PlotColors, m.FillColors, m.FillTopVal, m.FillBotVal, m.FillTopCol, m.FillBotCol,
		m.BgColors, m.BarColors, m.ShapeVals, m.ShapeCols, m.ShapeTextCols, m.AlertVals, m.buf} {
		for _, col := range set {
			n += 24 + room(col)
		}
	}
	for _, c := range m.PlotCandles {
		n += sizeOf[CandleSeries]() + int64(cap(c.Open))*6*numberSize
	}
	for _, c := range m.constants {
		n += inMap + room(c)
	}
	n += int64(len(m.Display)+len(m.ShowLast)+len(m.Chosen)+len(m.tradingDays.others))*inMap + room(m.tradingDays.late)
	n += said(all(m.str)...) + said(all(m.savedStrings)...) + m.savedVarip.size() + m.texts.size()
	for _, text := range m.env.InputText {
		n += inMap + said(text)
	}
	for _, s := range m.sessions {
		n += sizeOf[session]() + said(s.spec, s.days) + room(s.hours)
	}
	for _, z := range m.zones {
		n += said(z.name)
	}
	for expr, p := range m.regexps {
		n += inMap + said(expr) + 2048 + int64(p.size)*100
	}
	n += m.notesSize() + m.arrs.size() + m.obj.size() + int64(len(m.marks.arrs)+len(m.marks.objs))*inMap + room(m.marks.todo)
	if m.prof != nil {
		n += int64(len(m.prof.at)) * (inMap + sizeOf[LineProfile]())
	}
	for _, col := range m.frozen {
		n += room(col)
		for _, f := range col {
			n += f.size()
		}
	}
	n += m.strat.size() + m.savedStrat.sizeBeside(m.strat) + m.Strategy.size()
	for _, site := range m.secs {
		n += inMap
		for _, r := range site.runs {
			n += inMap + sizeOf[secRun]() + sizeOf[secKey]() + room(r.of) + room(r.keys) + room(r.ends) + room(r.long)
			if r.sub != nil {
				n += r.sub.ownBytes()
			}
		}
	}
	return n
}

func (p *barPrefix) size() int64 {
	n := room(p.chunks) + room(p.tail)
	for _, h := range p.chunks {
		n += said(h.Value()) + inMap
	}
	return n
}

func (f *feeds) size() int64 {
	n := sizeOf[feeds]() + room(f.needs) + int64(len(f.used)+len(f.ranges))*2*inMap
	one := func(f *feed) {
		for ; f != nil; f = f.prev {
			n += 2*inMap + sizeOf[feed]() + room(f.bars) + room(f.vals)
		}
	}
	for k, f := range f.bars {
		n += sizeOf[barsKey]() + said(k.symbol)
		one(f)
	}
	for k, f := range f.values {
		n += said(k.Symbol, k.Field, k.Kind)
		one(f)
	}
	return n
}

func (t *texts) size() int64 { return t.said + int64(len(t.list))*2*inMap }

func (v *varipState) size() int64 {
	return room(v.nums) + room(v.begun) + said(all(v.strs)...) + said(all(v.texts)...)
}

// notesSize is of the logs and alerts.
func (m *Machine) notesSize() int64 {
	n := m.logged + m.savedLogged + 2*(room(m.Logs)+room(m.savedLogs))
	for _, a := range all(m.alertNotes) {
		n += sizeOf[alertNote]() + int64(len(a.text))
	}
	for _, a := range all(m.AlertCalls) {
		n += sizeOf[AlertCall]() + int64(len(a.Message))
	}
	return n
}

func (a *arrays) size() int64 {
	n := int64(len(a.byID)+len(a.refs)+len(a.noted))*inMap + room(a.spare) + room(a.room) + room(a.before) + a.views.size(nil)
	for _, x := range a.byID {
		n += sizeOf[array]() + room(x.v)
	}
	for _, x := range a.spare {
		n += sizeOf[array]() + room(x.v)
	}
	for _, p := range a.before {
		n += room(p.values) + room(p.backup)
	}
	return n
}

// size is what the objects of a kind take, inside what one of them leads to.
func (k *kept[T]) size(inside func(*T) int64) int64 {
	each := inMap + sizeOf[T]()
	n := int64(len(k.byID)+len(k.spare)+len(k.before))*each + room(k.order) + room(k.oldOrder) + room(k.spare)
	if inside == nil {
		return n
	}
	for _, v := range k.byID {
		n += inside(v)
	}
	for _, p := range k.before {
		n += inside(&p.value)
	}
	return n
}

func (o *objects) size() int64 {
	return o.labels.size(func(l *Label) int64 { return int64(len(l.Text) + len(l.Tooltip)) }) +
		o.lines.size(nil) +
		o.boxes.size(func(b *Box) int64 { return int64(len(b.Text)) }) +
		o.fills.size(nil) +
		o.polylines.size(func(p *polylineRef) int64 { return room(p.points) + room(p.style.Points) }) +
		o.tables.size(func(t *Table) int64 {
			n := room(t.Cells) + room(t.Merges)
			for i := range t.Cells {
				n += int64(len(t.Cells[i].Text) + len(t.Cells[i].Tooltip))
			}
			return n
		}) +
		o.points.size(nil) + o.tilesSize() +
		o.udts.size(func(o *inst) int64 { return room(o.nums) + said(o.strs...) }) +
		o.mats.size(func(x **matrix) int64 {
			if *x == nil {
				return 0
			}
			return sizeOf[matrix]() + room((*x).v)
		}) +
		o.dicts.size(func(x **dict) int64 {
			d := *x
			if d == nil {
				return 0
			}
			return sizeOf[dict]() + int64(len(d.at))*inMap + room(d.keys) + room(d.vals) + room(d.gone)
		})
}

func (f *frozen) size() int64 {
	if f == nil {
		return 0
	}
	n := sizeOf[frozen]() + room(f.nums) + said(f.texts...) + room(f.kids) + f.keys.size()
	for _, k := range f.kids {
		n += k.size()
	}
	return n
}

func (st *strategyState) size() int64 {
	if st == nil {
		return 0
	}
	return st.working() + st.noted + room(st.trades) + room(st.signals) + room(st.fills) + room(st.equityCurve) + room(st.posSizeHist)
}

// sizeBeside is of the state saved of now: where it has not gone on, the
// trades and histories are the same.
func (st *strategyState) sizeBeside(now *strategyState) int64 {
	if st == nil {
		return 0
	}
	if now == nil || !same(st.trades, now.trades) || cap(st.equityCurve) != cap(now.equityCurve) {
		return st.size()
	}
	n := st.working()
	if !same(st.signals, now.signals) {
		n += room(st.signals)
	}
	if !same(st.fills, now.fills) {
		n += room(st.fills)
	}
	return n
}

// same tells whether a is in the array of b, and so keeps nothing more.
func same[T any](a, b []T) bool { return cap(a) == 0 || cap(b) > 0 && &all(a)[0] == &all(b)[0] }

// working is what the orders and the open position take.
func (st *strategyState) working() int64 {
	n := sizeOf[strategyState]() + room(st.path) + room(st.lots) + room(st.pending) + room(st.exits) + room(st.trails) + room(st.spents)
	for _, l := range all(st.lots) {
		n += int64(len(l.entryID) + len(l.comment))
	}
	for i := range all(st.pending) {
		o := &all(st.pending)[i]
		n += int64(len(o.id) + len(o.comment) + len(o.alert) + len(o.group) + len(o.oca))
	}
	for i := range all(st.exits) {
		e := &all(st.exits)[i]
		n += int64(len(e.id)+len(e.from)+len(e.group)) + said(e.comments[:]...) + said(e.alerts[:]...)
	}
	for _, t := range all(st.trails) {
		n += int64(len(t.exit))
	}
	for _, s := range all(st.spents) {
		n += int64(len(s.exit))
	}
	return n
}

// size leaves out the trades, signals and fills: they are the state's.
func (r *StrategyResult) size() int64 {
	if r == nil {
		return 0
	}
	n := sizeOf[StrategyResult]() + room(r.EquityCurve) + said(r.PosEntryID)
	for i := range r.Open {
		n += r.Open[i].size()
	}
	return n
}

func (t *StrategyTrade) size() int64 {
	return sizeOf[StrategyTrade]() + t.said()
}

func (t *StrategyTrade) said() int64 {
	return int64(len(t.EntryID) + len(t.ExitID) + len(t.EntryComment) + len(t.ExitOrder) + len(t.ExitComment))
}
