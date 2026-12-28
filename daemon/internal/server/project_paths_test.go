package server

import (
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/WuErPing/solo/daemon/internal/workspace"
	"github.com/WuErPing/solo/protocol"
)

func TestHostProjectPaths(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	project := filepath.Join(home, "code", "试验 project")
	if err := os.MkdirAll(project, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "code", "试验.txt"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	_, ts := newTestWSServer(t)
	conn := dialAndHello(t, ts.URL, "remote-project")
	defer conn.Close()
	readInitialMessages(t, conn)
	send := func(req map[string]any) {
		t.Helper()
		if err := conn.WriteJSON(protocol.WSInboundMessage{Type: "session", Message: mustMarshal(req)}); err != nil {
			t.Fatal(err)
		}
	}
	for _, query := range []string{"~/code/试", filepath.Join(home, "code", "试")} {
		send(map[string]any{"type": "directory_suggestions_request", "requestId": "paths", "query": query, "includeFiles": false, "includeDirectories": true})
		got := decodeSessionPayload[protocol.DirectorySuggestionsPayload](t, readUntilType(t, conn, "directory_suggestions_response"))
		if len(got.Entries) != 1 || got.Entries[0].Path != project || got.Entries[0].Kind != "directory" {
			t.Errorf("suggestions for %q: %+v", query, got.Entries)
		}
	}
	for _, path := range []string{"~/code/试验 project/", project, "~/code/missing", "~/code/试验.txt", "~"} {
		send(map[string]any{"type": "open_project_request", "requestId": "project", "cwd": path})
		got := decodeSessionPayload[protocol.OpenProjectResponsePayload](t, readUntilType(t, conn, "open_project_response"))
		if path == "~/code/missing" || path == "~/code/试验.txt" {
			if got.Workspace != nil || got.Error == nil {
				t.Errorf("accepted invalid directory %q", path)
			}
			continue
		}
		want := project
		if path == "~" {
			want = home
		}
		if got.Error != nil || got.Workspace == nil || got.Workspace.ID != want || got.Workspace.WorkspaceDirectory != want {
			t.Errorf("unexpected workspace for %q: %+v", path, got.Workspace)
		}
	}
}

func TestHostProjectPathsRestoreLegacyProject(t *testing.T) {
	home, data := t.TempDir(), t.TempDir()
	t.Setenv("HOME", home)
	const alias = "~/code/group/lab"
	path := filepath.Join(home, "code/group/lab")
	if err := os.MkdirAll(path, 0700); err != nil {
		t.Fatal(err)
	}
	ws := NewWorkspaceStore(data, slog.Default())
	projects := workspace.NewProjectRegistry(data)
	dirs := workspace.NewWorkspaceRegistry(data)
	if err := ws.Upsert(&protocol.WorkspaceDescriptor{ID: alias, WorkspaceDirectory: alias, ProjectID: alias, ProjectRootPath: alias, Name: "lab"}); err != nil {
		t.Fatal(err)
	}
	if err := projects.UpsertProject(alias, alias, workspace.ProjectKindNonGit, "lab"); err != nil {
		t.Fatal(err)
	}
	if err := dirs.UpsertWorkspace(alias, alias, alias, workspace.WorkspaceKindDirectory, "lab"); err != nil {
		t.Fatal(err)
	}
	for _, duplicate := range []bool{false, true} {
		name := "lab"
		if duplicate {
			name = "existing"
			if err := ws.Upsert(&protocol.WorkspaceDescriptor{ID: path, WorkspaceDirectory: path, ProjectID: path, ProjectRootPath: path, Name: name}); err != nil {
				t.Fatal(err)
			}
			if err := projects.UpsertProject(path, path, workspace.ProjectKindGit, name); err != nil {
				t.Fatal(err)
			}
			if err := dirs.UpsertWorkspace(path, path, path, workspace.WorkspaceKindLocalCheckout, name); err != nil {
				t.Fatal(err)
			}
		}
		w := NewWorkspaceStore(data, slog.Default())
		p := workspace.NewProjectRegistry(data)
		d := workspace.NewWorkspaceRegistry(data)
		for _, init := range []func() error{w.Initialize, p.Initialize, d.Initialize} {
			if err := init(); err != nil {
				t.Fatal(err)
			}
		}
		if got := w.Get(path); got == nil || got.WorkspaceDirectory != path || got.ProjectID != path || got.ProjectRootPath != path || got.Name != name || len(w.GetAll()) != 1 {
			t.Errorf("workspace: %+v", got)
		}
		if got, ok := p.Get(path); !ok || got.RootPath != path || got.DisplayName != name || len(p.List()) != 1 {
			t.Errorf("project: %+v", got)
		}
		if got, ok := d.Get(path); !ok || got.Cwd != path || got.ProjectID != path || got.DisplayName != name || len(d.List()) != 1 {
			t.Errorf("directory: %+v", got)
		}
	}
}
