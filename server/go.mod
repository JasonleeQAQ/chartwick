module chartwick

go 1.27.3

require (
	candle v0.0.0
	github.com/andybalholm/brotli v1.3.0
	github.com/coder/websocket v1.8.15
	golang.org/x/crypto v0.57.0
	golang.org/x/image v0.46.0
)

require (
	golang.org/x/sys v0.49.0 // indirect
	golang.org/x/text v0.43.0 // indirect
)

replace candle => ../upstream/work
