package alerts

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"reflect"
	"regexp"
	"slices"
	"strings"

	"chartwick/internal/happening"
	"chartwick/internal/provider"
	"chartwick/internal/safehttp"
)

// UpsertInput is what a request may say of an alert. Without Conditions it is
// read as version 1.
type UpsertInput struct {
	Name        string      `json:"name"`
	Symbol      string      `json:"symbol"`
	Watchlist   string      `json:"watchlist"`
	TF          string      `json:"tf"`
	Session     string      `json:"session"`
	Adj         string      `json:"adj"`
	Conditions  []Condition `json:"conditions"`
	Trigger     string      `json:"trigger"`
	CooldownSec int         `json:"cooldownSec"`
	ExpiresAt   int64       `json:"expiresAt"`
	PricedAt    int64       `json:"pricedAt,omitempty"` // of an alert that comes back: see Alert.pricedAt
	Message     string      `json:"message"`
	Notify      *Notify     `json:"notify"`
	Enabled     *bool       `json:"enabled"`
	Legacy

	// later is whether a script that is not here yet will be when the alert
	// is made: only asked while a file is checked.
	later func(id string) bool
}

// input is a as a request would say it.
func (a *Alert) input() UpsertInput {
	c := a.clone()
	return UpsertInput{
		Name: c.Name, Symbol: c.Symbol, Watchlist: c.Watchlist, TF: c.TF, Session: c.Session, Adj: c.Adj, Conditions: c.Conditions,
		Trigger: c.Trigger, CooldownSec: c.CooldownSec, ExpiresAt: c.ExpiresAt, Message: c.Message, Notify: &c.Notify,
		Enabled: &c.Enabled,
	}
}

func bad(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalidAlert}, args...)...)
}

var (
	soundRe = regexp.MustCompile(`^[a-z0-9_-]{1,32}$`)
	docIDRe = regexp.MustCompile(`^[A-Za-z0-9_.:~|-]{1,160}$`)
)

// build makes an alert of in, which replaces existing if that is not nil.
func (m *Manager) build(in UpsertInput, existing *Alert) (Alert, error) {
	if len(in.Conditions) == 0 && !in.fromLegacy(existing) {
		return Alert{}, bad("no conditions")
	}
	now := m.now().Unix()
	a := Alert{
		ID: newID("al"), Name: oneLine(in.Name), Watchlist: strings.TrimSpace(in.Watchlist),
		Trigger: in.Trigger, CooldownSec: in.CooldownSec, ExpiresAt: in.ExpiresAt,
		Message: strings.TrimSpace(printable(in.Message)), Enabled: true, CreatedAt: now, UpdatedAt: now, ArmedAt: now,
		Conditions: in.Conditions, Notify: Notify{Popup: true},
	}
	if existing == nil && in.PricedAt > 0 && in.PricedAt < now {
		a.PricedAt = in.PricedAt
	}
	if existing != nil {
		a.ID, a.CreatedAt, a.ArmedAt, a.Enabled = existing.ID, existing.CreatedAt, existing.ArmedAt, existing.Enabled
		a.LastTriggeredAt, a.TriggerCount, a.Stopped = existing.LastTriggeredAt, existing.TriggerCount, existing.Stopped
		a.Notify, a.Split = existing.clone().Notify, existing.Split
		// Also within a second: which of two is the older one counts, see sortIn.
		a.UpdatedAt = max(now, existing.UpdatedAt+1)
	}
	if in.Enabled != nil {
		a.Enabled = *in.Enabled
	}
	switch {
	case len(a.Name) > MaxNameLen:
		return a, bad("the name is longer than %d characters", MaxNameLen)
	case len(a.Message) > MaxMessageLen:
		return a, bad("the message is longer than %d characters", MaxMessageLen)
	case in.ExpiresAt < 0:
		return a, bad("invalid expiresAt")
	}
	if existing == nil && a.Enabled && a.ExpiresAt > 0 && a.ExpiresAt <= now {
		return a, bad("expiresAt is in the past")
	}

	if err := m.whose(&a, in); err != nil {
		return a, err
	}
	if a.Trigger == "" {
		a.Trigger = TriggerOnce
	}
	switch a.Trigger {
	case TriggerOnce, TriggerPerBar, TriggerBarClose, TriggerPerMinute:
		a.CooldownSec = 0
	case TriggerEvery:
		if a.CooldownSec < 0 || a.CooldownSec > MaxCooldown {
			return a, bad("cooldownSec must be from 0 to %d", MaxCooldown)
		}
	default:
		return a, bad("unknown trigger %q", a.Trigger)
	}

	if in.Notify != nil {
		a.Notify = *in.Notify
	}
	if s := a.Notify.Sound; s != nil && (!soundRe.MatchString(s.ID) || s.Seconds < 0 || s.Seconds > 60) {
		return a, bad("invalid sound")
	}
	if w := a.Notify.Webhook; w != nil {
		if w.URL = strings.TrimSpace(w.URL); w.URL == "" {
			a.Notify.Webhook = nil
		} else if err := safehttp.CheckURL(w.URL); err != nil {
			return a, bad("webhook: %v", err)
		}
	}

	keepSplits(a.Conditions, existing, now)
	if err := m.checkConditions(&a, existing, in.later); err != nil {
		return a, err
	}
	a.Notify.Again = a.Notify.Again && a.staysOn()
	return a, nil
}

