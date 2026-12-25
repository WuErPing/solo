//go:build unix

package qoder

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/WuErPing/solo/usage/internal/localcli"
	"github.com/WuErPing/solo/usage/provider"
)

func TestCLIUsage(t *testing.T) {
	home := t.TempDir()
	if localcli.Find(home, "node") == "" {
		t.Skip("no host installation of Node.js")
	}
	t.Setenv("HOME", home)
	bin := filepath.Join(home, ".local", "bin")
	projectBin := filepath.Join(home, "project", "node_modules", ".bin")
	sdk := filepath.Join(home, ".solo", "qoder-sdk", "node_modules", "@qoder-ai", "qoder-agent-sdk")
	for _, dir := range []string{bin, sdk, projectBin} {
		if err := os.MkdirAll(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", strings.Join([]string{projectBin, bin, os.Getenv("PATH")}, string(os.PathListSeparator)))
	t.Setenv("UNRELATED_API_KEY", "do-not-pass")
	t.Setenv("NODE_OPTIONS", "--require=should-not-load")
	for path, contents := range map[string]string{
		filepath.Join(projectBin, "node"):  "#!/bin/sh\nexit 1",
		filepath.Join(bin, "qodercli"):     "#!/bin/sh\nexit 1",
		filepath.Join(sdk, "package.json"): `{"type":"module","main":"index.js"}`,
		filepath.Join(sdk, "index.js"): `
			import { existsSync, readFileSync } from "node:fs"
			import { spawn } from "node:child_process"
			export const qodercliAuth = () => "local"
			export async function startDaemon(opts) {
				if (process.env.UNRELATED_API_KEY) throw Error("unexpected environment")
				if (existsSync("hang")) {
					const port = readFileSync("hang", "utf8").split(":")[1]
					spawn(process.execPath, ["-e", 'require("node:net").connect(' + port + ',"127.0.0.1");setTimeout(()=>process.exit(),10000)'])
					await new Promise(resolve => setTimeout(resolve, 10000))
				}
				if (opts.auth !== "local" || !opts.pathToQoderCLIExecutable.endsWith("qodercli")) throw Error("wrong auth")
				return {
					async getUsageInfo() {
						if (existsSync("fail")) throw Error("sensitive-value")
						return { userQuota:{used:15,total:60}, addOnQuota:{used:0,total:20}, userId:"private" }
					},
					async stop() {}
				}
			}`,
	} {
		if err := os.WriteFile(path, []byte(contents), 0700); err != nil {
			t.Fatal(err)
		}
	}
	c, err := New(provider.Config{Extra: map[string]string{"auth": "qodercli"}})
	if err != nil {
		t.Fatal(err)
	}
	s, err := c.Fetch(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Quotas) != 2 || s.Quotas[0].Name != "plan_credits" || *s.Quotas[0].UsedPct != 25 ||
		s.Quotas[1].Name != "resource_package_credits" || *s.Quotas[1].Used != 0 || *s.Quotas[1].Limit != 20 {
		t.Fatalf("wrong CLI quotas: %+v", s.Quotas)
	}
	dir := filepath.Join(home, ".solo", "qoder-sdk")
	if err := os.WriteFile(filepath.Join(dir, "fail"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Fetch(context.Background()); err == nil || strings.Contains(err.Error(), "sensitive-value") {
		t.Fatalf("expected redacted SDK error, got %v", err)
	}
	if err := os.Remove(filepath.Join(dir, "fail")); err != nil {
		t.Fatal(err)
	}
	// The child holds a connection open during SDK startup. Cancelling the
	// parent must also close the child's connection.
	listener, err := net.ListenTCP("tcp", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	if err := os.WriteFile(filepath.Join(dir, "hang"), []byte(listener.Addr().String()), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() {
		_, err := c.Fetch(ctx)
		done <- err
	}()
	listener.SetDeadline(time.Now().Add(5 * time.Second))
	conn, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	cancel()
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, err := conn.Read(make([]byte, 1)); !errors.Is(err, io.EOF) {
		t.Fatalf("CLI child outlived cancellation: %v", err)
	}
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("expected prompt cancellation, got %v", err)
	}
}

func TestCLIMissingSDK(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	c, err := New(provider.Config{Extra: map[string]string{"auth": "qodercli", "cookie": "old"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.Fetch(context.Background()); err == nil || !strings.Contains(err.Error(), "SDK") {
		t.Fatalf("missing SDK should report installation requirement, got %v", err)
	}
}
