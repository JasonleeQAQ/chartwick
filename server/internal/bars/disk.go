package bars

import (
	"cmp"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	venues "candle/market"

	"chartwick/internal/fsutil"
	"chartwick/internal/provider"
)

// A folder has one file for each series, and at most max of them: those
// written longest ago go.
type folder struct {
	path  string
	max   int
	mu    sync.Mutex
	files map[string]struct{}
}

func openFolder(path string, most int) (*folder, error) {
	f := &folder{path: path, max: most, files: map[string]struct{}{}}
	if path == "" {
		return f, nil
	}
	if err := os.MkdirAll(path, 0o700); err != nil {
		return nil, fmt.Errorf("bars cache mkdir: %w", err)
	}
	if ents, err := os.ReadDir(path); err == nil {
		for _, ent := range ents {
			if !ent.IsDir() && strings.HasSuffix(ent.Name(), ".bin") {
				f.files[ent.Name()] = struct{}{}
			}
		}
		for _, ent := range ents { // a version that does not know them leaves them behind
			if of, ok := strings.CutSuffix(ent.Name(), boughtExt); ok {
				if _, there := f.files[of]; !there {
					_ = os.Remove(filepath.Join(path, ent.Name()))
				}
			}
		}
	}
	return f, nil
}

func (s *Store) folderOf(k cacheKey) *folder {
	if s.minutes != s.cached && k.isMinutes() && s.minutes.takes(fileName(k), func() bool { return s.isListed(k.symbol) }) {
		return s.minutes
	}
	return s.cached
}

// takes is whether a file is in f already, or may still be added.
func (f *folder) takes(name string, wanted func() bool) bool {
	f.mu.Lock()
	_, there := f.files[name]
	room := len(f.files) < maxMinuteFiles
	f.mu.Unlock()
	return there || room && wanted()
}

func (f *folder) has(name string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, there := f.files[name]
	return there
}

// Listed says whose minutes are kept for good; without it, of all symbols.
func (s *Store) Listed(symbols func() []string) { s.listed.Store(&symbols) }

func (s *Store) isListed(symbol string) bool {
	f := s.listed.Load()
	return f == nil || slices.Contains((*f)(), symbol)
}

func fileName(k cacheKey) string {
	sum := sha256.Sum256([]byte(k.symbol + "\x00" + k.interval))
	safe := strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-' {
			return r
		}
		return '_'
	}, k.symbol+"_"+k.interval)
	if len(safe) > 48 {
		safe = safe[:48]
	}
	return safe + "_" + hex.EncodeToString(sum[:6]) + ".bin"
}

func (s *Store) diskPath(k cacheKey) string { return filepath.Join(s.folderOf(k).path, fileName(k)) }

// readDisk reads a series. Minutes were among the other bars until 0.7.0. A
// file of minutes that cannot be read is put aside, not written over: nobody
// has them again.
func (s *Store) readDisk(k cacheKey) (*cacheEntry, error) {
	p := s.diskPath(k)
	e, err := readDiskFile(p, k)
	if errors.Is(err, os.ErrNotExist) && s.folderOf(k) != s.cached {
		if e, err = readDiskFile(filepath.Join(s.cached.path, filepath.Base(p)), k); err == nil {
			e.solidFrom = lastT(e) + 1 // it may have holes that were not noted: nothing is made of it
		}
		return e, err
	}
	if err == nil || errors.Is(err, os.ErrNotExist) || s.folderOf(k) == s.cached {
		return e, err
	}
	for range 3 { // too many open files, say
		time.Sleep(50 * time.Millisecond)
		if e, err = readDiskFile(p, k); err == nil {
			return e, nil
		}
	}
	aside := p + "." + s.now().UTC().Format("20060102-150405") + ".bad"
	log.Printf("warn minutes of %s cannot be read, kept as %s err=%v", k.symbol, filepath.Base(aside), err)
	_ = os.Rename(p, aside)
	return nil, err
}

func (s *Store) writeDisk(k cacheKey, e *cacheEntry) error {
	p := s.diskPath(k)
	if err := writeDiskFile(p, e); err != nil {
		return err
	}
	if provider.TellsBought(k.symbol) {
		if err := writeBought(p+boughtExt, e.bars); err != nil { // the bars are there: it is asked for again
			log.Printf("warn bought volume of %s %s not kept: %v", k.symbol, k.interval, err)
		}
	}
	s.folderOf(k).wrote(filepath.Base(p))
	return nil
}

// wrote counts a file, and removes the oldest when there are too many.
func (f *folder) wrote(name string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, existed := f.files[name]
	f.files[name] = struct{}{}
	if existed || f.max <= 0 || len(f.files) <= f.max {
		return
	}
	ents, err := os.ReadDir(f.path)
	if err != nil {
		return
	}
	type item struct {
		name string
		at   time.Time
	}
	var items []item
	for _, ent := range ents {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".bin") {
			continue
		}
		if fi, err := ent.Info(); err == nil {
			items = append(items, item{ent.Name(), fi.ModTime()})
		}
	}
	slices.SortFunc(items, func(a, b item) int { return cmp.Or(a.at.Compare(b.at), strings.Compare(a.name, b.name)) })
	clear(f.files)
	excess := len(items) - f.max
	for _, it := range items {
		if excess > 0 && it.name != name && os.Remove(filepath.Join(f.path, it.name)) == nil {
			_ = os.Remove(filepath.Join(f.path, it.name+boughtExt))
			excess--
			continue
		}
		f.files[it.name] = struct{}{}
	}
}

