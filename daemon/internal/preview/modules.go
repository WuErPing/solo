package preview

import (
	"context"
	"fmt"
	"path"
	"strings"

	"github.com/evanw/esbuild/pkg/api"
)

// Module imports use the same bounded resource reader as images and CSS.
// Resolve every import in a custom namespace so that esbuild never falls
// through to its own filesystem resolver. No application code runs here.
func (b *builder) module(source, entry string) ([]byte, error) {
	plugin := api.Plugin{Name: "preview", Setup: func(build api.PluginBuild) {
		build.OnResolve(api.OnResolveOptions{Filter: ".*"}, func(a api.OnResolveArgs) (api.OnResolveResult, error) {
			base := a.Importer
			if base == "" || base == "<stdin>" {
				base = entry
			}
			if !strings.HasPrefix(a.Path, ".") && !strings.HasPrefix(a.Path, "/") {
				return api.OnResolveResult{}, fmt.Errorf("use a dev server for package imports")
			}
			name, err := b.resolve(base, a.Path)
			if err != nil {
				return api.OnResolveResult{}, err
			}
			return api.OnResolveResult{Path: name, Namespace: "preview"}, nil
		})
		build.OnLoad(api.OnLoadOptions{Filter: ".*", Namespace: "preview"}, func(a api.OnLoadArgs) (api.OnLoadResult, error) {
			loader := api.LoaderJS
			if b.root != nil {
				switch path.Ext(a.Path) {
				case ".js", ".mjs":
				case ".ts":
					loader = api.LoaderTS
				case ".tsx":
					loader = api.LoaderTSX
				case ".jsx":
					loader = api.LoaderJSX
				case ".json":
					loader = api.LoaderJSON
				default:
					return api.OnLoadResult{}, fmt.Errorf("unsupported module")
				}
			}
			if a.Path == "/@vite/client" {
				return api.OnLoadResult{Contents: new(viteClient), Loader: api.LoaderJS}, nil
			}
			data, err := b.read(a.Path)
			if err != nil {
				return api.OnLoadResult{}, err
			}
			code := string(data)
			return api.OnLoadResult{Contents: &code, Loader: loader}, nil
		})
	}}
	build, err := api.Context(api.BuildOptions{
		Stdin:  &api.StdinOptions{Contents: source, Sourcefile: entry},
		Bundle: true, Format: api.FormatESModule, Plugins: []api.Plugin{plugin},
		LogLevel: api.LogLevelSilent, TsconfigRaw: "{}",
	})
	if err != nil {
		return nil, err
	}
	defer build.Dispose()
	stop := context.AfterFunc(b.ctx, build.Cancel)
	defer stop()
	if err := b.ctx.Err(); err != nil {
		return nil, err
	}
	result := build.Rebuild()
	if err := b.ctx.Err(); err != nil {
		return nil, err
	}
	if len(result.Errors) > 0 {
		return nil, fmt.Errorf("module: %.180s", result.Errors[0].Text)
	}
	if len(result.OutputFiles) != 1 {
		return nil, fmt.Errorf("unsupported module output")
	}
	return result.OutputFiles[0].Contents, nil
}

// Live refresh replaces the entire snapshot. No HMR socket crosses the sandbox.
const viteClient = `
export function createHotContext(){return {accept(){},dispose(){},prune(){}}}
export function updateStyle(id,css){
 let node=document.createElement('style');
 node.textContent=css;
 document.head.append(node)
}
export function removeStyle(){}
export function injectQuery(url){return url}
`
