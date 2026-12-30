package preview

import (
	"encoding/base64"
	"errors"
	"mime"
	"net/url"
	"path"
	"regexp"
	"strings"

	"golang.org/x/net/html"
)

func (b *builder) warn(message string) {
	if len(b.warnings) < 12 {
		b.warnings = append(b.warnings, message)
	}
}

func (b *builder) dataURI(media string, data []byte) string {
	n := base64.StdEncoding.EncodedLen(len(data))
	if b.expanded+n > maxBytes {
		b.warn("Embedded resources exceed the preview limit")
		return ""
	}
	b.expanded += n
	return "data:" + media + ";base64," + base64.StdEncoding.EncodeToString(data)
}

func (b *builder) asset(base, ref string) string {
	if len(ref) >= 11 && strings.EqualFold(ref[:11], "data:image/") {
		return b.inlineImage(ref)
	}
	if ref == "" || strings.HasPrefix(ref, "#") || strings.HasPrefix(ref, "data:") {
		return ref
	}
	name, err := b.resolve(base, ref)
	if err != nil {
		b.warn(err.Error())
		return ""
	}
	u, _ := url.Parse(name)
	ext := strings.ToLower(path.Ext(u.Path))
	media := mime.TypeByExtension(ext)
	if ext == ".woff" || ext == ".woff2" || ext == ".otf" || ext == ".ttf" {
		media = "font/" + ext[1:]
	}
	if !(strings.HasPrefix(media, "image/") || strings.HasPrefix(media, "font/") || strings.HasPrefix(media, "audio/") || strings.HasPrefix(media, "video/")) {
		b.warn("Unsupported preview asset")
		return ""
	}
	data, err := b.read(name)
	if err != nil {
		b.warn(err.Error())
		return ""
	}
	if !b.allowImage(media, data) {
		return ""
	}
	return b.dataURI(media, data)
}

var cssURL = regexp.MustCompile(`(?i)url\(\s*["']?([^"')]+)["']?\s*\)`)
var cssImport = regexp.MustCompile(`(?i)@import\s+(?:url\(\s*)?["']?([^"'\s;)]+)["']?\s*\)?\s*;`)

func (b *builder) css(base, style string, depth int) string {
	if depth > 4 || b.cssBytes+len(style) > maxBytes {
		b.warn("Stylesheet import limit reached")
		return ""
	}
	b.cssBytes += len(style)
	style = cssURL.ReplaceAllStringFunc(style, func(raw string) string {
		ref := cssURL.FindStringSubmatch(raw)[1]
		if strings.HasSuffix(ref, ".css") {
			return raw
		}
		return `url("` + b.asset(base, ref) + `")`
	})
	return cssImport.ReplaceAllStringFunc(style, func(raw string) string {
		name, err := b.resolve(base, cssImport.FindStringSubmatch(raw)[1])
		if err != nil || !strings.HasSuffix(name, ".css") {
			b.warn("Stylesheet import blocked")
			return ""
		}
		data, err := b.read(name)
		if err != nil {
			b.warn(err.Error())
			return ""
		}
		return b.css(name, string(data), depth+1)
	})
}

func attr(n *html.Node, key string) string {
	for _, a := range n.Attr {
		if a.Key == key {
			return a.Val
		}
	}
	return ""
}

func (b *builder) script(n *html.Node, base string) error {
	ref := attr(n, "src")
	kind := strings.ToLower(attr(n, "type"))
	if ref == "" && kind != "module" {
		return nil
	}
	if b.scriptCount >= 24 {
		return errors.New("script limit reached")
	}
	b.scriptCount++
	var data []byte
	var err error
	if ref != "" {
		base, err = b.resolve(base, ref)
		if err != nil {
			return err
		}
		if b.root != nil && path.Ext(base) != ".js" && path.Ext(base) != ".mjs" {
			return errors.New("unsupported script type")
		}
		data, err = b.read(base)
		if err != nil {
			return err
		}
	} else if n.FirstChild != nil {
		data = []byte(n.FirstChild.Data)
	}
	if kind == "module" {
		data, err = b.module(string(data), base)
		if err != nil {
			return err
		}
	}
	for c := n.FirstChild; c != nil; c = n.FirstChild {
		n.RemoveChild(c)
	}
	var keep []html.Attribute
	for _, a := range n.Attr {
		switch a.Key {
		case "type", "defer", "async", "id", "nomodule":
			keep = append(keep, a)
		}
	}
	n.Attr = append(keep, html.Attribute{Key: "src", Val: b.dataURI("text/javascript", data)})
	return nil
}