// whose sets and checks the symbol or list, the bar size and the session.
func (m *Manager) whose(a *Alert, in UpsertInput) error {
	symbol := "US:SPY" // stands in for a list's symbols below
	if c := a.Conditions; len(c) == 1 && c[0].Left.Type == SrcEvent && c[0].Left.Event != nil && (c[0].Left.Event.OfScreen() || c[0].Left.Event.Kind == happening.Story && c[0].Left.Event.Flow != "") {
		a.Watchlist = "" // the flow or the screen says of what
		return nil
	}
	if a.Watchlist != "" {
		if len(a.Watchlist) > 80 {
			return bad("invalid watchlist")
		}
	} else {
		var ok bool
		if symbol, ok = m.normalizeSymbol(in.Symbol); !ok {
			return bad("invalid symbol %q", in.Symbol)
		}
		a.Symbol = symbol
	}
	if tf := strings.TrimSpace(in.TF); tf != "" {
		name, size, ok := provider.ParseTF(tf)
		if !ok {
			return bad("invalid timeframe %q", tf)
		}
		if a.Symbol != "" && !provider.HasBars(symbol, size) {
			return bad("%s has no bars of %s", symbol, name)
		}
		a.TF = name
	}
	switch s := strings.ToLower(strings.TrimSpace(in.Session)); s {
	case "":
	case provider.SessionRTH, provider.SessionETH:
		if a.Watchlist != "" || slices.Contains(provider.Sessions(symbol), s) && s != provider.DefaultSession(symbol) {
			a.Session = s
		}
	default:
		return bad("invalid session %q", in.Session)
	}
	switch in.Adj {
	case "", "dividends":
	case provider.AdjSplits:
		if a.Watchlist != "" || provider.PaysDividends(symbol) {
			a.Adj = in.Adj
		}
	case provider.AdjBack:
		if a.Watchlist == "" && provider.Rolled(symbol) {
			a.Adj = in.Adj
		}
	default:
		return bad("invalid adj %q", in.Adj)
	}
	return nil
}

func (m *Manager) checkConditions(a, existing *Alert, later func(id string) bool) error {
	if len(a.Conditions) > MaxConditions {
		return bad("more than %d conditions", MaxConditions)
	}
	// A script may have broken since: that must not keep an alert from being
	// renamed or switched off.
	strict := existing == nil
	onBars := false
	for i := range a.Conditions {
		c := &a.Conditions[i]
		if len(a.Conditions) > 1 && (c.Left.Type == SrcAlert || c.Left.Type == SrcOrder) {
			return bad("alert() calls and orders of a strategy cannot be joined with other conditions")
		}
		if err := m.checkCondition(a, c); err != nil {
			if len(a.Conditions) > 1 {
				return fmt.Errorf("%w (condition %d)", err, i+1)
			}
			return err
		}
		if len(a.Conditions) > 1 && (c.Left.Type == SrcTime || c.Left.Type == SrcEvent || c.Left.Type == SrcFigure || c.Left.Type == SrcReport || c.plan() != nil) {
			return bad("a time, an event, a figure of a company, the prices of a position and the levels of a drawing cannot be joined with other conditions")
		}
		onBars = onBars || isMoving(c.Op)
		for _, o := range c.operands() {
			onBars = onBars || o.IndicatorID != "" || o.Type == SrcFootprint || o.Drawing != nil && !o.Drawing.fixed()
		}
	}
	if err := m.checkMoment(a, existing); err != nil {
		return err
	}
	if a.event() != nil {
		a.setEvent()
		return nil
	}
	if a.company() != nil {
		return m.setCompany(a)
	}
	if onBars && a.TF == "" {
		return bad("tf is required: this alert is judged on bars")
	}
	if a.Conditions[0].Left.Type == SrcAlert || a.Conditions[0].Left.Type == SrcOrder {
		a.Trigger, a.CooldownSec = TriggerEvery, 0 // the script says when
	}
	if m.ind == nil || !strict && reflect.DeepEqual(a.Conditions, existing.Conditions) {
		return nil
	}
	for i := range a.Conditions {
		for _, o := range a.Conditions[i].operands() {
			if later != nil && later(o.IndicatorID) {
				continue
			}
			if err := m.checkScript(o); err != nil {
				return err
			}
		}
	}
	return nil
}

