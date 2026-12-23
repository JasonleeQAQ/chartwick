package pine

import "candle/lang"

// LogEntry is what log.info, log.warning or log.error wrote, on a bar.
type LogEntry struct {
	Bar   int
	Level string // "info", "warning" or "error"
	Msg   string
	Time  int64 // when the bar opens, in milliseconds
	Line  int   // the call's line in the script, 0 in a library
}

// maxLogs are the newest log entries a run keeps.
const maxLogs = 500

func (m *Machine) log(e LogEntry) {
	if len(m.Logs) == cap(m.Logs) { // they move, and those dropped before are gone
		m.logged = 0
		for i := range m.Logs {
			m.logged += int64(len(m.Logs[i].Msg))
		}
	}
	m.logged += int64(len(e.Msg))
	if m.Logs = append(m.Logs, e); len(m.Logs) > maxLogs {
		m.Logs = m.Logs[len(m.Logs)-maxLogs:]
	}
}

func init() {
	builtinFuncs["runtime.error"] = &bfn{params: []string{"message"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
		if !given(a[0]) || a[0].k != kStr {
			return cx{}, errAt(x.t, "runtime.error 要一段文字，说出了什么错")
		}
		msg := a[0].text()
		return cx{k: kVoid, f: func(m *Machine) float64 {
			panic(m.fault(lang.Words{Shown: msg(m)}))
		}}, nil
	}}
	for _, level := range []string{"info", "warning", "error"} {
		builtinFuncs["log."+level] = &bfn{params: []string{"message", "arg…"}, compile: func(c *compiler, a []cx, x *callX) (cx, error) {
			if !given(a[0]) || a[0].k != kStr {
				return cx{}, errAt(x.t, "%s 的第一个参数要是文字", x.fn)
			}
			write := a[0].text()
			if len(a) > 1 && given(a[1]) {
				write = c.formatter(a[0], a[1:])
			}
			at := int32(x.t.start)
			return cx{k: kVoid, f: func(m *Machine) float64 {
				m.log(LogEntry{Bar: m.i, Level: level, Msg: write(m), Time: m.bars[m.i].T, Line: m.lineOf(at)})
				return nan
			}}, nil
		}}
	}
}
