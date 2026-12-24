package mail

import (
	"strings"
	"testing"
)

func TestSettings(t *testing.T) {
	if m, err := Open(Config{}); m != nil || err != nil {
		t.Errorf("without settings: %v %v", m, err)
	}
	ok := Settings{Server: "smtp.example.com:465", User: "me@example.com", Password: "p"}
	if c, err := ok.check(); err != nil || c.from != "me@example.com" || c.to != "me@example.com" {
		t.Errorf("%+v %v", c, err)
	}
	for name, change := range map[string]func(*Settings){
		"no port":           func(s *Settings) { s.Server = "smtp.example.com" },
		"no server":         func(s *Settings) { s.Server = "" },
		"no password":       func(s *Settings) { s.Password = "" },
		"user no address":   func(s *Settings) { s.User = "hidden-name" },
		"two receivers":     func(s *Settings) { s.To = "a@example.com, b@example.com" },
		"a line in it":      func(s *Settings) { s.To = "a@example.com\r\nRCPT TO:<b@example.com>" },
		"a line in server":  func(s *Settings) { s.Server = "smtp.example.com\n:465" },
		"nothing but quote": func(s *Settings) { s.From = `"a b"@example.com` },
	} {
		s := ok
		change(&s)
		m, err := Open(Config{Settings: s})
		if err == nil {
			m.Close()
			t.Errorf("%s: taken", name)
		} else if strings.Contains(err.Error(), "hidden") || strings.Contains(err.Error(), "b@") {
			t.Errorf("%s: the error tells a setting: %v", name, err)
		}
	}
	for address, public := range map[string]bool{"127.0.0.1:465": false, "10.0.0.5:465": false, "100.100.1.1:465": false, "[::1]:465": false, "[::ffff:192.168.1.1]:465": false, "93.184.215.14:465": true} {
		if err := onlyPublic("tcp", address, nil); (err == nil) != public {
			t.Errorf("%s: %v", address, err)
		}
	}
}
