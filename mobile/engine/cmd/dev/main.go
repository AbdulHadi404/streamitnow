// Runs the phone engine on this computer, for trying the phone UI in a browser:
// go run -tags nowebtorrent,disable_libutp,nosqlite ./cmd/dev  then open http://127.0.0.1:<port>/mobile.html
package main

import (
	"fmt"
	"os"
	"os/signal"

	"streamitnow/engine"
)

func main() {
	dir := "/tmp/streamitnow-engine-dev"
	if len(os.Args) > 1 {
		dir = os.Args[1]
	}
	engine.SetTest(true)
	port, err := engine.Start(dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Printf("http://127.0.0.1:%d/mobile.html\n", port)
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt)
	<-sig
	engine.Stop()
}
