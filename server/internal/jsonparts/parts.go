// Package jsonparts counts what a JSON text is made of before it is decoded:
// three bytes of it can be a structure of hundreds in memory.
package jsonparts

import "candle/market"

// Within is whether raw has at most so many objects, lists and commas. It need
// not be good JSON.
func Within(raw []byte, most int) bool { return market.WithinParts(raw, most) }

// Count is how many there are; it stops above most.
func Count(raw []byte, most int) int { return market.CountParts(raw, most) }
