package large

import (
	"context"
	"testing"
	"time"
)

func TestOneAtATime(t *testing.T) {
	done, err := Turn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := Turn(ctx); err == nil {
		t.Fatal("two at a time")
	}
	done()
	done, err = Turn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	done()
}
