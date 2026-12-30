// Package preview builds a bounded, self-contained HTML snapshot. It never
// listens on a network interface or runs code supplied by the workspace.
package preview

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/html"
)

type Request struct {
	SourceOnly           bool
	Root, Path, Revision string
	Port                 int
	Scripts              bool
}
type Result struct {
	files          map[string]os.FileInfo
	root           string
	HTML, Revision string
	Warnings       []string
}

const maxBytes = 8 << 20
const maxFiles = 96

var slots = make(chan struct{}, 3)
var tooLarge = errors.New("page too large to preview (8 MiB limit)")

type builder struct {
	pixels                          int64
	stamps                          map[string]os.FileInfo
	ctx                             context.Context
	root                            *os.Root
	origin                          *url.URL
	scripts                         bool
	mu                              sync.Mutex
	files                           map[string][]byte
	size                            int
	expanded, cssBytes, scriptCount int
	warnings                        []string
}

func Render(parent context.Context, req Request) (Result, error) {
	return (*Monitor)(nil).Render(parent, req)
}

func (m *Monitor) Render(parent context.Context, req Request) (Result, error) {
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		return Result{}, errors.New("preview busy, try again")
	}
	ctx, cancel := context.WithTimeout(parent, 10*time.Second)
	defer cancel()
	b := &builder{ctx: ctx, scripts: req.Scripts, files: make(map[string][]byte), origin: &url.URL{Scheme: "http", Host: "workspace.invalid"}}
	name := req.Path
	if req.Port != 0 {
		if req.Port < 1024 || req.Port > 65535 || req.Port == 17612 || req.Port == 6767 || !strings.HasPrefix(name, "/") || strings.HasPrefix(name, "//") {
			return Result{}, errors.New("select a local development port and path")
		}
		b.origin.Host = "127.0.0.1:" + strconv.Itoa(req.Port)
	} else {
		if !filepath.IsAbs(req.Root) {
			return Result{}, errors.New("missing workspace directory")
		}
		if filepath.IsAbs(name) {
			rel, err := filepath.Rel(req.Root, name)
			if err != nil {
				return Result{}, err
			}
			name = rel
		}
		if !filepath.IsLocal(name) || !isHTML(name) {
			return Result{}, errors.New("expected an HTML file inside the workspace")
		}
		root, err := os.OpenRoot(req.Root)
		if err != nil {
			return Result{}, err
		}
		defer root.Close()
		if m.unchanged(req, root) {
			return Result{Revision: req.Revision}, nil
		}
		b.stamps = make(map[string]os.FileInfo)
		b.root = root
		name = (&url.URL{Path: "/" + filepath.ToSlash(filepath.Clean(name))}).String()
	}
	name, err := b.resolve("/", name)
	if err != nil {
		return Result{}, err
	}
	raw, err := b.read(name)
	if err != nil {
		return Result{}, err
	}
	if req.SourceOnly {
		return Result{HTML: string(raw), Revision: fmt.Sprintf("%x", sha256.Sum256(raw))}, nil
	}
	if err := checkComplexity(ctx, raw); err != nil {
		return Result{}, err
	}
	doc, err := html.Parse(bytes.NewReader(raw))
	if err != nil {
		return Result{}, err
	}
	if err := b.rewrite(doc, name); err != nil {
		return Result{}, err
	}
	var out boundedBuffer
	if err := html.Render(&out, doc); err != nil {
		return Result{}, err
	}
	if out.Len() > maxBytes {
		return Result{}, tooLarge
	}
	sum := fmt.Sprintf("%x", sha256.Sum256(out.Bytes()))
	result := Result{Revision: sum, Warnings: b.warnings, files: b.stamps, root: req.Root}
	if m != nil && b.root != nil && len(b.warnings) == 0 {
		m.remember(req, sum, b.stamps)
	}
	if sum != req.Revision {
		result.HTML = out.String()
	}
	return result, nil
}

type boundedBuffer struct{ buf bytes.Buffer }

