package bars

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"chartwick/internal/fsutil"
	"chartwick/internal/provider"
)

func (s *Store) diskPath(k cacheKey) string {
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
	return filepath.Join(s.dir, safe+"_"+hex.EncodeToString(sum[:6])+".bin")
}

func (s *Store) writeDisk(k cacheKey, e *cacheEntry) error {
	p := s.diskPath(k)
	if err := writeDiskFile(p, e); err != nil {
		return err
	}
	base := filepath.Base(p)
	s.mu.Lock()
	_, existed := s.diskFiles[base]
	s.diskFiles[base] = struct{}{}
	needEvict := !existed && s.maxDiskFiles > 0 && len(s.diskFiles) > s.maxDiskFiles
	s.mu.Unlock()
	if needEvict {
		s.evictDiskFiles(base)
	}
	return nil
}

func (s *Store) evictDiskFiles(keep string) {
	ents, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	type diskItem struct {
		name    string
		modTime time.Time
	}
	var items []diskItem
	for _, ent := range ents {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".bin") {
			continue
		}
		fi, err := ent.Info()
		if err != nil {
			continue
		}
		items = append(items, diskItem{name: ent.Name(), modTime: fi.ModTime()})
	}
	if len(items) <= s.maxDiskFiles {
		s.mu.Lock()
		clear(s.diskFiles)
		for _, it := range items {
			s.diskFiles[it.name] = struct{}{}
		}
		s.mu.Unlock()
		return
	}
	slices.SortFunc(items, func(a, b diskItem) int {
		if a.modTime.Before(b.modTime) {
			return -1
		}
		if a.modTime.After(b.modTime) {
			return 1
		}
		return strings.Compare(a.name, b.name)
	})
	excess := len(items) - s.maxDiskFiles
	removed := map[string]struct{}{}
	for _, it := range items {
		if len(removed) >= excess {
			break
		}
		if it.name == keep {
			continue
		}
		if os.Remove(filepath.Join(s.dir, it.name)) == nil {
			removed[it.name] = struct{}{}
		}
	}
	s.mu.Lock()
	clear(s.diskFiles)
	for _, it := range items {
		if _, gone := removed[it.name]; !gone {
			s.diskFiles[it.name] = struct{}{}
		}
	}
	s.mu.Unlock()
}

func writeDiskFile(path string, e *cacheEntry) error {
	buf := make([]byte, headerSize+len(e.bars)*barRecordSize)
	copy(buf[0:4], fileMagic)
	buf[4] = fileVersion
	if e.atStart {
		buf[5] = 1
	}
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
// dividends taken out twice.
func stillGood(version byte, symbol string) bool {
	return version == 1 && !provider.PaysDividends(symbol)
}

func readDiskFile(path string, key cacheKey) (*cacheEntry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(data) < headerSize || string(data[0:4]) != fileMagic || data[4] != fileVersion && !stillGood(data[4], key.symbol) {
		return nil, errors.New("invalid bar cache file")
	}
	atStart := (data[5] & 1) != 0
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
	if !spaced(bars, key.interval) {
		return nil, errors.New("bars of another size in the bar cache file")
	}
	t := time.UnixMilli(updatedMs)
	return &cacheEntry{
		key:       key,
		bars:      bars,
		atStart:   atStart,
		updatedAt: t,
		fetchedAt: t,
		diskAt:    t,
	}, nil
}