func (m *Manager) checkCondition(a *Alert, c *Condition) error {
	if c.TF != "" {
		name, size, ok := provider.ParseTF(strings.TrimSpace(c.TF))
		if !ok || a.Symbol != "" && !provider.HasBars(a.Symbol, size) {
			return bad("invalid timeframe %q", c.TF)
		}
		if c.TF = name; c.TF == a.TF {
			c.TF = ""
		} else if _, own, _ := provider.ParseTF(a.TF); a.TF == "" || provider.IntervalMs(size) < provider.IntervalMs(own) {
			return bad("the timeframe of a condition cannot be shorter than the alert's")
		}
	}
	// "Another plot of the same indicator" need not say which one again.
	for _, o := range []*Operand{c.Right, c.Right2} {
		if o != nil && o.Type == SrcPlot && o.IndicatorID == "" && c.Left.Type == SrcPlot {
			o.IndicatorID, o.Inputs, o.Strategy = c.Left.IndicatorID, c.Left.Inputs, c.Left.Strategy
		}
	}
	for _, o := range c.operands() {
		if err := checkOperand(o); err != nil {
			return err
		}
	}
	if err := checkLevels(a, c); err != nil {
		return err
	}
	if err := checkPrints(a, c); err != nil {
		return err
	}
	switch l := c.Left.Type; l {
	case SrcTime:
		if r := c.Right; r == nil || r.Type != SrcTime && (r.Drawing == nil || r.Drawing.Shape != ShapeTime) {
			return bad("the clock needs a time or a vertical line to reach")
		} else if r.Type == SrcTime && r.At <= 0 {
			return bad("the time is missing")
		}
		c.Left.At = 0
		c.Op, c.Right2, c.Bars, c.TF = OpReaches, nil, 0, ""
		return nil
	case SrcEvent:
		c.Op, c.Right, c.Right2, c.Bars, c.TF = OpHappens, nil, nil, 0, ""
		return nil
	case SrcFigure, SrcReport:
		return checkCompany(c)
	case SrcCondition, SrcAlert, SrcOrder:
		c.Op, c.Right, c.Right2, c.Bars = OpFires, nil, nil, 0
		return nil
	case SrcFootprint:
		if c.Op == OpFires {
			return nil
		}
	case SrcPrice, SrcPlot:
	default:
		return bad("the left side must be a price or something of a script, not %q", l)
	}
	for _, o := range c.operands()[1:] {
		if o.Type == SrcCondition || o.Type == SrcAlert || o.Type == SrcOrder || o.Type == SrcEvent || o.Type == SrcFigure || o.Type == SrcReport {
			return bad("%q can only be the left side", o.Type)
		}
		if o.Type == SrcTime || o.Drawing != nil && o.Drawing.Shape == ShapeTime {
			return bad("only the clock reaches a time")
		}
		if o.Type == SrcForecast {
			return bad("only a report is compared with the forecast")
		}
	}
	if c.plan() != nil {
		if c.Left.Type != SrcPrice || c.Left.Field != "" || c.Op != OpCrossing {
			return bad("the prices of a position and the levels of a drawing are watched for the price crossing them")
		}
		c.Right2, c.Bars, c.TF = nil, 0, ""
		return nil
	}
	if c.Right2 != nil && c.Right2.Drawing != nil && c.Right2.Drawing.prices() != nil {
		return bad("the second bound must be a line")
	}

	two := c.Right != nil && c.Right.Drawing != nil && c.Right.Drawing.twoSided()
	switch {
	case c.Op == OpCrossing || c.Op == OpCrossingUp || c.Op == OpCrossingDown || c.Op == OpGreater || c.Op == OpLess:
		if c.Right == nil {
			return bad("%s needs a right side", c.Op)
		}
		if two {
			return bad("%s needs one side of the drawing: set its edge", c.Op)
		}
		c.Right2, c.Bars = nil, 0
	case isChannel(c.Op):
		if c.Right == nil {
			return bad("%s needs the bounds of a channel", c.Op)
		}
		if two {
			c.Right2 = nil
		} else if c.Right2 == nil {
			return bad("%s needs a second bound", c.Op)
		}
		if c.Right2 != nil && c.Right2.Drawing != nil && c.Right2.Drawing.twoSided() {
			return bad("the second bound must be a line")
		}
		c.Bars = 0
	case isMoving(c.Op):
		if c.Right == nil || c.Right.Type != SrcValue || *c.Right.Value <= 0 {
			return bad("%s needs an amount above 0", c.Op)
		}
		if c.Bars < 1 || c.Bars > MaxMovingBars {
			return bad("bars must be from 1 to %d", MaxMovingBars)
		}
		c.Right2 = nil
	default:
		return bad("unknown operator %q", c.Op)
	}
	return nil
}

