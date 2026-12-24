package server

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"

	"github.com/andybalholm/brotli"

	"chartwick/internal/fsutil"
	"chartwick/internal/jsonparts"
)

func acceptsEncoding(header, enc string) bool {
	for part := range strings.SplitSeq(header, ",") {
		name, _, _ := strings.Cut(strings.TrimSpace(part), ";")
		if strings.EqualFold(strings.TrimSpace(name), enc) {
			return true
		}
	}
	return false
}

var gzipPool = sync.Pool{
	New: func() any {
		gz, _ := gzip.NewWriterLevel(io.Discard, gzip.DefaultCompression)
		return gz
	},
}

var brotliPool = sync.Pool{
	New: func() any {
		return brotli.NewWriterLevel(io.Discard, 2)
	},
}

func preferredEncoding(acceptEncoding string) string {
	if acceptsEncoding(acceptEncoding, "br") {
		return "br"
	}
	if acceptsEncoding(acceptEncoding, "gzip") {
		return "gzip"
	}
	return ""
}

func compressPayload(data []byte, enc string) ([]byte, string) {
	if len(data) < 512 || enc == "" {
		return data, ""
	}
	var buf bytes.Buffer
	buf.Grow(len(data) / 3)
	switch enc {
	case "br":
		bw := brotliPool.Get().(*brotli.Writer)
		bw.Reset(&buf)
		_, _ = bw.Write(data)
		_ = bw.Close()
		brotliPool.Put(bw)
		return buf.Bytes(), "br"
	case "gzip":
		gz := gzipPool.Get().(*gzip.Writer)
		gz.Reset(&buf)
		_, _ = gz.Write(data)
		_ = gz.Close()
		gzipPool.Put(gz)
		return buf.Bytes(), "gzip"
	default:
		return data, ""
	}
}

func writeJSON(w http.ResponseWriter, r *http.Request, status int, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		http.Error(w, `{"error":"encode error"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	enc := preferredEncoding(r.Header.Get("Accept-Encoding"))
	if len(data) >= 512 && enc != "" {
		w.Header().Set("Content-Encoding", enc)
		w.Header().Add("Vary", "Accept-Encoding")
		w.WriteHeader(status)
		switch enc {
		case "br":
			bw := brotliPool.Get().(*brotli.Writer)
			bw.Reset(w)
			_, _ = bw.Write(data)
			_ = bw.Close()
			brotliPool.Put(bw)
		case "gzip":
			gz := gzipPool.Get().(*gzip.Writer)
			gz.Reset(w)
			_, _ = gz.Write(data)
			_ = gz.Close()
			gzipPool.Put(gz)
		}
		return
	}
	w.WriteHeader(status)
	_, _ = w.Write(data)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// writeNotStored answers that something of the user's did not get to the disk:
// a 5xx, after which a page keeps it and sends it again. When it is the disk's
// fault, "disk" says how, for the page to say it in the user's language.
func writeNotStored(w http.ResponseWriter, err error, msg string) {
	out := map[string]string{"error": msg}
	switch disk := fsutil.Trouble(err); disk {
	case fsutil.Full:
		out["error"], out["disk"] = msg+": the server's disk is full", disk
	case fsutil.ReadOnly:
		out["error"], out["disk"] = msg+": the server may not write to its disk", disk
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusInternalServerError)
	_ = json.NewEncoder(w).Encode(out)
}

const (
	// maxParts is how many objects, lists and commas a body may have: a state
	// with all the symbols it may have is about 60,000.
	maxParts = 200_000
	// anyParts is for a body whose bulk is kept as text.
	anyParts = maxAnyBody
	// manyParts are those of a body that needs one of the few places: what is
	// decoded of it takes many times its size. One that is only long does not.
	manyParts = 10_000
)

// readJSON decodes a request body of at most limit bytes into v. It answers
// 413 or 400 itself and reports whether the handler may go on.
func readJSON(w http.ResponseWriter, r *http.Request, limit int64, v any, badMsg string) bool {
	return readParts(w, r, limit, maxParts, v, badMsg)
}

// readParts is readJSON with another limit for the parts, which are counted
// before anything is decoded.
func readParts(w http.ResponseWriter, r *http.Request, limit int64, parts int, v any, badMsg string) bool {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	var tooBig *http.MaxBytesError
	switch {
	case errors.As(err, &tooBig):
		writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
	case err == nil && !jsonparts.Within(raw, parts):
		writeError(w, http.StatusRequestEntityTooLarge, "too many entries in the request")
	case err == nil && len(raw) > manyParts && !jsonparts.Within(raw, manyParts) && !takeBody(r):
		writeError(w, http.StatusTooManyRequests, busyMsg)
	case err != nil || json.Unmarshal(raw, v) != nil:
		writeError(w, http.StatusBadRequest, badMsg)
	default:
		return true
	}
	return false
}

// compressedWriter sets w's encoding by what r accepts and returns the writer
// to stream the body to, and what ends it.
func compressedWriter(w http.ResponseWriter, r *http.Request) (io.Writer, func()) {
	switch enc := preferredEncoding(r.Header.Get("Accept-Encoding")); enc {
	case "br":
		w.Header().Set("Content-Encoding", enc)
		w.Header().Add("Vary", "Accept-Encoding")
		bw := brotliPool.Get().(*brotli.Writer)
		bw.Reset(w)
		return bw, func() { _ = bw.Close(); brotliPool.Put(bw) }
	case "gzip":
		w.Header().Set("Content-Encoding", enc)
		w.Header().Add("Vary", "Accept-Encoding")
		gz := gzipPool.Get().(*gzip.Writer)
		gz.Reset(w)
		return gz, func() { _ = gz.Close(); gzipPool.Put(gz) }
	}
	return w, func() {}
}
