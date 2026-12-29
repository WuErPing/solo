package agentdiscovery

import (
	"context"
	"os"
)

func scanHost(ctx context.Context) ([]Process, error) {
	return scanProcFS(ctx, "/proc", os.Geteuid())
}
