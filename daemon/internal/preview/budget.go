package preview

import (
	"bytes"
	"encoding/base64"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"net/url"
	"strings"

	"golang.org/x/net/html"
)

const maxSVGSize = 512 << 10

// Encoded byte limits alone do not bound raster memory. Read only the
// header and charge repeated uses to the same per-page budget.
func (b *builder) allowImage(media string, data []byte) bool {
	if !strings.HasPrefix(media, "image/") {
		return true
	}
	if media == "image/svg+xml" {
		if len(data) <= maxSVGSize && bytes.Count(data, []byte("<")) < 10000 {
			return true
		}
	} else {
		config, _, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil {
			return true
		} // Browser-only formats still have the byte limit.
		pixels := int64(config.Width) * int64(config.Height)
		if pixels > 0 && pixels <= 16_000_000 && b.pixels+pixels <= 32_000_000 {
			b.pixels += pixels
			return true
		}
	}
	b.warn("Large image omitted. Open the original file to inspect it.")
	return false
}

func (b *builder) inlineImage(ref string) string {
	meta, raw, ok := strings.Cut(ref, ",")
	if !ok {
		return ""
	}
	media, _, _ := strings.Cut(strings.ToLower(meta[5:]), ";")
	var data []byte
	if strings.HasSuffix(strings.ToLower(meta), ";base64") {
		data, _ = base64.StdEncoding.DecodeString(raw)
	} else {
		decoded, _ := url.PathUnescape(raw)
		data = []byte(decoded)
	}
	if !b.allowImage(media, data) {
		return ""
	}
	return ref
}

// Walk each outer SVG once. Limit the path data as well as element count.
func (b *builder) allowDrawing(root *html.Node) bool {
	count, size := 0, 0
	for node := range root.Descendants() {
		if node.Type != html.ElementNode {
			continue
		}
		count++
		for _, a := range node.Attr {
			size += len(a.Val)
		}
		if count > 10000 || size > maxSVGSize {
			b.warn("Complex SVG omitted. Open Source to inspect its markup.")
			return false
		}
	}
	return true
}
