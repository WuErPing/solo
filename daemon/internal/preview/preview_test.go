package preview

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestPreview(t *testing.T) {
	root := t.TempDir()
	put := func(name, content string) {
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put("docs/site.html", `<!doctype html><meta http-equiv="refresh" content="0;url=https://bad.example/"><link rel="stylesheet" href="../theme/main.css"><script src="a.js"></script><h1 onclick="alert(1)">Hi</h1><img src="./a.png"><iframe src="http://bad.example"></iframe><a href="next.html">Next</a>`)
	put("docs/a.js", "console.log('loaded')")
	put("docs/a.png", "PNG")
	put("theme/main.css", `body{background:url(../docs/a.png)}`)
	req := Request{Root: root, Path: "docs/site.html"}
	run := func() Result {
		t.Helper()
		got, err := Render(t.Context(), req)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	a := run()
	if a.Revision == "" || !strings.Contains(a.HTML, "<h1>Hi") || strings.Count(a.HTML, "data:image/png;base64,UE5H") != 2 || !strings.Contains(a.HTML, "docs/next.html") {
		t.Fatal(a)
	}
	for _, unsafe := range []string{"script", "onclick", "iframe", "bad.example"} {
		if strings.Contains(a.HTML, unsafe) {
			t.Fatal("unsafe", a.HTML)
		}
	}
	req.Revision = a.Revision
	if same := run(); same.HTML != "" || same.Revision != a.Revision {
		t.Fatal("unchanged snapshot was resent")
	}
	put("docs/a.png", "new")
	if b := run(); b.HTML == "" || b.Revision == a.Revision {
		t.Fatal("missed asset change")
	}
	req.Scripts = true
	if b := run(); !strings.Contains(b.HTML, base64.StdEncoding.EncodeToString([]byte("console.log('loaded')"))) {
		t.Fatal(b)
	}
}

func TestWorkspaceBoundary(t *testing.T) {
	root := t.TempDir()
	outside := filepath.Join(t.TempDir(), "private.png")
	if err := os.WriteFile(outside, []byte("private"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "link.png")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "page.html"), []byte(`<img src="link.png"><img src="/.env"><img src="file:///etc/passwd"><img src="//outside/a.png"><img src="http://localhost:3000/x">`), 0600); err != nil {
		t.Fatal(err)
	}
	res, err := Render(t.Context(), Request{Root: root, Path: "page.html"})
	if err != nil || strings.Contains(res.HTML, "cHJpdmF0ZQ==") || strings.Contains(res.HTML, "localhost") || len(res.Warnings) == 0 {
		t.Fatal(res, err)
	}
	for _, source := range []string{"../outside.html", outside, ".env", "file:///tmp/index.html", "page.html/../.secrets"} {
		if _, err := Render(t.Context(), Request{Root: root, Path: source}); err == nil {
			t.Error(source)
		}
	}
}

func TestDevPreview(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected request")
		}
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html")
			fmt.Fprint(w, `<h1>Dev</h1><script type="module" src="/main.js"></script><img src="/a.png">`)
		case "/main.js":
			fmt.Fprint(w, "import {value} from './value.js';console.log(value)")
		case "/value.js":
			fmt.Fprint(w, "export const value = 42")
		case "/a.png":
			w.Header().Set("Content-Type", "image/png")
			fmt.Fprint(w, "a")
		default:
			http.Redirect(w, r, "https://example.org", 302)
		}
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	res, err := Render(t.Context(), Request{Port: port, Path: "/", Scripts: true})
	if err != nil || !strings.Contains(res.HTML, "Dev") || !strings.Contains(res.HTML, "data:image/png;base64,YQ==") || !strings.Contains(res.HTML, "<script") || len(res.Warnings) > 0 {
		t.Fatal(res, err)
	}
	for _, req := range []Request{{Port: port, Path: "/redirect"}, {Port: port, Path: "http://elsewhere/"}, {Port: port, Path: "//example.org/"}, {Port: 22, Path: "/"}, {Port: 99999, Path: "/"}} {
		if _, err := Render(context.Background(), req); err == nil {
			t.Error(req)
		}
	}
}

func TestRestrictedSource(t *testing.T) {
	root := t.TempDir()
	for _, name := range []string{"page.html", ".secret.html"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte("<script>Hello</script>"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(".secret.html", filepath.Join(root, "linked.html")); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"page.html", "linked.html", "../x.html", ".secret.html"} {
		res, err := Render(t.Context(), Request{Root: root, Path: name, SourceOnly: true})
		if name == "page.html" {
			if err != nil || res.HTML != "<script>Hello</script>" {
				t.Fatal(res, err)
			}
		} else if err == nil {
			t.Fatal("unexpected access", name)
		}
	}
}

func TestLiveWorkspaceUpdates(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"index.html", "theme.css"} {
		contents := "body{color:blue}"
		if name == "index.html" {
			contents = `<link rel="stylesheet" href="theme.css"><h1>Hello</h1>`
		}
		if err := os.WriteFile(filepath.Join(dir, name), []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	var live Monitor
	req := Request{Root: dir, Path: "index.html"}
	initial, err := live.Render(t.Context(), req)
	if err != nil {
		t.Fatal(err)
	}
	req.Revision = initial.Revision
	if same, err := live.Render(t.Context(), req); err != nil || same.Revision != req.Revision || same.HTML != "" {
		t.Fatal(same, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "theme.css"), []byte("body{color:green}"), 0600); err != nil {
		t.Fatal(err)
	}
	if updated, err := live.Render(t.Context(), req); err != nil || !strings.Contains(updated.HTML, "green") {
		t.Fatal(updated, err)
	}
	req.SourceOnly = true
	if raw, err := live.Render(t.Context(), req); err != nil || !strings.Contains(raw.HTML, "theme.css") {
		t.Fatal(raw, err)
	}
}

func TestOverlyComplexDocumentFallback(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(strings.Repeat("<br>", 110000)), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Render(t.Context(), Request{Root: dir, Path: "index.html"}); err == nil {
		t.Fatal("unbounded node count")
	}
}

func TestImportedStyleCannotEscapeDocument(t *testing.T) {
	dir := t.TempDir()
	for name, data := range map[string]string{
		"index.html": `<style>@import "theme.css";</style><p>ok</p>`,
		"theme.css":  `</StYle><meta http-equiv="refresh" content="0;url=https://outside.invalid">`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	result, err := Render(t.Context(), Request{Root: dir, Path: "index.html"})
	if err != nil || strings.Contains(result.HTML, "outside.invalid") || len(result.Warnings) == 0 {
		t.Fatal(result, err)
	}
}