func checkOperand(o *Operand) error {
	clean := Operand{Type: o.Type}
	switch o.Type {
	case SrcValue:
		if o.Value == nil || !finite(*o.Value) {
			return bad("a value must be a finite number")
		}
		clean.Value = o.Value
	case SrcPrice:
		switch o.Field {
		case "", "close":
		case "open", "high", "low":
			clean.Field = o.Field
		default:
			return bad("unknown price %q", o.Field)
		}
	case SrcTime:
		if o.At < 0 || o.At > 1<<40 {
			return bad("invalid time")
		}
		clean.At = o.At
	case SrcPlot, SrcCondition, SrcAlert, SrcOrder:
		clean.IndicatorID = strings.TrimSpace(o.IndicatorID)
		if clean.IndicatorID == "" || len(clean.IndicatorID) > 128 {
			return bad("indicatorId is required")
		}
		if len(o.Inputs) > 0 {
			if b, err := json.Marshal(o.Inputs); err != nil || len(b) > maxInputsBytes {
				return bad("too many inputs")
			}
			clean.Inputs = o.Inputs
		}
		clean.Strategy = o.Strategy
		if o.Type == SrcPlot || o.Type == SrcCondition {
			if o.Plot < 0 || o.Plot > 500 {
				return bad("invalid plot")
			}
			clean.Plot, clean.PlotTitle = o.Plot, cut(oneLine(o.PlotTitle), 200)
		}
	case SrcEvent:
		if err := checkEvent(o); err != nil {
			return err
		}
		clean.Event = o.Event
	case SrcFigure, SrcReport:
		if err := checkFigure(o); err != nil {
			return err
		}
		clean.Figure = o.Figure
	case SrcForecast:
	case SrcDrawing:
		if err := checkDrawing(o.Drawing); err != nil {
			return err
		}
		clean.Drawing = o.Drawing
	case SrcFootprint:
		if err := checkPrint(o); err != nil {
			return err
		}
		clean.Inputs = o.Inputs
	case SrcLevel:
		if err := checkLevel(o); err != nil {
			return err
		}
		clean.Inputs = o.Inputs
	default:
		return bad("unknown source %q", o.Type)
	}
	*o = clean
	return nil
}

