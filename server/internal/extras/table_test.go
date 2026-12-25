package extras

import (
	"fmt"
	"strings"
	"testing"
)

const head = "# source: made up\n# date: 2026-01-31\n"

func TestTable(t *testing.T) {
	got, err := ReadTable([]byte("\ufeff# A remark: of no meaning\r\n# Source: made up\r\n# date: 2026-01-31\n# index: a = A\n# index: b = B\n\n a \tb\n#c\td\n\tx\n"), 10, 2, "index")
	if err != nil || got.Source != "made up" || got.Date != "2026-01-31" || strings.Join(got.Head["index"], "|") != "a = A|b = B" || len(got.Head) != 3 {
		t.Fatalf("%+v %v", got, err)
	}
	if len(got.Rows) != 2 || got.Rows[0].Line != 7 || got.Rows[0].Field(0) != "a" || got.Rows[0].Field(1) != "b" || got.Rows[0].Field(2) != "" || got.Rows[1].Field(0) != "" || got.Rows[1].Field(1) != "x" || got.Faults.Err() != nil {
		t.Errorf("%+v %v", got.Rows, got.Faults.Err())
	}
}

func TestTableWithABrokenHead(t *testing.T) {
	for name, text := range map[string]string{
		"empty": "", "none": "a\tb\n", "no date": "# source: x\na\n", "no source": "# date: 2026-01-31\na\n", "a day that is none": "# source: x\n# date: 2026-02-31\na\n",
		"a date with words": "# source: x\n# date: yesterday\na\n", "two sources": "# source: x\n" + head + "a\n", "after the first line": "a\n" + head, "too late": "# source: x\na\n# date: 2026-01-31\n",
		"an empty source": "# source:\n# date: 2026-01-31\na\n", "a control character": "# source: x\x1b[2J\n# date: 2026-01-31\na\n", "turned around": "# source: x\u202e\n# date: 2026-01-31\na\n",
		"long": "# source: " + strings.Repeat("x", 201) + "\n# date: 2026-01-31\na\n", "UTF-16": "\xff\xfe#\x00 \x00s\x00",
	} {
		if got, err := ReadTable([]byte(text), 10, 2); err == nil || got != nil {
			t.Errorf("%s: %+v", name, got)
		}
	}
}

func TestLinesThatAreLeftOut(t *testing.T) {
	got, err := ReadTable([]byte(head+"good\na\tb\tc\nx\x00\nx\u200by\n\xb9\xfa\n"+strings.Repeat("x", 201)+"\na\r b\nalso good\tb\n"), 10, 2)
	if err != nil || len(got.Rows) != 2 || got.Rows[1].Field(0) != "also good" {
		t.Fatalf("%+v %v", got, err)
	}
	why := got.Faults.Err().Error()
	if !strings.HasPrefix(why, "6 lines are left out: line 4: more than 2 fields; line 5: ") || !strings.HasSuffix(why, "; and 1 more") || strings.Contains(why, "\x00") {
		t.Error(why)
	}
	var many strings.Builder
	for i := range 20 {
		fmt.Fprintln(&many, i)
	}
	got, err = ReadTable([]byte(head+many.String()), 12, 2)
	if err != nil || len(got.Rows) != 12 || !strings.HasPrefix(got.Faults.Err().Error(), "8 lines are left out: line 15: there are more than 12") {
		t.Errorf("%d rows, %v, %v", len(got.Rows), got.Faults.Err(), err)
	}
}
