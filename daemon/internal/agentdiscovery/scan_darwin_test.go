package agentdiscovery

import (
	"context"
	"encoding/binary"
	"testing"
	"time"
)

func TestDarwinArgumentBoundaries(t *testing.T) {
	body := append(binary.NativeEndian.AppendUint32(nil, 2), []byte("/a b/bin/codex\x00\x00codex\x00exec\x00--model\x00hidden\x00")...)
	exe, args := darwinArgs(body)
	if exe != "/a b/bin/codex" || len(args) != 2 || args[1] != "exec" {
		t.Fatal("argument boundaries")
	}
	if _, args := darwinArgs(body[:7]); len(args) != 0 {
		t.Fatal("accepted truncated argv")
	}
}

func TestMetadataBoundedAndIsolated(t *testing.T) {
	t.Setenv("HOST_PRIVATE", "must-not-inherit")
	b := metadata(t.Context(), 128, "/bin/sh", "-c", `printf '%s' "${HOST_PRIVATE:-clean}"`)
	if string(b) != "clean" {
		t.Fatal("unsafe command environment")
	}
	if len(metadata(t.Context(), 5, "/usr/bin/printf", "too much")) != 0 {
		t.Fatal("accepted truncated output")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Millisecond)
	defer cancel()
	start := time.Now()
	if len(metadata(ctx, 512, "/bin/sh", "-c", "sleep 20 & wait")) != 0 || time.Since(start) > time.Second {
		t.Fatal("metadata command outlived deadline")
	}
}

func TestDarwinFiltersMetadataUID(t *testing.T) {
	s := newSnapshot()
	s.items[25] = &candidate{Process: Process{Provider: "codex"}}
	s.files(501, []byte("p25\x00u1001\x00\nfcwd\x00n/not-mine\x00\n"))
	if s.items[25].Cwd != "" {
		t.Fatal("wrong uid accepted")
	}
	s.files(501, []byte("p25\x00u501\x00\nfcwd\x00n/my path\x00\n"))
	if s.items[25].Cwd != "/my path" {
		t.Fatal("missing directory")
	}
	if cpuTime("1-01:02:03.45") != 25*time.Hour+2*time.Minute+3450*time.Millisecond {
		t.Fatal("invalid cpu time")
	}
}

func TestDarwinUsesWritableHandlesOnly(t *testing.T) {
	s := newSnapshot()
	item := &candidate{Process: Process{Provider: "claude"}}
	s.items[25] = item
	for _, mode := range []string{"r", "w"} {
		s.files(501, []byte("p25\x00u501\x00\nf19\x00a"+mode+"\x00n/home/me/.claude/projects/project/"+session+".jsonl\x00\n"))
		if (item.NativeID == session) != (mode == "w") {
			t.Fatal(mode)
		}
	}
}
