// Package outgoing is the one door through which this program tells anybody
// anything: webhooks, push messages, e-mail, their tests and further tries. What
// only asks a source for data does not come by here.
//
// Behind a door that is shut no name is looked up and no connection made. A nil
// or zero Door is shut, so whoever forgets it sends nothing; app.New alone opens
// one. TestWaysOut (cmd/chartwick) fails for code that connects without it.
package outgoing

import (
	"context"
	"errors"
	"net"
)

// ErrShut is all that comes of a message at a door that is shut.
var ErrShut = errors.New("this installation sends nothing")

// Dial makes a connection, as net.Dialer.DialContext does.
type Dial = func(ctx context.Context, network, address string) (net.Conn, error)

// Door lets messages out, or not. It never changes.
type Door struct{ open bool }

// New is an open door, or one that is shut for good with silent.
func New(silent bool) *Door { return &Door{open: !silent} }

// Shut is whether nothing gets out.
func (d *Door) Shut() bool { return d == nil || !d.open }

// Through is dial behind the door.
func (d *Door) Through(dial Dial) Dial {
	return func(ctx context.Context, network, address string) (net.Conn, error) {
		if d.Shut() {
			return nil, ErrShut
		}
		return dial(ctx, network, address)
	}
}