func (w *boundedBuffer) Write(p []byte) (int, error) {
	if w.buf.Len()+len(p) > maxBytes {
		return 0, tooLarge
	}
	return w.buf.Write(p)
}
func (w *boundedBuffer) Len() int       { return w.buf.Len() }
func (w *boundedBuffer) Bytes() []byte  { return w.buf.Bytes() }
func (w *boundedBuffer) String() string { return w.buf.String() }

func isHTML(name string) bool {
	ext := strings.ToLower(path.Ext(name))
	return ext == ".html" || ext == ".htm"
}

func (b *builder) resolve(base, ref string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(ref))
	if err != nil || u.User != nil || strings.ContainsAny(u.Path, "\\\x00") {
		return "", errors.New("invalid resource path")
	}
	parent, err := b.origin.Parse(base)
	if err != nil {
		return "", err
	}
	u = parent.ResolveReference(u)
	if u.Scheme != b.origin.Scheme || u.Host != b.origin.Host {
		return "", errors.New("external resource blocked")
	}
	if b.root != nil {
		for _, seg := range strings.Split(u.Path, "/") {
			if strings.HasPrefix(seg, ".") {
				return "", errors.New("private resource blocked")
			}
		}
		u.RawQuery = ""
	}
	return u.RequestURI(), nil
}

var loopback = &http.Client{
	Transport:     &http.Transport{MaxConnsPerHost: 6, MaxResponseHeaderBytes: 64 << 10, IdleConnTimeout: 15 * time.Second},
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (b *builder) read(name string) ([]byte, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.ctx.Err(); err != nil {
		return nil, err
	}
	if data, ok := b.files[name]; ok {
		if data == nil {
			return nil, errors.New("resource unavailable")
		}
		return data, nil
	}
	if len(b.files) >= maxFiles {
		return nil, errors.New("too many page resources")
	}
	b.files[name] = nil
	u, err := b.origin.Parse(name)
	if err != nil || u.Host != b.origin.Host || u.Scheme != b.origin.Scheme || u.User != nil {
		return nil, errors.New("invalid resource origin")
	}
	var reader io.ReadCloser
	if b.root != nil {
		rel, err := filepath.Localize(strings.TrimPrefix(u.Path, "/"))
		if err != nil {
			return nil, err
		}
		stat, err := regularFile(b.root, rel)
		if err != nil {
			return nil, err
		}
		b.stamps[rel] = stat
		if stat.Size() > int64(maxBytes-b.size) {
			return nil, tooLarge
		}
		reader, err = b.root.Open(rel)
		if err != nil {
			return nil, err
		}
	} else {
		req, err := http.NewRequestWithContext(b.ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return nil, err
		}
		resp, err := loopback.Do(req)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode != 200 {
			resp.Body.Close()
			return nil, fmt.Errorf("local server returned %s", resp.Status)
		}
		if len(b.files) == 1 {
			media, _, _ := mime.ParseMediaType(resp.Header.Get("Content-Type"))
			if media != "text/html" && media != "application/xhtml+xml" {
				resp.Body.Close()
				return nil, errors.New("local server did not return HTML")
			}
		}
		reader = resp.Body
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, int64(maxBytes-b.size+1)))
	if err != nil {
		return nil, err
	}
	b.size += len(data)
	if b.size > maxBytes {
		return nil, tooLarge
	}
	b.files[name] = data
	return data, nil
}

// Reject pathological markup before allocating the tree. Raw source remains
// available for inspection regardless of the number of elements.
func checkComplexity(ctx context.Context, data []byte) error {
	tokens := html.NewTokenizer(bytes.NewReader(data))
	starts := 0
	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		switch tokens.Next() {
		case html.ErrorToken:
			if tokens.Err() == io.EOF {
				return nil
			}
			return tokens.Err()
		case html.StartTagToken, html.SelfClosingTagToken:
			starts++
			if starts > 100_000 {
				return errors.New("too many elements to preview; open Source to inspect this file")
			}
		}
	}
}
