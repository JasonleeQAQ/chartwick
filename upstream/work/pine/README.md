# pine

A compiler and runtime for Pine Script v1 to v6 (what is supported: `docs/PINE-SUPPORT.md` at the top of the repository). It runs a
script on a slice of bars and hands back plots, drawings, trades and events; it does no I/O of its own.

```go
s, err := pine.CompileWith(src, pine.Options{Resolve: libraries})          // pine.Errors(err) lists all of them
m := s.RunData(ctx, prev, bars, inputs, from, env, pine.Requests{Data: d}) // prev: the machine of the last run, or nil
if m.Err != nil { … }                                                       // a *pine.RunError with bar, line and column
```

## Added to OpenBar's API

Everything upstream exports is still there under its name.

**Compile**: `CompileWith(src, Options{Resolve})`, `Resolver func(user, name string, version int) (source string, err error)` for `import user/name/1`;
`Errors(err) []*Error`; `Error.Line/Col/File`; `Script.Version`, `Script.Warnings` (with lines), `Script.IsLibrary`, `Script.Requests()` (needs data besides the
chart's), `Script.OrderMessage` (`//@strategy_alert_message`); `Input.Type/Confirm/Inactive/Group/Inline`; `Names()` lists all built-ins.

**Env**: `Info *SymbolInfo` (syminfo.*, session hours, analyst figures in `Numbers`), `InputText` (text of inputs without options, by place), `VisibleFrom/VisibleTo`,
`ChartType`, `Now`, `Profile`; from our first change `Cancel`, `MaxSteps`, `MaxArrayElems` with `ErrCanceled`, `ErrStepLimit`, `ErrAllocLimit`.

**Data of other symbols and timeframes** (`data.go`): `Script.RunData`, `Data` (below), `BarOptions`, `ValueQuery`, `Value`, `Requests{Data, MaxAge, Max}`,
`ErrNoSymbol`, `ErrNoSource`, `AggregateBars`.

**Results**: `Machine.AlertEvents(from) []AlertEvent` (alert(), alertcondition() and order fills by bar, messages filled in), `FillPlaceholders`,
`FillOrderPlaceholders`, `Machine.Profile() []LineProfile`, `Machine.Bytes()` and `Env.Weigh`/`Weighed` (what a run keeps, finished or going on; count new fields in `bytes.go`), `Machine.InactiveInputs`, `LogEntry.Time/Line`, `RunError.Line/Col/File`,
`Plot.LineStyle` and what else the structs in `run.go` say.

**Strategies**: `StrategyConfig` (margin, limit assumption, close rule, bar magnifier, risk-free rate …), `StrategyTrade` (run-up, drawdown, cumulative
profit, comments, margin call), `StrategyResult.All/Long/Short StrategyStats`, `.MaxRunup…`, `.MaxDrawdownIntrabar…`, `.Sharpe`, `.Sortino` (formulas: `monthly` in
`stratstats.go`), `.BuyHold`, `.Open`, `.Fills []OrderFill`, `.Rejected`, `.DrawdownCurve()`, `.BuyHoldCurve(bars)`. Ratios can be NaN (nothing to divide)
or +Inf (no loss): JSON has neither.
`Env.Broker` (`BrokerOptions`) changes the properties, sets when trading begins, gives currency rates and reports progress.

## What the host implements

```go
type Data interface {
	Bars(ctx context.Context, symbol, interval string, from, to int64, opt BarOptions) ([]market.Bar, SymbolInfo, error)
	Values(ctx context.Context, q ValueQuery) ([]Value, error)
}
```

`Bars` gives the bars opening in [from, to), oldest first, at most `opt.Limit` of the newest; `interval` is written as in scripts (`"5"`, `"240"`, `"D"`, `"30S"`).
`ErrNoSymbol` is na to a call with `ignore_invalid_symbol` and stops others. `Values` gives dated numbers (dividends, splits, earnings, financial, economic,
currency_rate), dated 0:00 in the exchange's time zone; `ErrNoSource` is na. Both are called from several goroutines.

A run never waits: one that meets a request without data notes it and stops at the end of the bar; `RunData` fetches what was noted, up to 6 at a time, and
runs again. At most 40 different requests, 100,000 bars each, 500,000 together. What was fetched stays with the machine and is asked for again after
`MaxAge` (15 s), its newest bars only. In replay the host must leave out bars that end after the chart's last one.

## Files

`lex parse module compile decl fixed expected look types typenames loops counted` the compiler, `advice advice_fixed` its warnings · `run runtime profile events size varip varip_held` a run · `builtins tamore array matrix linalg dict strings
numformat times calendar info udt obj table tile footprint` the library · `security secrun slice freeze timeframe tickers charttypes values data` requests ·
`strategy stratvars stratrun broker broker_fill stratstats` strategies · `layout ops window arrayrun` what makes a run fast (below) ·
`cmd/pinesame` compares two versions of the engine.

## What makes a run fast

A script becomes closures, one for each operation. Where the time goes, on a chart of 20,000 bars, is the calls between them and the memory they are spread over,
not the arithmetic. So:

- **Registers** (`layout.go`). What is known as a bar begins is in `Machine.regs`: constants and settings, which every bar starts with (`Machine.blank`, copied), the
  vars of the bar before, and the bar's open, high, low, close, volume, `bar_index` … A compiled value (`cx`) says in `reg` when a register has it.
- **Operators by place** (`ops.go`). `num` is a number to read, from a register or from a closure, and each operator has a closure for each of the four cases. `cx.test`
  is a condition without the way over 1 and 0; `a and b and c` is `a and (b and c)`, each of the two by place too, so that what stops at `a` is one closure.
- **Closures hold little.** One that uses a `cx` keeps all of it alive, a large struct at another place in memory: take what it needs out first
  (`x := c.operand(v)`, `f := v.f`, `n := c.span(length)`).
- **Whoever wraps `cx.f` drops the other ways** to the value: `v.with(f)`, never `v.f = f` on a value that came from elsewhere.
- **Things are changed where they are.** Arrays and drawings are found by id without a map lookup when they are the ones used last, and the setters of a drawing
  write into it (`kept.edit`). `kept.set` works on a copy: for functions that run code of the script on the way.
- **A window that moves by a bar keeps what holds.** The highest value of the bar before is still it unless it leaves (`extreme`, `window.go`), and the pairs that make
  up `ta.rci` are whole numbers, to which a bar adds some and from which it takes some (`tamore.go`). Only what stays exact is kept so: a sum taken along from bar to bar
  would drift from the sum of the window, and results must not change. What is kept goes with the length it is of, and is na after a bar without the call.
- **What is the same on every bar is read once.** A run keeps the first sessions and time zones it was given (`Machine.session`, `Machine.zone`), and the date and
  time of the bar it is on (`Machine.date`).
- **The order stays.** The left operand is read before the right one is worked out, a step is counted for each statement, also one with nothing left to do, and
  `m.at` is set where it was: results, error positions, budgets and profiles must not change with speed.

After a change to the parser or the compiler, let it be given nonsense for some minutes: `go test ./pine -run '^$' -fuzz FuzzSource -fuzztime 5m -fuzzminimizetime 20x`, and `FuzzCalls` for
functions called with whatever fits or does not. A script that takes above 20 seconds counts as a find.
(Without `-fuzzminimizetime` Go spends a minute on each input that shows something new, and seems to stand still.)

After a change to the compiler or a built-in function, compare all results with those of the engine before it (the command's comment has the details):

```sh
old=$(mktemp -d) && git archive <before> upstream/work | tar -x -C $old
paths="$old/upstream/work/pine $old/upstream/work/indicators server/internal/indicators/library/pine seed/indicators"   # the same for both
root=$PWD; run() { (cd $1/upstream/work && go build -o $2 ./pine/cmd/pinesame) && $2 -made 500 ${@:3} $paths; }
for k in $(seq 8); do     # about 25 minutes of processor time in all
  run $old $old/before -part $k/8 -o $old/$k.txt
  run $root $old/after -part $k/8 -with $old/$k.txt   # prints the runs that differ, then: -dump 'script series step'
done
```