// startSeen is said of a history that begins where the file does since the
// exchanges are asked in pages. Before, 1000 bars of any more that were asked
// for passed for all there are.
const startSeen = 4

func writeDiskFile(path string, e *cacheEntry) error {
	buf := make([]byte, headerSize+len(e.bars)*barRecordSize)
	copy(buf[0:4], fileMagic)
	buf[4] = fileVersion
	if e.atStart {
		buf[5] = 1 | startSeen
	}
	if e.inShares {
		buf[5] |= 2
	}
	binary.LittleEndian.PutUint16(buf[6:8], uint16(min(e.count(e.solidFrom-1), math.MaxUint16)))
	binary.LittleEndian.PutUint64(buf[8:16], uint64(e.updatedAt.UnixMilli()))
	binary.LittleEndian.PutUint32(buf[16:20], uint32(len(e.bars)))
	off := headerSize
	for _, b := range e.bars {
		binary.LittleEndian.PutUint64(buf[off:off+8], uint64(b.T))
		binary.LittleEndian.PutUint64(buf[off+8:off+16], math.Float64bits(b.O))
		binary.LittleEndian.PutUint64(buf[off+16:off+24], math.Float64bits(b.H))
		binary.LittleEndian.PutUint64(buf[off+24:off+32], math.Float64bits(b.L))
		binary.LittleEndian.PutUint64(buf[off+32:off+40], math.Float64bits(b.C))
		binary.LittleEndian.PutUint64(buf[off+40:off+48], math.Float64bits(b.V))
		off += barRecordSize
	}
	return fsutil.WriteFileAtomic(path, buf)
}

// spaced is false for weeks and months that stand closer than such bars can:
// until 22 December 2026 the backup sources gave days in their place.
func spaced(bars []provider.Bar, interval string) bool {
	size := provider.IntervalMs(interval)
	if size < 7*86_400_000 {
		return true
	}
	for i := 1; i < len(bars); i++ {
		if bars[i].T-bars[i-1].T < size/2 {
			return false
		}
	}
	return true
}

// stillGood is whether a file of an earlier version can be read. Those of
// version 1 have the minutes of stocks with and without the dividends, and some
// dividends taken out twice. Up to version 2 a day that Yahoo listed without
// its prices could keep those of a moment before its close, or be missing.
func stillGood(version byte, key cacheKey) bool {
	if provider.IntervalMs(key.interval) >= 86_400_000 && provider.FromYahoo(key.symbol) {
		return false
	}
	return version == 2 || version == 1 && !provider.PaysDividends(key.symbol)
}

func readDiskFile(path string, key cacheKey) (*cacheEntry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(data) < headerSize || string(data[0:4]) != fileMagic || data[4] != fileVersion && !stillGood(data[4], key) {
		return nil, errors.New("invalid bar cache file")
	}
	atStart, inShares := data[5]&1 != 0, data[5]&2 != 0
	if !inShares && venues.IsUSStock(key.symbol) && provider.IntervalMs(key.interval) >= 86_400_000 {
		return nil, errors.New("volumes before a split as they were traded")
	}
	updatedMs := int64(binary.LittleEndian.Uint64(data[8:16]))
	count := int(binary.LittleEndian.Uint32(data[16:20]))
	if len(data) != headerSize+count*barRecordSize {
		return nil, errors.New("truncated bar cache file")
	}
	bars := make([]provider.Bar, count)
	off := headerSize
	for i := range count {
		bars[i] = provider.Bar{
			T: int64(binary.LittleEndian.Uint64(data[off : off+8])),
			O: math.Float64frombits(binary.LittleEndian.Uint64(data[off+8 : off+16])),
			H: math.Float64frombits(binary.LittleEndian.Uint64(data[off+16 : off+24])),
			L: math.Float64frombits(binary.LittleEndian.Uint64(data[off+24 : off+32])),
			C: math.Float64frombits(binary.LittleEndian.Uint64(data[off+32 : off+40])),
			V: math.Float64frombits(binary.LittleEndian.Uint64(data[off+40 : off+48])),
		}
		off += barRecordSize
	}
	if _, crypto := venues.ExchangeOf(key.symbol); crypto && data[5]&startSeen == 0 {
		atStart = false
	}
	if !spaced(bars, key.interval) {
		return nil, errors.New("bars of another size in the bar cache file")
	}
	if provider.TellsBought(key.symbol) {
		readBought(path+boughtExt, bars)
	}
	t := time.UnixMilli(updatedMs)
	var solid int64
	if n := int(binary.LittleEndian.Uint16(data[6:8])); n > 0 && n < count {
		solid = bars[n].T
	} else if n > 0 && count > 0 {
		solid = bars[count-1].T + 1
	}
	return &cacheEntry{
		solidFrom: solid,
		key:       key,
		bars:      bars,
		atStart:   atStart,
		inShares:  inShares,
		updatedAt: t,
		fetchedAt: t,
		gotAt:     t,
		diskAt:    t,
	}, nil
}
