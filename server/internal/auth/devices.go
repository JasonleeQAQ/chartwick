package auth

import (
	"encoding/json"
	"fmt"
	"os"
	"slices"
	"time"

	"chartwick/internal/fsutil"
)

// A device that has signed in before is not held up by the wrong passwords of
// strangers, wherever they come from. It has a count of its own instead, also
// across restarts: its cookie, copied, must not be a way to try passwords
// without an end.

const devicesFile = "device-tries.json"

var deviceLimits = []limit{{15 * time.Minute, 10}, {24 * time.Hour, 30}}

// limit is how many tries are looked at within a time.
type limit struct {
	within time.Duration
	most   int
}

// counted are those of the times, Unix seconds, that still count for the
// limits, the last of which is the longest, and whether one more is looked at.
func counted(limits []limit, at []int64, now time.Time) (left []int64, more bool) {
	more = true
	for _, l := range limits {
		left = nil
		for _, t := range at {
			if t > now.Add(-l.within).Unix() && t <= now.Unix() {
				left = append(left, t)
			}
		}
		more = more && len(left) < l.most
	}
	return left, more
}

// tryDeviceLocked counts a try of a known device before its password is looked
// at, so that many at once are not more than one after the other.
func (m *Manager) tryDeviceLocked(device string) (at int64, err error) {
	left, more := counted(deviceLimits, m.deviceTries[device], m.now())
	if !more {
		return 0, ErrRateLimited
	}
	at = m.now().Unix()
	m.deviceTries[device] = append(left, at)
	return at, nil
}

// rightDeviceLocked takes back the try of a right password. The wrong ones stay:
// a device that signs in gets a new cookie and with it a new count, and a copy
// of the old one gets no new tries by that.
func (m *Manager) rightDeviceLocked(device string, at int64) {
	list := m.deviceTries[device]
	if i := slices.Index(list, at); i >= 0 {
		list = slices.Delete(list, i, i+1)
	}
	if m.deviceTries[device] = list; len(list) == 0 {
		delete(m.deviceTries, device)
	}
}

func (m *Manager) wrongDeviceLocked(device string) {
	if _, more := counted(deviceLimits, m.deviceTries[device], m.now()); !more {
		m.warn("login: too many wrong passwords from a device that has signed in before; it has to wait")
	}
	for d, at := range m.deviceTries {
		if left, _ := counted(deviceLimits, at, m.now()); len(left) == 0 {
			delete(m.deviceTries, d)
		}
	}
	data, err := json.Marshal(m.deviceTries)
	if err == nil {
		err = fsutil.WriteFileAtomic(m.devicesPath, data)
	}
	if err != nil { // it counts all the same, until a restart
		m.warn(fmt.Sprintf("write %s: %v", devicesFile, err))
	}
}

func (m *Manager) loadDeviceTries() {
	data, err := os.ReadFile(m.devicesPath)
	if err == nil {
		err = json.Unmarshal(data, &m.deviceTries)
	}
	if err != nil && !os.IsNotExist(err) {
		m.warn(fmt.Sprintf("read %s: %v: wrong passwords of known devices are counted anew", devicesFile, err))
	}
	if err != nil || m.deviceTries == nil {
		m.deviceTries = map[string][]int64{}
	}
}
