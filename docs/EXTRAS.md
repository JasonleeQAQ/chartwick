# Things of your own: the folder of extras

A server can be given a folder with pictures, scripts, lists of shares and a first watchlist of your own. They are then part of your installation without a change to
the program, and stay when it is updated. Nothing is there at first, and nothing of it is needed.

```
extras/
  logos/        US_AAPL.svg  HKEX_00700.png  BTC.svg
  indicators/   my-trend.pine  names.txt
  lists/        hk.txt  cn.txt  jp.txt
  names.txt
  seed/         watchlist.txt  alerts.json
```

Each part may be missing. What else lies in the folder is not looked at.

## Turning it on

| | |
|---|---|
| Docker | put the folder `extras` beside the compose file, take the `#` away from the two lines about it in that file (`CHARTWICK_EXTRAS` and `./extras:/extras:ro`), then `docker compose up -d` |
| Without Docker | `CHARTWICK_EXTRAS=<folder>` in the environment, or `-extras <folder>` |

The folder is only read, once, at the start: after a change start the server again (`docker compose restart`). The program has to be able to read it; in
Docker it runs as user 10001, so the files need the right to be read by all (`chmod -R a+rX extras`).

**What cannot be used is left out, and the server starts all the same.** The log has a line for each such file, and one at the end:

```
extras: logos/US_AAPL.svg: an SVG with <script>, which is not taken
extras: indicators/my-trend.pine: does not compile, line 3: Unknown lenght
extras: files read: 14, problems: 2
```

Scripts are compiled right after the start, so their lines may come after the last one. A folder that is not there is one line, too.

Files whose name begins with a dot are passed over. A link is followed as long as it stays in the folder.

## logos/

Pictures beside symbols: in the watchlist, the legend, the details, the search and the screener. They go before the pictures that the server
fetches and those that the page draws, and are also shown with `CHARTWICK_LOGOS=false` and without a connection to the internet.

| Name of the file | For |
|---|---|
| `BTC.svg` | a coin, by its short name: on every exchange and against every currency, perpetuals too |
| `US_AAPL.png` | a symbol: its exchange, `_`, and its code. Every name that is understood elsewhere will do (`NASDAQ_AAPL.png`) |
| `CME_NQ.svg` | a future, for all its months |

- **PNG, JPEG, WebP or ICO**, 32 to 1,024 pixels wide and high and up to 512 kB. The server makes a picture of 96 × 96 of it that fits into a circle. One that is
  much wider than high is not taken: its letters could not be read.
- **SVG**, up to 64 kB, for a square (`viewBox="0 0 24 24"`) of which the page shows the circle. It is taken as it is when it is only a drawing: shapes, colours,
  gradients, text. One with a script, a link, a picture inside, an animation or anything that is loaded from elsewhere is left out. Many drawing programs can save a "plain SVG".
- Up to 1,000 pictures, 16 MB together. If two files are for the same symbol, the first counts, SVG before the others.

Logos are often trademarks: whether you may use one is for you to find out.

## indicators/

Pine scripts, each in a file that ends in `.pine`. They are in the list of indicators from the start, in a group of their own, and can be used like the built-in ones: on the
chart, in alerts, in the screener and in the strategy tester. Nobody can change them in the page; a copy can be made there and edited.

```
//@version=6
indicator("Midline", overlay = true)
length = input.int(20, "Length", minval = 1)
plot((ta.highest(high, length) + ta.lowest(low, length)) / 2, "Middle")
```

- The name in the list is the title in the script. **The name of the file is what charts and alerts remember** (`extra:my-trend` for `my-trend.pine`): a file that is
  renamed is another script for them. It may have up to 64 letters from a to z, digits, `.`, `-` and `_`, and begins with a letter or a digit; capitals count.
- Up to 200 scripts of 256 kB each, 4 MB together. The limits of time and memory of a run are those of a script written in the page.
- One that does not compile is in the list with its error, and in the log. A library (`library()`) cannot be used from here.
- `//@unlisted` on a line of its own before the first line of code keeps a script out of the list, for scripts that saved charts still use, but that shall not be offered any more. It still
  runs where a chart, a template or an alert names it. It is compiled when it is first used, so an error in it is in the log only then.

`indicators/names.txt`: other names an indicator may have in saved data, for charts and alerts that ask for an id which is not there. A line is `other name = id`:

```
# a remark
mine:trend = extra:my-trend
```