func checkDrawing(d *Drawing) error {
	if d == nil {
		return bad("the drawing is missing")
	}
	if d.DocID != "" && !docIDRe.MatchString(d.DocID) || len(d.ID) > 100 || len(d.Tool) > maxToolName {
		return bad("invalid drawing")
	}
	if d.Shape == "" {
		d.Shape = toolShapes[toolKey(d.Tool)]
		if left, right := toolExtends(d.Tool); left || right {
			d.ExtendLeft, d.ExtendRight = d.ExtendLeft || left, d.ExtendRight || right
		}
	}
	switch d.Shape {
	case ShapeLevel, ShapeLine, ShapeBox, ShapeChannel, ShapeLevels, ShapeTime, ShapePlan, ShapeVWAP:
	default:
		return bad("alerts cannot watch the drawing %q", d.Tool)
	}
	if len(d.Points) < d.needPoints() || len(d.Points) > maxAnchors {
		return bad("the drawing needs %d to %d points", d.needPoints(), maxAnchors)
	}
	for _, p := range d.Points {
		if !finite(p.P) || p.T < 0 || p.T > 1<<40 {
			return bad("the drawing has an invalid point")
		}
	}
	switch d.Edge {
	case "", "upper", "lower", "middle":
	default:
		return bad("unknown edge %q", d.Edge)
	}
	if d.Shape != ShapeLevels {
		d.Levels, d.Texts = nil, nil
	}
	if len(d.Levels) > maxLevels || slices.ContainsFunc(d.Levels, func(v float64) bool { return !finite(v) }) {
		return bad("the drawing has more than %d levels, or an invalid one", maxLevels)
	}
	d.setLevels(d.Levels)
	d.Texts = tidyWords(d.Texts)
	if d.Shape == ShapeLevels && (d.Level == nil || !finite(*d.Level)) {
		return bad("the drawing needs a level")
	}
	if d.Shape == ShapeVWAP {
		if err := checkVWAP(d); err != nil {
			return err
		}
	}
	d.Gone = false
	if d.Mod < 0 || d.Mod > maxMod {
		d.Mod = 0
	}
	return nil
}

// checkScript is whether the script of o has what o names.
func (m *Manager) checkScript(o *Operand) error {
	if o.IndicatorID == "" {
		return nil
	}
	_, source, ok := m.ind.GetSource(o.IndicatorID)
	if !ok {
		return bad("indicator %q not found", o.IndicatorID)
	}
	s, _, serr := m.ind.Compile(source)
	if serr != nil {
		return bad("the script does not compile: %s", serr.Message)
	}
	if !s.IsStrategy || o.Strategy.Key() == "" {
		o.Strategy = nil
	} else if err := o.Strategy.Check(s.Strategy); err != nil {
		return bad("%s", err)
	}
	switch o.Type {
	case SrcPlot:
		var titles []string
		for _, p := range s.Plots {
			titles = append(titles, p.Title)
		}
		i := pick(titles, o.Plot, o.PlotTitle)
		if i < 0 {
			return bad("the indicator has no plot %d %q", o.Plot, o.PlotTitle)
		}
		if s.Plots[i].OHLC() {
			return bad("candles of an indicator are not a line")
		}
		o.Plot, o.PlotTitle = i, titles[i]
	case SrcCondition:
		var titles []string
		for _, c := range s.Alerts {
			titles = append(titles, c.Title)
		}
		i := pick(titles, o.Plot, o.PlotTitle)
		if i < 0 {
			return bad("the script has no alertcondition() %q", o.PlotTitle)
		}
		o.Plot, o.PlotTitle = i, titles[i]
	case SrcAlert:
		if !s.HasAlertCall {
			return bad("the script does not call alert()")
		}
	case SrcOrder:
		if !s.IsStrategy {
			return bad("the script is not a strategy")
		}
	}
	return nil
}

// pick finds what an alert names among titles: at its index if the title is
// still there, else by the title, else by the index.
func pick(titles []string, index int, title string) int {
	inRange := index >= 0 && index < len(titles)
	if title != "" && !(inRange && strings.EqualFold(titles[index], title)) {
		for i, t := range titles {
			if strings.EqualFold(t, title) {
				return i
			}
		}
	}
	if inRange {
		return index
	}
	return -1
}

func (m *Manager) normalizeSymbol(raw string) (string, bool) {
	raw = strings.TrimSpace(raw)
	if m.mapper != nil {
		return m.mapper.Normalize(raw)
	}
	return raw, provider.ValidSymbol(raw)
}

func oneLine(s string) string {
	return strings.Join(strings.Fields(printable(s)), " ")
}

func newID(prefix string) string {
	var buf [8]byte
	_, _ = rand.Read(buf[:])
	return prefix + "-" + hex.EncodeToString(buf[:])
}
