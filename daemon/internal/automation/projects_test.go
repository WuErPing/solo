package automation

import (
	"context"
	"os"
	"testing"
)

func TestOneWriterPerCanonicalDirectory(t *testing.T) {
	var p Projects
	dir := t.TempDir()
	alias := t.TempDir() + "/alias"
	if err := os.Symlink(dir, alias); err != nil {
		t.Fatal(err)
	}
	release, ok := p.Try(dir)
	if !ok {
		t.Fatal("cannot acquire")
	}
	if _, ok := p.Try(alias); ok {
		t.Fatal("double admission")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := p.Wait(ctx, dir); err == nil {
		t.Fatal("wait did not cancel")
	}
	release()
	release, ok = p.Try(alias)
	if !ok {
		t.Fatal("lock leaked")
	}
	release()
}

func TestImplicitAndRelativeProjectShareWriter(t *testing.T) {
	var p Projects
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	release, ok := p.Try(dir)
	if !ok {
		t.Fatal("could not reserve current directory")
	}
	defer release()
	for _, alias := range []string{"", "."} {
		if unlock, ok := p.Try(alias); ok {
			unlock()
			t.Errorf("duplicate writer via %q", alias)
		}
	}
}
