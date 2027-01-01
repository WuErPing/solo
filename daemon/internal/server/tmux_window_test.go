package server

import (
	"fmt"
	"strings"
	"testing"

	"github.com/WuErPing/solo/protocol"
)

func TestStitchHistory(t *testing.T) {
	rows := func(begin, end int) string {
		var b strings.Builder
		for i := begin; i < end; i++ {
			fmt.Fprintf(&b, "line%d\n", i)
		}
		return b.String()
	}
	meta := func(n int) tmuxPaneMetadata {
		return tmuxPaneMetadata{cols: 80, cursor: &protocol.TmuxCursor{Rows: 10, HistoryLines: &n}, pane: &protocol.TmuxPaneInfo{PaneID: "%1", PanePID: 3, SessionName: "demo"}}
	}
	repeated := windowBase{body: rows(0, 200) + strings.Repeat("x\n", 210), height: 10, cols: 80, history: 400}
	if _, ok := repeated.stitch(strings.Repeat("x\n", 210), meta(400), 400); ok {
		t.Fatal("ambiguous repeated history must rebase")
	}
	base := windowBase{body: rows(100, 510), height: 10, cols: 80, history: 500}
	for _, n := range []int{500, 501, 530} {
		result, ok := base.stitch(rows(n-200, n+10), meta(n), 400)
		if !ok || result != rows(n-400, n+10) {
			t.Fatalf("history mismatch for %d", n)
		}
	}
	if _, ok := base.stitch(rows(320, 530), meta(500), 400); ok {
		t.Fatal("must rebase after lost history")
	}
	if _, ok := base.stitch(rows(300, 510), meta(501), 400); ok {
		t.Fatal("must validate overlap")
	}
	if got, ok := base.prepend(rows(0, 103), meta(500), 600); !ok || got != rows(0, 510) {
		t.Fatal("invalid page")
	}
	if _, ok := base.prepend(rows(1, 104), meta(500), 600); ok {
		t.Fatal("shifted page accepted")
	}
}

func TestControlNotificationParser(t *testing.T) {
	for line, want := range map[string]string{"%output %23 abc": "%23", "%extended-output %3 0 : abc": "%3", "%output bad abc": "", "%window-add @1": "", "%output %3": ""} {
		if got := controlOutput(line); got != want {
			t.Fatalf("%q -> %q", line, got)
		}
	}
}
