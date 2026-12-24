// Command pinesame tells whether two versions of the engine give the same
// results. It runs scripts on bars made up the same way every time, takes
// down a hash of everything each run gives, and compares with what another
// version gave:
//
//	pinesame -made 500 -o old.txt PATH…    # built with the engine as it was
//	pinesame -made 500 -with old.txt PATH… # with the engine changed
//
// A PATH is a .pine file, a Go test file, whose string literals are taken
// for scripts, or a directory of such; both must be given the same ones.
// -made adds scripts written at random, the same for the same number. To
// have the old engine, build the command in a copy of the tree as it was
// (git archive); ../../README.md has the commands. All of it takes long: -part
// 1/8 runs one script in eight, -part 2/8 the next ones, and so on. To see what
// differs, have both print a run in full, and use diff:
//
//	pinesame -dump 'rci.pine daily tick1' PATH…
package main

import (
	"bufio"
	"flag"
	"fmt"
	"maps"
	"os"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"

	"candle/lang"
	"candle/pine"
)

func main() {
	out := flag.String("o", "", "write the hashes to this file")
	with := flag.String("with", "", "compare with the hashes in this file")
	only := flag.String("run", "", "only the scripts whose name matches this expression")
	part := flag.String("part", "", "only one part of the scripts: 3/8 is the third of eight")
	dump := flag.String("dump", "", "print one run in full: 'script series step'")
	random := flag.Int("made", 0, "also run this many scripts made up at random")
	show := flag.Bool("list", false, "print the scripts and whether they compile, and run nothing")
	workers := flag.Int("p", min(4, runtime.GOMAXPROCS(0)), "scripts run at a time")
	skip := flag.String("skip", "", "fields to leave out, as those only the newer version has: Chosen,CalcBars")
	flag.Parse()
	lang.Set("en")
	for _, name := range strings.Split(*skip, ",") {
		skipped[name] = true
	}

	scripts, err := corpus(flag.Args())
	if err != nil {
		fail(err)
	}
	scripts = append(scripts, made(*random)...)
	if *only != "" {
		re, err := regexp.Compile(*only)
		if err != nil {
			fail(err)
		}
		scripts = slices.DeleteFunc(scripts, func(s script) bool { return !re.MatchString(s.name) })
	}
	if *part != "" {
		var k, of int
		if _, err := fmt.Sscanf(*part, "%d/%d", &k, &of); err != nil || k < 1 || k > of {
			fail(fmt.Errorf("-part %s: want 3/8", *part))
		}
		at := 0
		scripts = slices.DeleteFunc(scripts, func(script) bool { at++; return (at-k)%of != 0 })
	}
	if len(scripts) == 0 {
		fail(fmt.Errorf("no scripts: give .pine files, Go test files or directories of them"))
	}
	if *show {
		list(scripts)
		return
	}
	if *dump != "" {
		if !dumpRun(scripts, *dump) {
			fail(fmt.Errorf("no such run: %s", *dump))
		}
		return
	}

	got := runAll(scripts, *workers)
	fmt.Printf("%d scripts, %d runs\n", len(scripts), len(got))
	if *out != "" {
		if err := write(*out, got); err != nil {
			fail(err)
		}
	}
	if *with != "" {
		want, err := read(*with)
		if err != nil {
			fail(err)
		}
		if !compare(got, want, *only+*part != "") {
			os.Exit(1)
		}
		fmt.Println("all the same")
	}
}

func list(scripts []script) {
	bad := 0
	for _, s := range scripts {
		if _, err := pine.Compile(s.src); err != nil {
			bad++
			fmt.Printf("%s: %v\n", s.name, err)
			continue
		}
		fmt.Println(s.name)
	}
	fmt.Printf("%d scripts, %d do not compile\n", len(scripts), bad)
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "pinesame:", err)
	os.Exit(2)
}

// runAll is the hash of every run, by "script series step".
func runAll(scripts []script, workers int) map[string]string {
	got := map[string]string{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	next := make(chan script)
	ran := 0
	for range workers {
		wg.Go(func() {
			for s := range next {
				hashes := map[string]string{}
				runScript(s, func(run string) sink { return &hash{} }, func(run string, to sink) {
					hashes[run] = to.(*hash).String()
				})
				mu.Lock()
				maps.Copy(got, hashes)
				if ran++; ran%50 == 0 {
					fmt.Fprintf(os.Stderr, "%d of %d scripts\n", ran, len(scripts))
				}
				mu.Unlock()
			}
		})
	}
	for _, s := range scripts {
		next <- s
	}
	close(next)
	wg.Wait()
	return got
}

func dumpRun(scripts []script, want string) bool {
	name, _, _ := strings.Cut(want, " ")
	found := false
	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()
	for _, s := range scripts {
		if s.name != name {
			continue
		}
		runScript(s, func(run string) sink {
			if run == want {
				found = true
				return &text{w: w}
			}
			return &hash{}
		}, func(string, sink) {})
	}
	return found
}

func write(name string, got map[string]string) error {
	f, err := os.Create(name)
	if err != nil {
		return err
	}
	w := bufio.NewWriter(f)
	for _, run := range slices.Sorted(maps.Keys(got)) {
		fmt.Fprintf(w, "%s %s\n", run, got[run])
	}
	if err := w.Flush(); err != nil {
		return err
	}
	return f.Close()
}

func read(name string) (map[string]string, error) {
	f, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	out := map[string]string{}
	in := bufio.NewScanner(f)
	for in.Scan() {
		line := in.Text()
		at := strings.LastIndexByte(line, ' ')
		if at < 0 {
			return nil, fmt.Errorf("%s: not a list of hashes", name)
		}
		out[line[:at]] = line[at+1:]
	}
	return out, in.Err()
}

// compare prints what differs. With some of the scripts left out, that runs
// are missing is not a difference.
func compare(got, want map[string]string, some bool) bool {
	const most = 40
	differ, missing, added := 0, 0, 0
	for _, run := range slices.Sorted(maps.Keys(want)) {
		h, ok := got[run]
		switch {
		case !ok && some:
		case !ok:
			if missing++; missing <= most {
				fmt.Println("missing:", run)
			}
		case h != want[run]:
			if differ++; differ <= most {
				fmt.Println("differs:", run)
			}
		}
	}
	for run := range got {
		if _, ok := want[run]; !ok {
			added++
		}
	}
	if differ+missing+added > 0 {
		fmt.Printf("%d differ, %d are missing, %d are new\n", differ, missing, added)
		return false
	}
	return true
}
