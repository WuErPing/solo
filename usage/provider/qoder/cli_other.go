//go:build !unix

package qoder

import (
	"context"
	"fmt"

	"github.com/WuErPing/solo/usage/provider"
)

func fetchCLI(context.Context) (*provider.Snapshot, error) {
	return nil, fmt.Errorf("qoder: local CLI authentication requires a Unix host")
}
