package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"

	"github.com/CorvusSoftware/cDefensor/tools/recovery/internal/snapshot"
)

func main() {
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, snapshot.MaxBytes+1))
	if err != nil {
		fail("INPUT_UNAVAILABLE")
	}
	receipt, err := snapshot.Validate(raw)
	if err != nil {
		fail(err.Error())
	}
	if err := json.NewEncoder(os.Stdout).Encode(receipt); err != nil {
		fail("OUTPUT_UNAVAILABLE")
	}
}

func fail(code string) {
	fmt.Fprintln(os.Stderr, code)
	os.Exit(1)
}