Saved data is not changed by it: a chart keeps the name it has and draws the indicator of the id. An id that exists goes before the file, and a name cannot stand for another
name of the file. Names have the form of an id, a word in small letters, `:` and a name; `user:` and `native:` have no other names. Up to 500 lines, 64 kB. A line that cannot be used is left
out and named in the log. Without the file such an indicator is shown as missing, and stays in the chart as it is.

[PINE-SUPPORT.md](PINE-SUPPORT.md) says what of the language there is.

## lists/

The page has a screener, a heat map and movers of Hong Kong, China and Japan as soon as it is told which shares there are. The program brings no such list: most of
them may not be passed on. You can make one from any source whose terms allow you to use it. Each file is one market, and only the markets with a file are offered.

A file is plain text in UTF-8, one share a line, the fields apart by **tabs** (the shares here are made up):

```
# source: typed in by hand
# date: 2026-01-31
# covers: the 50 largest
# covers-zh: 最大的 50 只
# index: top = Top 50
HKEX:09001	tech	Semiconductors	top
HKEX:09002	financials	Banks	top
HKEX:09003
```

The head stands before the first share.

| In the head | |
|---|---|
| `# source:` | where the list is from; needed |
| `# date:` | of when it is, as `2026-01-31`; needed |
| `# covers:`, `# covers-zh:` | which shares these are, in a few words, in English and in Chinese; the page shows them where it says how many there are. Without them it says the number |
| `# index:` | `id = Name` of an index whose members are marked; one line each, eight at most. The id has 2 to 20 small letters and digits and begins with a letter; `all`, `screen`, `ndx` and `defi` are taken. The same id in two files has to mean the same index |

Every other line that begins with `#` is a remark.

| Field | |
|---|---|
| 1 | the symbol, as the chart has it: `HKEX:00700` (five digits), `SSE:600519` and `SZSE:300750` in `cn.txt`, `TSE:7203` |
| 2 | the sector, or nothing: `tech`, `financials`, `health`, `discretionary`, `communication`, `industrials`, `staples`, `energy`, `utilities`, `materials`, `realestate` |
| 3 | the industry, or nothing: any name of up to 60 letters, 100 different ones in a file. Those that the page knows, such as `Banks`, are shown in Chinese too |
| 4 | the ids of the indices it is in, with commas between, or nothing |

Without any sector or industry in a file the page leaves out these columns and filters. A file has up to 2,000 shares and 1 MB.

Prices, names, market values and changes are not in the list: the program asks for them, 100 shares at a time and only while somebody looks at the market
([DATA-SOURCES.md](DATA-SOURCES.md)). The hours of the exchange, its currency and how late its prices come are known to the program.

## names.txt

The search knows the names of some thirty large shares outside the US by itself. Your own file stands in for these, all of them:

```
# source: typed in by hand
# date: 2026-01-31
HKEX:09001	MADE UP MACHINES	虚构机器	xu gou ji qi
TSE:9002	Invented Motors	虚构汽车	xu gou qi che
KRX:009003	Imaginary Electronics
```

The fields are the symbol, the name in English, the one in Chinese and that in pinyin (small letters, no tones, a blank between two syllables); one name is enough. The first 40 are
taken for the best known ones and come first among equals, so put the largest at the top. Several Chinese names of one share stand with a blank between them. A file has up to 10,000 names and 2 MB.

In `lists/` and in `names.txt` a line that is no good is left out, and the log names it: a symbol that does not exist or is of another market, one that is there twice, an unknown
sector or index, a field that is too long. The rest of the file is used. A file without `source` or `date`, with an index that is written wrongly, or without a single good line is left out as a whole.

## seed/

The watchlist and the alerts of a server that is started for the very first time, instead of those the program comes with. **Where there is any data yet, a list or
alerts, these files are not even read**: nothing that exists is changed or added to.

`watchlist.txt`: `## name='…'` begins the list, `### …` a section, then one symbol a line, as other charting programs write them. Lines with one `#` are remarks. There is one list;
a second one in the file is not read. Lines that are no symbol are left out, and named in the log.

```
## name='Watchlist'
### FUNDS
AMEX:SPY
### COINS
CRYPTO:BTCUSD
```

`alerts.json`: alerts on a price. `condition` is `crossing`, `crossing_up` or `crossing_down`, `note` may be missing. Up to 400.

```json
[{"symbol": "AMEX:SPY", "condition": "crossing_down", "level": 500, "note": "Look at it again"}]
```

Each file may have 256 kB.

## Is it safe?

The files are treated like something that a stranger has uploaded: with limits for size and number, no way out of the folder, pictures made anew or shown in a way in which nothing in them can run,
and scripts in the same closed room as those written in the page. Still, only put into it what you have looked at.
