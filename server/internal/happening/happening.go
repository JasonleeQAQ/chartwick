// Package happening has the words in which the alerts ask what has happened,
// and in which the news and the calendars answer.
package happening

// Kinds of events.
const (
	Story    = "story"    // a new one, by the words of its title
	Earnings = "earnings" // the next report is so many days away
	Results  = "results"  // a company has reported
	Filing   = "filing"   // of one of the forms, or of any
	Enters   = "enters"   // a symbol meets the conditions of a saved screen
	Leaves   = "leaves"   // it no longer does
)

// Event is what is waited for.
type Event struct {
	Kind string `json:"kind"`
	// Of a story: lists with commas, one of Words must be in the title and
	// none of Not may be. Lang is "en", "zh" or "" for both. Flow is the id of
	// a saved news flow, instead of a symbol; of Enters and Leaves, of a
	// saved screen.
	Words string `json:"words,omitempty"`
	Not   string `json:"not,omitempty"`
	Lang  string `json:"lang,omitempty"`
	Flow  string `json:"flow,omitempty"`
	Days  int    `json:"days,omitempty"` // before a report
	// Forms of a filing: "8-K"; none for all.
	Forms []string `json:"forms,omitempty"`
}

// OfScreen is whether it is about a saved screen.
func (e Event) OfScreen() bool { return e.Kind == Enters || e.Kind == Leaves }

// Watch is the question about one alert.
type Watch struct {
	Event
	Symbols []string
}

// Happening is one thing that was told.
type Happening struct {
	Symbol string // "" for a story of a market
	// Keys name it. Of two that share one, only the first is told of.
	Keys []string
	// Names are what another may have too, as offices and daily columns use one
	// title again and again: of two that share a name, the later one is told of
	// too if it is Again or more after the other.
	Names []string
	At    int64 // Unix seconds
	// Fresh is set when At says whether it is newer than the alert; else what
	// is there when the alert first looks is old.
	Fresh bool
	Text  string // what the message says when the user has written none
	Title string // of a story, or the form of a filing
	Paper string
	Date  string // YYYY-MM-DD, of a report
	URL   string
}

// Again is after how many seconds the same name is something new: less than a
// day, for what comes every day.
const Again = 18 * 3600

// Found is the answer.
type Found struct {
	List []Happening
	// Known are the symbols whose events are known.
	Known []string
	// Problem is why nothing can be told, nil for nothing wrong.
	Problem *Problem
}

// Problem is one the user has to settle.
type Problem struct {
	Code    string
	Message string
	Zh      string
}

// Codes of problems.
const (
	NoFlow     = "flow_missing"
	ChartFlow  = "flow_of_chart" // it follows the symbol of the chart
	NoList     = "watchlist_missing"
	NoRoom     = "no_room"    // more is waited for than may be asked for
	NoAnswer   = "no_answer"  // the sources have been silent for long
	NoCompany  = "no_company" // only US companies file and report here
	NoScreen   = "screen_missing"
	OldScreen  = "screen_old"  // saved by a version that did not say what it asks
	WideScreen = "screen_wide" // more results than are compared
	SlowScreen = "screen_slow" // the averages it asks for are not worked out
)