func (b *builder) element(n *html.Node, base string) bool {
	switch n.Data {
	case "img":
		if attr(n, "loading") == "" {
			n.Attr = append(n.Attr, html.Attribute{Key: "loading", Val: "lazy"})
		}
		if attr(n, "decoding") == "" {
			n.Attr = append(n.Attr, html.Attribute{Key: "decoding", Val: "async"})
		}
	case "svg":
		if n.Parent != nil && n.Parent.Namespace != "svg" && !b.allowDrawing(n) {
			n.Parent.InsertBefore(&html.Node{Type: html.TextNode, Data: "[Complex SVG omitted]"}, n)
			return false
		}
	case "iframe", "frame", "frameset", "object", "embed", "base", "portal", "applet":
		return false
	case "meta":
		return attr(n, "http-equiv") == ""
	case "script":
		if !b.scripts || (b.root == nil && attr(n, "src") == "/@vite/client") {
			return false
		}
		if err := b.script(n, base); err != nil {
			b.warn(err.Error())
			return false
		}
		return true
	case "link":
		if !strings.EqualFold(attr(n, "rel"), "stylesheet") {
			return false
		}
		name, err := b.resolve(base, attr(n, "href"))
		if err != nil || (b.root != nil && path.Ext(name) != ".css") {
			b.warn("Stylesheet blocked")
			return false
		}
		data, err := b.read(name)
		if err != nil {
			b.warn(err.Error())
			return false
		}
		sheet := b.css(name, string(data), 0)
		n.Data = "style"
		n.DataAtom = 0
		n.AppendChild(&html.Node{Type: html.TextNode, Data: sheet})
	case "style":
		if n.FirstChild != nil {
			n.FirstChild.Data = b.css(base, n.FirstChild.Data, 0)
		}
	}
	// Both linked CSS and expanded @imports become raw style text.
	if n.Data == "style" && n.FirstChild != nil && strings.Contains(strings.ToLower(n.FirstChild.Data), "</style") {
		b.warn("Invalid stylesheet")
		return false
	}
	kept := n.Attr[:0]
	for _, a := range n.Attr {
		if strings.HasPrefix(a.Key, "on") && !b.scripts {
			continue
		}
		switch a.Key {
		case "srcset", "ping", "target", "download", "action", "formaction", "integrity", "nonce", "crossorigin", "data-solo-path":
			continue
		case "href":
			if strings.HasPrefix(a.Val, "#") {
				break
			}
			if n.Data == "image" {
				a.Val = b.asset(base, a.Val)
				break
			}
			if n.Data != "a" {
				continue
			}
			name, err := b.resolve(base, a.Val)
			if err != nil {
				continue
			}
			if b.root != nil {
				u, _ := url.Parse(name)
				if !isHTML(u.Path) {
					continue
				}
				name = strings.TrimPrefix(u.Path, "/")
			}
			kept = append(kept, html.Attribute{Key: "data-solo-path", Val: name})
			a.Val = "#"
		case "src", "poster", "background":
			a.Val = b.asset(base, a.Val)
		case "style":
			a.Val = b.css(base, a.Val, 0)
		}
		kept = append(kept, a)
	}
	n.Attr = kept
	return true
}

func (b *builder) rewrite(parent *html.Node, base string) error {
	for child := parent.FirstChild; child != nil; {
		if err := b.ctx.Err(); err != nil {
			return err
		}
		next := child.NextSibling
		if child.Type == html.ElementNode && !b.element(child, base) {
			parent.RemoveChild(child)
		} else if child.FirstChild != nil {
			if err := b.rewrite(child, base); err != nil {
				return err
			}
		}
		child = next
	}
	return nil
}
