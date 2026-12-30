package preview

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOversizedGraphics(t *testing.T) {
	dir := t.TempDir()
	for _, data := range []string{"<svg>" + strings.Repeat("<path/>", 10001) + "</svg>", "<svg><path d=\"" + strings.Repeat("L1,2", 150000) + "\"/></svg>"} {
		if err := os.WriteFile(filepath.Join(dir, "big.html"), []byte("<h1>safe</h1>"+data), 0600); err != nil {
			t.Fatal(err)
		}
		result, err := Render(context.Background(), Request{Root: dir, Path: "big.html"})
		if err != nil || len(result.Warnings) == 0 || strings.Contains(result.HTML, "<svg") || !strings.Contains(result.HTML, "safe") {
			t.Fatalf("graphic was not isolated: %v, warnings %v", err, result.Warnings)
		}
	}
}

func TestLargeRasterHeader(t *testing.T) {
	// A GIF header declaring a 16000 x 16000 image must not allocate pixels.
	var b builder
	if b.allowImage("image/gif", []byte("GIF89a\x80\x3e\x80\x3e\x00\x00\x00")) || len(b.warnings) == 0 {
		t.Fatal("decoded pixel budget missing")
	}
}
