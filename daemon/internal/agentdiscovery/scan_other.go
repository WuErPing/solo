//go:build !darwin && !linux

package agentdiscovery

import (
	"context"
	"errors"
)

func scanHost(context.Context) ([]Process, error) { return nil, errors.ErrUnsupported }
