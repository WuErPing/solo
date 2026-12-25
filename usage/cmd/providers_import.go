package cmd

import (
	// Register the providers available to solo-usage.
	_ "github.com/WuErPing/solo/usage/provider/codex"
	_ "github.com/WuErPing/solo/usage/provider/deepseek"
	_ "github.com/WuErPing/solo/usage/provider/kimi"
	_ "github.com/WuErPing/solo/usage/provider/qoder"
	_ "github.com/WuErPing/solo/usage/provider/xiaomimimo"
)
